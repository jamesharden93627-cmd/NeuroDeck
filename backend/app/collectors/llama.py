"""llama.cpp (llama-server) 被动状态采集器。"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any

import httpx

from app.collectors.base import BaseCollector
from app.db.history import HistoryRepository
from app.schemas.dashboard import OllamaUsageSummary, ProviderSnapshot
from app.services.ollama_live import OllamaLiveSnapshot, OllamaLiveTracker


_QUANT_PATTERN = re.compile(
    r"(?:^|[-_.])((?:IQ|Q)\d+(?:_[A-Z0-9]+)*|BF16|F16|F32|FP16|MXFP4)(?:[-_.]|$)",
    re.IGNORECASE,
)
_PARAM_PATTERN = re.compile(
    r"(?:^|[-_.:])(\d+(?:\.\d+)?[BM](?:-A\d+(?:\.\d+)?[BM])?)(?:[-_.]|$)",
    re.IGNORECASE,
)
_SHARD_PATTERN = re.compile(r"^(.*)-(\d{5})-of-(\d{5})\.gguf$", re.IGNORECASE)


def _is_llamacpp_props(payload: Any) -> bool:
    """判断 /props 响应是否来自 llama-server。"""

    if not isinstance(payload, dict):
        return False
    return any(
        key in payload
        for key in ("build_info", "role", "default_generation_settings", "total_slots", "model_path")
    )


def _extract_arg(args: list[Any], names: tuple[str, ...]) -> str | None:
    """从 llama-server Router 的 status.args 中提取指定 CLI 参数值。"""

    for idx, item in enumerate(args):
        token = str(item)
        for name in names:
            if token == name and idx + 1 < len(args):
                return str(args[idx + 1])
            if token.startswith(f"{name}="):
                return token.split("=", 1)[1]
    return None


def _parse_quantization(*candidates: str | None) -> str:
    """从模型文件名或 ID 提取量化等级（如 Q3_K_XL、IQ4_XS）。"""

    for text in candidates:
        if not text:
            continue
        match = _QUANT_PATTERN.search(text)
        if match:
            return match.group(1).upper()
    return ""


def _parse_parameter_size(*candidates: str | None) -> str:
    """从模型名或文件名提取参数规模（如 35B-A3B、26B）。"""

    for text in candidates:
        if not text:
            continue
        match = _PARAM_PATTERN.search(text)
        if match:
            return match.group(1).upper()
    return ""


def _measure_gguf_bytes(model_path: str | None, mmproj_path: str | None = None) -> int:
    """计算本地 GGUF 模型（含多分片与 mmproj）的磁盘字节数。"""

    total = 0
    if model_path:
        path = Path(model_path)
        shard_match = _SHARD_PATTERN.match(path.name)
        if shard_match and path.parent.exists():
            prefix, _, total_shards = shard_match.groups()
            pattern = f"{prefix}-*-of-{total_shards}.gguf"
            for shard in path.parent.glob(pattern):
                try:
                    total += shard.stat().st_size
                except OSError:
                    continue
        elif path.exists():
            try:
                total += path.stat().st_size
            except OSError:
                pass
    if mmproj_path:
        mm_path = Path(mmproj_path)
        if mm_path.exists():
            try:
                total += mm_path.stat().st_size
            except OSError:
                pass
    return total


class LlamaCollector(BaseCollector[ProviderSnapshot]):
    """通过 llama-server (/props, /models, /models/load, /models/unload) 采集运行状态。"""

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
        """采集当前 llama-server 加载模型与上下文；不可达时返回离线快照。"""

        usage_task = asyncio.create_task(self._load_usage_summary())
        live = self._load_live_snapshot()
        try:
            props_resp, models_resp = await asyncio.gather(
                self._client.get("/props"),
                self._client.get("/models"),
            )
            props_resp.raise_for_status()
            props_payload: dict[str, Any] = props_resp.json()
            if not _is_llamacpp_props(props_payload):
                raise ValueError("Not a llama-server /props response")
            models_data = (
                models_resp.json().get("data", [])
                if models_resp.status_code == 200
                else []
            )
        except (httpx.HTTPError, ValueError) as exc:
            usage = await usage_task
            return self._snapshot(
                usage,
                live,
                provider="llama",
                online=False,
                status="offline",
                model=usage.model or "Unavailable",
                detail=f"llama.cpp unavailable: {type(exc).__name__}",
            )

        usage = await usage_task
        is_router = str(props_payload.get("role") or "").lower() == "router"
        loaded_item: dict[str, Any] | None = None
        loading_item: dict[str, Any] | None = None

        if isinstance(models_data, list):
            for item in models_data:
                if not isinstance(item, dict):
                    continue
                status_val = str(((item.get("status") or {}).get("value")) or "").lower()
                if status_val == "loaded" or (not is_router and not status_val):
                    loaded_item = item
                    break
                if status_val == "loading" and loading_item is None:
                    loading_item = item

        if loaded_item is None and loading_item is None:
            preset_count = len(models_data) if isinstance(models_data, list) else 0
            return self._snapshot(
                usage,
                live,
                provider="llama",
                online=True,
                status="active" if live.inflight_requests else "idle",
                model=live.model or usage.model or (f"Router ready ({preset_count} presets)" if is_router else "No model loaded"),
                detail=(
                    "LIVE ESTIMATE · exact metrics on completion"
                    if live.inflight_requests
                    else f"llama.cpp router · {preset_count} presets ready"
                    if is_router and not usage.last_request_at
                    else "llama.cpp online · last proxy request"
                    if usage.last_request_at
                    else "llama.cpp online · proxy waiting"
                ),
            )

        active = loaded_item or loading_item or {}
        is_loading = loaded_item is None and loading_item is not None
        args = ((active.get("status") or {}).get("args")) or []
        if not isinstance(args, list):
            args = []
        model_name = str(
            active.get("id")
            or props_payload.get("model_alias")
            or Path(str(props_payload.get("model_path") or "llama.cpp")).stem
        )
        model_path = _extract_arg(args, ("--model", "-m")) or (
            str(props_payload.get("model_path"))
            if props_payload.get("model_path") not in (None, "", "none")
            else None
        )
        mmproj_path = _extract_arg(args, ("--mmproj",))
        ctx_arg = _extract_arg(args, ("--ctx-size", "-c"))
        default_ctx = (props_payload.get("default_generation_settings") or {}).get("n_ctx")
        model_capacity = active.get("context_length")

        context_size = 0
        if ctx_arg and ctx_arg.isdigit() and int(ctx_arg) > 0:
            context_size = int(ctx_arg)
        elif isinstance(default_ctx, (int, float)) and default_ctx > 0:
            context_size = int(default_ctx)
        elif isinstance(model_capacity, (int, float)) and model_capacity > 0:
            context_size = int(model_capacity)

        quantization = _parse_quantization(
            Path(model_path).name if model_path else None,
            model_name,
        )
        size_bytes = await asyncio.to_thread(_measure_gguf_bytes, model_path, mmproj_path)
        size_gb = size_bytes / 1024**3 if size_bytes > 0 else 0.0

        detail_parts: list[str] = []
        if live.inflight_requests:
            detail_parts.append("LIVE ESTIMATE")
        elif is_loading:
            detail_parts.append("LOADING")
        detail_parts.append("llama.cpp")
        if size_gb > 0:
            detail_parts.append(f"{size_gb:.1f} GB")
        if quantization:
            detail_parts.append(quantization)
        if usage.requests_today:
            detail_parts.append(f"{usage.requests_today} proxy req")

        return self._snapshot(
            usage,
            live,
            provider="llama",
            online=True,
            status="active" if (live.inflight_requests or is_loading) else "idle",
            model=live.model or model_name,
            context_size=context_size,
            detail=" · ".join(detail_parts),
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
        return self._live_tracker.snapshot() if self._live_tracker else OllamaLiveSnapshot()

    async def _load_usage_summary(self) -> OllamaUsageSummary:
        if self._history_repository is None:
            return OllamaUsageSummary()
        return await asyncio.to_thread(
            self._history_repository.get_llama_usage_summary
        )

    async def list_models(self) -> dict[str, object]:
        """从 llama-server 的 /props 与 /models 组装模型清单与磁盘/上下文信息。"""

        try:
            props_resp, models_resp = await asyncio.gather(
                self._client.get("/props"),
                self._client.get("/models"),
            )
            props_resp.raise_for_status()
            models_resp.raise_for_status()
            props_payload: dict[str, Any] = props_resp.json()
            models_data = models_resp.json().get("data", []) or []
        except (httpx.HTTPError, ValueError) as exc:
            return {
                "online": False,
                "backend": "llamacpp",
                "router_mode": False,
                "can_unload": False,
                "models": [],
                "loaded_count": 0,
                "total_size_gb": 0.0,
                "loaded_vram_gb": 0.0,
                "detail": f"llama.cpp unavailable: {type(exc).__name__}",
            }

        is_router = str(props_payload.get("role") or "").lower() == "router"
        default_ctx = (props_payload.get("default_generation_settings") or {}).get("n_ctx")

        merged: list[dict[str, object]] = []
        total_size_gb = 0.0
        loaded_vram_gb = 0.0

        for item in models_data:
            if not isinstance(item, dict):
                continue
            name = str(item.get("id") or "").strip()
            if not name:
                continue
            status_obj = item.get("status") if isinstance(item.get("status"), dict) else {}
            status_val = str(status_obj.get("value") or "").lower()
            loaded = status_val == "loaded" if is_router else True
            loading = status_val == "loading"
            args = status_obj.get("args") if isinstance(status_obj.get("args"), list) else []

            model_path = _extract_arg(args, ("--model", "-m")) or (
                str(props_payload.get("model_path"))
                if (not is_router and props_payload.get("model_path") not in (None, "", "none"))
                else None
            )
            mmproj_path = _extract_arg(args, ("--mmproj",))
            size_bytes = await asyncio.to_thread(_measure_gguf_bytes, model_path, mmproj_path)
            size_gb = round(size_bytes / 1024**3, 2) if size_bytes > 0 else 0.0
            total_size_gb += size_gb
            vram_gb = size_gb if loaded else 0.0
            if loaded:
                loaded_vram_gb += vram_gb

            ctx_arg = _extract_arg(args, ("--ctx-size", "-c"))
            model_capacity = item.get("context_length")
            context_length = 0
            if ctx_arg and ctx_arg.isdigit() and int(ctx_arg) > 0:
                context_length = int(ctx_arg)
            elif isinstance(default_ctx, (int, float)) and default_ctx > 0:
                context_length = int(default_ctx)
            elif isinstance(model_capacity, (int, float)) and model_capacity > 0:
                context_length = int(model_capacity)

            arch = item.get("architecture") if isinstance(item.get("architecture"), dict) else {}
            modalities = arch.get("input_modalities") if isinstance(arch.get("input_modalities"), list) else []
            family = "vision" if "image" in modalities else str(item.get("source") or "llama.cpp")
            model_filename = Path(model_path).name if model_path else None

            merged.append(
                {
                    "name": name,
                    "size_gb": size_gb,
                    "parameter_size": _parse_parameter_size(name, model_filename),
                    "quantization_level": _parse_quantization(model_filename, name),
                    "family": family,
                    "modified_at": None,
                    "loaded": loaded,
                    "loading": loading,
                    "size_vram_gb": vram_gb,
                    "context_length": context_length,
                    "expires_at": None,
                    "can_unload": is_router,
                }
            )

        merged.sort(
            key=lambda m: (
                not bool(m["loaded"]),
                not bool(m.get("loading")),
                -float(m["size_gb"]),
                str(m["name"]),
            )
        )
        return {
            "online": True,
            "backend": "llamacpp",
            "router_mode": is_router,
            "can_unload": is_router,
            "models": merged,
            "loaded_count": sum(1 for m in merged if m["loaded"]),
            "total_size_gb": round(total_size_gb, 2),
            "loaded_vram_gb": round(loaded_vram_gb, 2),
            "detail": None,
        }

    async def unload_model(self, model_name: str) -> dict[str, object]:
        """在 llama-server Router 模式下卸载常驻模型释放显存。"""

        try:
            response = await self._client.post(
                "/models/unload",
                json={"model": model_name},
                timeout=10.0,
            )
            response.raise_for_status()
            return {"ok": True, "model": model_name, "detail": "Model unloaded"}
        except (httpx.HTTPError, ValueError) as exc:
            return {"ok": False, "model": model_name, "detail": f"Unload failed: {type(exc).__name__}"}

    async def load_model(self, model_name: str) -> dict[str, object]:
        """在 llama-server Router 模式下按需预热加载指定预设模型。"""

        try:
            response = await self._client.post(
                "/models/load",
                json={"model": model_name},
                timeout=60.0,
            )
            response.raise_for_status()
            return {"ok": True, "model": model_name, "detail": "Model loaded"}
        except (httpx.HTTPError, ValueError) as exc:
            return {"ok": False, "model": model_name, "detail": f"Load failed: {type(exc).__name__}"}

    async def list_slots(self) -> dict[str, object]:
        """采集当前加载模型的并发 Slots 与 KV Cache / 投机解码实时状态。"""

        try:
            props_resp, models_resp = await asyncio.gather(
                self._client.get("/props"),
                self._client.get("/models"),
            )
            props_resp.raise_for_status()
            props_payload: dict[str, Any] = props_resp.json()
            models_data = models_resp.json().get("data", []) if models_resp.status_code == 200 else []
        except (httpx.HTTPError, ValueError) as exc:
            return {
                "online": False,
                "model": None,
                "total_slots": 0,
                "active_slots": 0,
                "slots": [],
                "detail": f"llama.cpp unavailable: {type(exc).__name__}",
            }

        is_router = str(props_payload.get("role") or "").lower() == "router"
        loaded_model: str | None = None
        if is_router and isinstance(models_data, list):
            for item in models_data:
                if isinstance(item, dict) and str(((item.get("status") or {}).get("value")) or "").lower() == "loaded":
                    loaded_model = str(item.get("id") or "").strip() or None
                    break
            if loaded_model is None:
                return {
                    "online": True,
                    "model": None,
                    "total_slots": 0,
                    "active_slots": 0,
                    "slots": [],
                    "detail": "No model currently loaded",
                }
        elif not is_router:
            loaded_model = str(props_payload.get("model_alias") or "").strip() or None

        try:
            params = {"model": loaded_model} if (is_router and loaded_model) else None
            slots_resp = await self._client.get("/slots", params=params)
            slots_resp.raise_for_status()
            raw_slots = slots_resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            return {
                "online": True,
                "model": loaded_model,
                "total_slots": 0,
                "active_slots": 0,
                "slots": [],
                "detail": f"Slots unavailable: {type(exc).__name__}",
            }

        if not isinstance(raw_slots, list):
            raw_slots = []

        parsed: list[dict[str, object]] = []
        active_slots = 0
        for item in raw_slots:
            if not isinstance(item, dict):
                continue
            is_processing = bool(item.get("is_processing"))
            if is_processing:
                active_slots += 1
            n_ctx = int(item.get("n_ctx") or 0)
            n_prompt = int(item.get("n_prompt_tokens") or 0)
            n_cache = int(item.get("n_prompt_tokens_cache") or 0)
            n_processed = int(item.get("n_prompt_tokens_processed") or 0)
            kv_used_pct = round(min(100.0, (n_prompt / n_ctx) * 100.0), 1) if n_ctx > 0 else 0.0
            cache_hit_pct = round(min(100.0, (n_cache / n_prompt) * 100.0), 1) if n_prompt > 0 else 0.0
            parsed.append(
                {
                    "id": int(item.get("id") or 0),
                    "n_ctx": n_ctx,
                    "is_processing": is_processing,
                    "speculative": bool(item.get("speculative")),
                    "id_task": int(item.get("id_task") or 0),
                    "n_prompt_tokens": n_prompt,
                    "n_prompt_tokens_cache": n_cache,
                    "n_prompt_tokens_processed": n_processed,
                    "kv_used_pct": kv_used_pct,
                    "cache_hit_pct": cache_hit_pct,
                }
            )

        return {
            "online": True,
            "model": loaded_model,
            "total_slots": len(parsed),
            "active_slots": active_slots,
            "slots": parsed,
            "detail": None,
        }
