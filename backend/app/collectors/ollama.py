"""Ollama 被动状态采集器。"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

from app.collectors.base import BaseCollector
from app.db.history import HistoryRepository
from app.schemas.dashboard import OllamaUsageSummary, ProviderSnapshot
from app.services.ollama_live import OllamaLiveSnapshot, OllamaLiveTracker


class OllamaCollector(BaseCollector[ProviderSnapshot]):
    """通过 Ollama 官方 API 获取加载模型与上下文信息。

    已完成请求使用 SQLite 中的 Ollama 官方计数；在途请求使用明确标记的流式估算。
    """

    def __init__(
        self,
        base_url: str,
        history_repository: HistoryRepository | None = None,
        live_tracker: OllamaLiveTracker | None = None,
    ) -> None:
        self._client = httpx.AsyncClient(base_url=base_url, timeout=2.5, trust_env=False)
        self._history_repository = history_repository
        self._live_tracker = live_tracker

    async def close(self) -> None:
        """关闭复用的 HTTP 连接池。"""

        await self._client.aclose()

    async def collect(self) -> ProviderSnapshot:
        """采集当前加载模型；Ollama 不可达时返回明确的离线快照。"""

        usage_task = asyncio.create_task(self._load_usage_summary())
        live = self._load_live_snapshot()
        try:
            response = await self._client.get("/api/ps")
            response.raise_for_status()
            models = response.json().get("models", [])
        except (httpx.HTTPError, ValueError) as exc:
            usage = await usage_task
            return self._snapshot(
                usage,
                live,
                provider="ollama",
                online=False,
                status="offline",
                model=usage.model or "Unavailable",
                detail=f"Ollama unavailable: {type(exc).__name__}",
            )

        usage = await usage_task
        if not models:
            return self._snapshot(
                usage,
                live,
                provider="ollama",
                online=True,
                status="active" if live.inflight_requests else "idle",
                model=live.model or usage.model or "No model loaded",
                detail=(
                    "LIVE ESTIMATE · exact metrics on completion"
                    if live.inflight_requests
                    else "Ollama online · last proxy request"
                    if usage.last_request_at
                    else "Ollama online · proxy waiting"
                ),
            )

        active = models[0]
        model_name = str(active.get("name") or active.get("model") or "Unknown model")
        model_capacity, quantization = await self._load_model_details(model_name)
        runtime_context = active.get("context_length")
        context_size = (
            int(runtime_context)
            if isinstance(runtime_context, (int, float)) and runtime_context > 0
            else model_capacity
        )
        size_gb = float(active.get("size_vram") or active.get("size") or 0) / 1024**3

        return self._snapshot(
            usage,
            live,
            provider="ollama",
            online=True,
            status="active" if live.inflight_requests else "idle",
            model=live.model or model_name,
            context_size=context_size,
            detail=(
                ("LIVE ESTIMATE · " if live.inflight_requests else "")
                + f"{size_gb:.1f} GB loaded"
                + (f" · {quantization}" if quantization else "")
                + (f" · {usage.requests_today} proxy req" if usage.requests_today else "")
            ),
        )

    def _snapshot(
        self,
        usage: OllamaUsageSummary,
        live: OllamaLiveSnapshot,
        **values: Any,
    ) -> ProviderSnapshot:
        """合并精确历史和在途估算；空闲吞吐归零，最近精确速度单独保留。"""

        is_live = live.inflight_requests > 0
        live_tokens = live.estimated_output_tokens
        return ProviderSnapshot(
            total_tokens=usage.total_tokens + live_tokens,
            input_tokens=usage.input_tokens,
            output_tokens=usage.output_tokens + live_tokens,
            tokens_per_second=(
                live.estimated_tokens_per_second
                if is_live
                else 0.0
            ),
            last_tokens_per_second=usage.tokens_per_second,
            context_used=usage.context_used,
            sessions_today=usage.requests_today,
            completed_requests_today=usage.completed_requests_today,
            previous_day_tokens=usage.previous_day_tokens,
            tokens_7d=usage.tokens_7d + live_tokens,
            tokens_30d=usage.tokens_30d + live_tokens,
            range_usage={
                key: breakdown.model_copy(update={
                    "total_tokens": breakdown.total_tokens + live_tokens,
                    "output_tokens": breakdown.output_tokens + live_tokens,
                })
                for key, breakdown in usage.range_usage.items()
            },
            live_output_tokens=live_tokens,
            inflight_requests=live.inflight_requests,
            metric_precision="estimated" if is_live else "exact",
            **values,
        )

    def _load_live_snapshot(self) -> OllamaLiveSnapshot:
        """读取同进程代理的在途状态；未启用代理时保持精确历史模式。"""

        return self._live_tracker.snapshot() if self._live_tracker else OllamaLiveSnapshot()

    async def _load_usage_summary(self) -> OllamaUsageSummary:
        """从 SQLite 合并代理统计；数据库未启用时返回空汇总。"""

        if self._history_repository is None:
            return OllamaUsageSummary()
        return await asyncio.to_thread(
            self._history_repository.get_ollama_usage_summary
        )

    async def _load_model_details(self, model_name: str) -> tuple[int, str | None]:
        """读取模型上下文和量化信息；失败不会影响主状态。"""

        try:
            response = await self._client.post("/api/show", json={"model": model_name})
            response.raise_for_status()
            payload: dict[str, Any] = response.json()
        except (httpx.HTTPError, ValueError):
            return 0, None

        model_info = payload.get("model_info") or {}
        context_size = next(
            (
                int(value)
                for key, value in model_info.items()
                if str(key).endswith(".context_length")
                and isinstance(value, (int, float))
            ),
            0,
        )
        details = payload.get("details") or {}
        quantization = details.get("quantization_level")
        return context_size, str(quantization) if quantization else None

    async def list_models(self) -> dict[str, object]:
        """枚举本机 Ollama 已安装模型并与 /api/ps 合并显存驻留状态。"""

        try:
            tags_resp, ps_resp = await asyncio.gather(
                self._client.get("/api/tags"),
                self._client.get("/api/ps"),
            )
            tags_resp.raise_for_status()
            ps_resp.raise_for_status()
            tags_models = tags_resp.json().get("models", []) or []
            ps_models = ps_resp.json().get("models", []) or []
        except (httpx.HTTPError, ValueError) as exc:
            return {
                "online": False,
                "backend": "ollama",
                "router_mode": False,
                "can_unload": True,
                "models": [],
                "loaded_count": 0,
                "total_size_gb": 0.0,
                "loaded_vram_gb": 0.0,
                "detail": f"Ollama unavailable: {type(exc).__name__}",
            }

        running_by_name: dict[str, dict[str, Any]] = {}
        for item in ps_models:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or item.get("model") or "").strip()
            if name:
                running_by_name[name] = item

        merged: list[dict[str, object]] = []
        seen: set[str] = set()
        total_size_gb = 0.0
        loaded_vram_gb = 0.0

        for item in tags_models:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or item.get("model") or "").strip()
            if not name or name in seen:
                continue
            seen.add(name)
            details = item.get("details") or {}
            size_gb = round(float(item.get("size") or 0) / 1024**3, 2)
            total_size_gb += size_gb
            running = running_by_name.get(name)
            loaded = running is not None
            vram_gb = round(float((running or {}).get("size_vram") or 0) / 1024**3, 2) if loaded else 0.0
            if loaded:
                loaded_vram_gb += vram_gb
            runtime_ctx = (running or {}).get("context_length")
            merged.append(
                {
                    "name": name,
                    "size_gb": size_gb,
                    "parameter_size": str(details.get("parameter_size") or ""),
                    "quantization_level": str(details.get("quantization_level") or ""),
                    "family": str(details.get("family") or ""),
                    "modified_at": item.get("modified_at"),
                    "loaded": loaded,
                    "size_vram_gb": vram_gb,
                    "context_length": int(runtime_ctx) if isinstance(runtime_ctx, (int, float)) else 0,
                    "expires_at": (running or {}).get("expires_at"),
                    "can_unload": True,
                }
            )

        for name, running in running_by_name.items():
            if name in seen:
                continue
            vram_gb = round(float(running.get("size_vram") or 0) / 1024**3, 2)
            size_gb = round(float(running.get("size") or 0) / 1024**3, 2)
            loaded_vram_gb += vram_gb
            runtime_ctx = running.get("context_length")
            details = running.get("details") or {}
            merged.append(
                {
                    "name": name,
                    "size_gb": size_gb,
                    "parameter_size": str(details.get("parameter_size") or ""),
                    "quantization_level": str(details.get("quantization_level") or ""),
                    "family": str(details.get("family") or ""),
                    "modified_at": None,
                    "loaded": True,
                    "size_vram_gb": vram_gb,
                    "context_length": int(runtime_ctx) if isinstance(runtime_ctx, (int, float)) else 0,
                    "expires_at": running.get("expires_at"),
                    "can_unload": True,
                }
            )

        merged.sort(key=lambda m: (not bool(m["loaded"]), -float(m["size_vram_gb"]), -float(m["size_gb"]), str(m["name"])))
        return {
            "online": True,
            "backend": "ollama",
            "router_mode": False,
            "can_unload": True,
            "models": merged,
            "loaded_count": sum(1 for m in merged if m["loaded"]),
            "total_size_gb": round(total_size_gb, 2),
            "loaded_vram_gb": round(loaded_vram_gb, 2),
            "detail": None,
        }

    async def unload_model(self, model_name: str) -> dict[str, object]:
        """向本机 Ollama 发送 keep_alive=0 请求，立即卸载常驻模型并释放显存。"""

        try:
            response = await self._client.post(
                "/api/generate",
                json={"model": model_name, "keep_alive": 0, "stream": False},
                timeout=8.0,
            )
            response.raise_for_status()
            return {"ok": True, "model": model_name, "detail": "Model unloaded"}
        except (httpx.HTTPError, ValueError) as exc:
            return {"ok": False, "model": model_name, "detail": f"Unload failed: {type(exc).__name__}"}
