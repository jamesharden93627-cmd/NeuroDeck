"""只读解析 OpenCode 本地 SQLite (opencode.db)，支持云端模型与本地 llama.cpp / Ollama 模型。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.collectors.base import BaseCollector
from app.db.history import HistoryRepository
from app.schemas.dashboard import OpenCodeUsageEvent, ProviderSnapshot


def classify_opencode_runtime(provider_id: str, model: str) -> str:
    """根据 providerID 与模型名区分 OpenCode 本次调用属于本地推理还是云端 API。"""

    prov = provider_id.strip().lower()
    if any(k in prov for k in ("llama", "ollama", "local", "lmstudio", "vllm", "sglang", "kobold")):
        return "local"
    cleaned = model.strip().lower()
    if ":" in cleaned or cleaned.startswith(("ollama/", "local/", "lmstudio/", "llama")):
        return "local"
    return "cloud"


def _workspace_label(directory: str | None) -> str:
    """仅保留末级目录名作为匿名工作区标签，不保存完整本机路径。"""

    if not directory or not isinstance(directory, str):
        return "Unassigned"
    parts = [p for p in directory.strip().replace("\\", "/").split("/") if p]
    return parts[-1] if parts else "Unassigned"


def _ms_to_utc(value: Any) -> datetime:
    """将 OpenCode 毫秒时间戳安全转为 UTC datetime。"""

    try:
        ms = float(value)
        if ms > 1e11:
            return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc)
        if ms > 0:
            return datetime.fromtimestamp(ms, tz=timezone.utc)
    except (TypeError, ValueError, OSError):
        pass
    return datetime.now(timezone.utc)


class OpenCodeCollector(BaseCollector[ProviderSnapshot]):
    """只读采集 ~/.local/share/opencode/opencode.db 的匿名 Token 与会话元数据。"""

    def __init__(
        self,
        db_path: Path,
        history_repository: HistoryRepository | None = None,
    ) -> None:
        self._db_path = db_path
        self._history_repository = history_repository
        self._last_synced_updated_ms: int = 0
        self._latest_model: str = ""
        self._latest_runtime_kind: str = "cloud"
        self._latest_speed: float = 0.0

    async def collect(self) -> ProviderSnapshot:
        """在线程池中只读查询 opencode.db，不阻塞事件循环。"""

        return await asyncio.to_thread(self._collect_sync)

    def _collect_sync(self) -> ProviderSnapshot:
        if not self._db_path.exists():
            return ProviderSnapshot(
                provider="opencode",
                online=False,
                status="offline",
                detail="OpenCode database not found",
            )

        try:
            uri = f"file:{self._db_path.as_posix()}?mode=ro"
            with sqlite3.connect(uri, uri=True, timeout=1.5) as conn:
                conn.row_factory = sqlite3.Row
                sessions = self._read_sessions(conn)
                events, latest_model, latest_rt, latest_speed = self._read_assistant_messages(conn, sessions)
        except sqlite3.Error as exc:
            return ProviderSnapshot(
                provider="opencode",
                online=False,
                status="error",
                detail=f"OpenCode DB unreadable: {type(exc).__name__}",
            )

        if latest_model:
            self._latest_model = latest_model
            self._latest_runtime_kind = latest_rt
        if latest_speed > 0:
            self._latest_speed = latest_speed

        if events and self._history_repository is not None:
            self._history_repository.save_opencode_usage(events)

        is_busy = any(
            int(s.get("time_busy") or 0) > int(s.get("time_idle") or 0)
            and (datetime.now(timezone.utc).timestamp() * 1000 - int(s.get("time_updated") or 0)) < 120_000
            for s in sessions.values()
        )
        if not self._latest_model and sessions:
            newest = max(sessions.values(), key=lambda s: int(s.get("time_updated") or 0))
            self._latest_model, self._latest_runtime_kind = self._parse_model_field(newest.get("model"))

        model_name = self._latest_model or "OpenCode"
        runtime_label = "local model" if self._latest_runtime_kind == "local" else "cloud model"
        snapshot = ProviderSnapshot(
            provider="opencode",
            online=True,
            status="active" if is_busy else "idle",
            model=model_name,
            last_tokens_per_second=round(self._latest_speed, 2),
            detail=f"OpenCode · {runtime_label} · {len(sessions)} session(s)",
        )

        if self._history_repository is None:
            return snapshot

        summary = self._history_repository.get_opencode_usage_summary()
        today = summary.range_usage.get("24H")
        seven_day = summary.range_usage.get("7D")
        thirty_day = summary.range_usage.get("30D")
        return snapshot.model_copy(
            update={
                "model": self._latest_model or summary.model or "OpenCode",
                "total_tokens": today.total_tokens if today else 0,
                "input_tokens": today.input_tokens if today else 0,
                "output_tokens": today.output_tokens if today else 0,
                "cached_tokens": today.cached_tokens if today else 0,
                "reasoning_tokens": today.reasoning_tokens if today else 0,
                "sessions_today": today.interactions if today else 0,
                "completed_requests_today": today.exact_completions if today else 0,
                "previous_day_tokens": summary.previous_day_tokens,
                "tokens_7d": seven_day.total_tokens if seven_day else 0,
                "tokens_30d": thirty_day.total_tokens if thirty_day else 0,
                "range_usage": summary.range_usage,
                "detail": (
                    f"OpenCode · {runtime_label} · "
                    f"cloud {summary.cloud_tokens_24h:,} / local {summary.local_tokens_24h:,}"
                    if (summary.cloud_tokens_24h or summary.local_tokens_24h)
                    else snapshot.detail
                ),
            }
        )

    @staticmethod
    def _read_sessions(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
        try:
            rows = conn.execute(
                """
                SELECT id, directory, model, agent, time_created, time_updated, time_busy, time_idle
                FROM session_v2
                """
            ).fetchall()
        except sqlite3.Error:
            return {}
        return {str(row["id"]): dict(row) for row in rows}

    def _read_assistant_messages(
        self,
        conn: sqlite3.Connection,
        sessions: dict[str, dict[str, Any]],
    ) -> tuple[list[OpenCodeUsageEvent], str, str, float]:
        try:
            rows = conn.execute(
                """
                SELECT id, session_id, time_created, time_updated, data
                FROM session_message
                WHERE type = 'assistant' AND time_updated >= ?
                ORDER BY time_updated ASC, seq ASC
                """,
                (self._last_synced_updated_ms,),
            ).fetchall()
        except sqlite3.Error:
            return [], "", "cloud", 0.0

        events: list[OpenCodeUsageEvent] = []
        latest_model = ""
        latest_rt = "cloud"
        latest_speed = 0.0
        max_updated = self._last_synced_updated_ms

        for row in rows:
            updated_ms = int(row["time_updated"] or row["time_created"] or 0)
            if updated_ms > max_updated:
                max_updated = updated_ms
            try:
                payload = json.loads(row["data"])
            except (TypeError, ValueError):
                continue
            if not isinstance(payload, dict):
                continue
            tokens = payload.get("tokens")
            if not isinstance(tokens, dict):
                continue

            input_tok = max(0, int(tokens.get("input") or 0))
            output_tok = max(0, int(tokens.get("output") or 0))
            reasoning_tok = max(0, int(tokens.get("reasoning") or 0))
            cache = tokens.get("cache") if isinstance(tokens.get("cache"), dict) else {}
            cached_tok = max(0, int(cache.get("read") or 0)) + max(0, int(cache.get("write") or 0))
            total_tok = input_tok + output_tok + reasoning_tok + cached_tok
            if total_tok <= 0:
                continue

            model_name, runtime_kind = self._parse_model_field(payload.get("model"))
            session_id = str(row["session_id"])
            sess = sessions.get(session_id) or {}
            if not model_name:
                model_name, runtime_kind = self._parse_model_field(sess.get("model"))
            ws_label = _workspace_label(sess.get("directory"))

            time_obj = payload.get("time") if isinstance(payload.get("time"), dict) else {}
            ts_ms = time_obj.get("completed") or row["time_updated"] or row["time_created"]
            first_tok_ms = time_obj.get("firstToken")
            completed_ms = time_obj.get("completed") or time_obj.get("streamed")
            if output_tok > 2 and isinstance(first_tok_ms, (int, float)) and isinstance(completed_ms, (int, float)):
                gen_ms = completed_ms - first_tok_ms
                if gen_ms >= 50:
                    speed = output_tok / (gen_ms / 1000.0)
                    if speed <= 2000:
                        latest_speed = speed

            if model_name:
                latest_model = model_name
                latest_rt = runtime_kind

            events.append(
                OpenCodeUsageEvent(
                    timestamp=_ms_to_utc(ts_ms),
                    event_id=str(row["id"]),
                    session_id=session_id,
                    model=model_name or "OpenCode",
                    runtime_kind=runtime_kind,
                    workspace_label=ws_label,
                    input_tokens=input_tok,
                    output_tokens=output_tok,
                    cached_tokens=cached_tok,
                    reasoning_tokens=reasoning_tok,
                    total_tokens=total_tok,
                )
            )

        self._last_synced_updated_ms = max_updated
        return events, latest_model, latest_rt, latest_speed

    @staticmethod
    def _parse_model_field(raw: Any) -> tuple[str, str]:
        obj: dict[str, Any] | None = None
        if isinstance(raw, dict):
            obj = raw
        elif isinstance(raw, str) and raw.strip().startswith("{"):
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    obj = parsed
            except ValueError:
                obj = None
        elif isinstance(raw, str) and raw.strip():
            model_str = raw.strip()
            return model_str, classify_opencode_runtime("", model_str)

        if obj is None:
            return "", "cloud"
        model_id = str(obj.get("id") or obj.get("modelID") or "").strip()
        provider_id = str(obj.get("providerID") or obj.get("provider") or "").strip()
        return model_id, classify_opencode_runtime(provider_id, model_id)
