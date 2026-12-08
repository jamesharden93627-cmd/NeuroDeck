"""只读解析 Claude Code 本地 JSONL 会话日志，同时支持云端 Claude 与本地 Ollama 模型。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.collectors.base import BaseCollector
from app.db.history import HistoryRepository
from app.schemas.dashboard import ClaudeCodeUsageEvent, ProviderSnapshot, UsageBreakdown


def classify_claude_model_runtime(model: str) -> str:
    """区分 Claude Code 当前调用的是云端模型还是本地模型（如 Ollama 的 gemma4:26b）。"""

    cleaned = model.strip().lower()
    if not cleaned:
        return "cloud"
    if ":" in cleaned or cleaned.startswith(("ollama/", "local/", "lmstudio/")):
        return "local"
    if cleaned.startswith(("claude", "anthropic.", "us.anthropic.", "eu.anthropic.", "apac.anthropic.")):
        return "cloud"
    # 其余非 claude 且常见本地开源模型前缀（llama/qwen/gemma/deepseek/mistral/phi）归为 local
    if cleaned.startswith(("qwen", "gemma", "llama", "deepseek", "mistral", "phi", "codellama", "yi-")):
        return "local"
    return "cloud"


def _workspace_label_from_row(row: dict[str, Any], path: Path) -> str:
    """仅提取末级目录名作为匿名工作区标签，不保存完整本机路径。"""

    cwd = row.get("cwd")
    if isinstance(cwd, str) and cwd.strip():
        parts = [p for p in cwd.strip().replace("\\", "/").split("/") if p]
        if parts:
            return parts[-1]
    parent_name = path.parent.name.strip()
    if parent_name:
        segs = [s for s in parent_name.split("-") if s]
        return segs[-1] if segs else parent_name
    return "Unassigned"


class ClaudeCodeCollector(BaseCollector[ProviderSnapshot]):
    """增量只读扫描 ~/.claude/projects/**/*.jsonl，仅提取匿名 token 统计。

    重要去重逻辑：Claude Code 同一条 assistant 回复包含多个内容块（thinking/text/tool_use）时，
    会写出多行相同 `message.id` 的记录。按 `(session_id, message.id)` 去重，并以更大
    total_tokens 更新流式末帧，避免重复累加。
    """

    def __init__(
        self,
        claude_home: Path,
        tail_bytes: int = 2_097_152,
        active_window_seconds: float = 30.0,
        history_repository: HistoryRepository | None = None,
    ) -> None:
        self._home = claude_home
        self._projects_root = claude_home / "projects"
        self._tail_bytes = tail_bytes
        self._active_window_seconds = max(1.0, active_window_seconds)
        self._history_repository = history_repository

        self._usage_offsets: dict[Path, int] = {}
        # event_id -> (day, input, output, cached, reasoning, total, session_id, runtime_kind)
        self._accepted_by_id: dict[str, tuple[date, int, int, int, int, int, str, str]] = {}
        self._daily_audit: dict[date, dict[str, int]] = {}
        self._pending_usage_events: list[ClaudeCodeUsageEvent] = []
        self._latest_model: str = ""
        self._latest_runtime_kind: str = "cloud"
        self._latest_event_time: datetime | None = None

    async def collect(self) -> ProviderSnapshot:
        """在线程池中扫描 JSONL，避免文件 I/O 阻塞事件循环。"""

        return await asyncio.to_thread(self._collect_sync)

    def _collect_sync(self) -> ProviderSnapshot:
        has_home = self._home.exists()
        transcripts = self._find_transcripts() if has_home else []

        if transcripts:
            self._refresh_daily_usage(transcripts)

        synced_proxy = 0
        if self._history_repository is not None:
            synced_proxy = self._history_repository.sync_claude_proxy_messages()

        if not has_home and synced_proxy == 0:
            return ProviderSnapshot(
                provider="claude_code",
                online=False,
                status="offline",
                detail="Claude Code home not found",
            )

        if not transcripts:
            return self._apply_daily_usage(
                ProviderSnapshot(
                    provider="claude_code",
                    online=True,
                    status="idle",
                    model=self._latest_model or "Claude Code",
                    detail="Claude Code · proxy /v1/messages" if synced_proxy > 0 else "Claude Code home detected, no sessions yet",
                )
            )

        latest = max(transcripts, key=lambda p: p.stat().st_mtime)
        active = self._is_recently_updated(latest)
        model_name = self._latest_model or "Claude Code"
        runtime_label = "local model" if self._latest_runtime_kind == "local" else "cloud model"

        return self._apply_daily_usage(
            ProviderSnapshot(
                provider="claude_code",
                online=True,
                status="active" if active else "idle",
                model=model_name,
                detail=f"Claude Code · {runtime_label}",
            )
        )

    def _find_transcripts(self) -> list[Path]:
        if not self._projects_root.exists():
            return []
        try:
            return [
                path
                for path in self._projects_root.rglob("*.jsonl")
                if path.is_file()
            ]
        except OSError:
            return []

    def _refresh_daily_usage(self, transcripts: list[Path]) -> None:
        current_files = set(transcripts)
        cache_invalid = not set(self._usage_offsets).issubset(current_files)
        if not cache_invalid:
            for path, offset in self._usage_offsets.items():
                try:
                    if path.stat().st_size < offset:
                        cache_invalid = True
                        break
                except OSError:
                    cache_invalid = True
                    break

        if cache_invalid:
            self._usage_offsets.clear()
            self._accepted_by_id.clear()
            self._daily_audit.clear()
            self._latest_model = ""
            self._latest_event_time = None

        for path in transcripts:
            self._scan_appended_usage(path)

        if self._history_repository is not None and self._pending_usage_events:
            self._history_repository.save_claude_code_usage(self._pending_usage_events)
            self._pending_usage_events.clear()

        cutoff = datetime.now().astimezone().date() - timedelta(days=31)
        for event_id in [k for k, v in self._accepted_by_id.items() if v[0] < cutoff]:
            self._accepted_by_id.pop(event_id, None)
        for day in [d for d in self._daily_audit if d < cutoff]:
            self._daily_audit.pop(day, None)

    def _scan_appended_usage(self, path: Path) -> None:
        offset = self._usage_offsets.get(path, 0)
        try:
            size = path.stat().st_size
            if size <= offset:
                return
            with path.open("rb") as handle:
                handle.seek(offset)
                while True:
                    line_start = handle.tell()
                    raw = handle.readline()
                    if not raw:
                        break
                    complete_line = raw.endswith(b"\n")
                    try:
                        row = json.loads(raw)
                    except (json.JSONDecodeError, UnicodeDecodeError):
                        if not complete_line:
                            handle.seek(line_start)
                            break
                    else:
                        if isinstance(row, dict):
                            self._accumulate_usage(path, row)
                    offset = handle.tell()
        except OSError:
            return
        self._usage_offsets[path] = offset

    def _accumulate_usage(self, path: Path, row: dict[str, Any]) -> None:
        if row.get("type") != "assistant":
            return
        message = row.get("message")
        if not isinstance(message, dict):
            return
        usage = message.get("usage")
        if not isinstance(usage, dict):
            return

        input_tokens = self._number(usage, "input_tokens")
        output_tokens = self._number(usage, "output_tokens")
        cache_read = self._number(usage, "cache_read_input_tokens")
        cache_create = self._number(usage, "cache_creation_input_tokens")
        cached_tokens = cache_read + cache_create
        out_details = usage.get("output_tokens_details")
        reasoning_tokens = self._number(out_details, "thinking_tokens") if isinstance(out_details, dict) else 0
        total_tokens = input_tokens + output_tokens + cached_tokens

        if total_tokens <= 0:
            return

        event_time = self._event_datetime(row)
        if event_time is None:
            return
        event_day = event_time.astimezone().date()

        raw_session = str(row.get("sessionId") or path.stem)
        msg_id = str(message.get("id") or "").strip()
        row_uuid = str(row.get("uuid") or "").strip()
        model = str(message.get("model") or "").strip() or "Claude Code"
        runtime_kind = classify_claude_model_runtime(model)
        workspace_label = _workspace_label_from_row(row, path)

        if self._latest_event_time is None or event_time >= self._latest_event_time:
            self._latest_event_time = event_time
            self._latest_model = model
            self._latest_runtime_kind = runtime_kind

        if msg_id:
            event_id = hashlib.sha256(f"cc:{raw_session}:{msg_id}".encode("utf-8")).hexdigest()
        else:
            event_id = hashlib.sha256(
                f"cc:{raw_session}:{row_uuid}:{event_time.isoformat()}:{total_tokens}".encode("utf-8")
            ).hexdigest()

        audit = self._daily_audit.setdefault(
            event_day,
            {"raw_tokens": 0, "accepted_tokens": 0, "duplicate_tokens": 0, "duplicate_events": 0},
        )
        audit["raw_tokens"] += total_tokens

        existing = self._accepted_by_id.get(event_id)
        if existing is not None:
            prev_day, _, _, _, _, prev_total, _, _ = existing
            if total_tokens <= prev_total:
                audit["duplicate_events"] += 1
                audit["duplicate_tokens"] += total_tokens
                return
            # 同一 message.id 的后续流式块更新了更大的输出 token：把前一次计为重复并替换采纳值
            prev_audit = self._daily_audit.setdefault(
                prev_day,
                {"raw_tokens": 0, "accepted_tokens": 0, "duplicate_tokens": 0, "duplicate_events": 0},
            )
            prev_audit["accepted_tokens"] = max(0, prev_audit["accepted_tokens"] - prev_total)
            prev_audit["duplicate_tokens"] += prev_total
            prev_audit["duplicate_events"] += 1

        self._accepted_by_id[event_id] = (
            event_day,
            input_tokens,
            output_tokens,
            cached_tokens,
            reasoning_tokens,
            total_tokens,
            raw_session,
            runtime_kind,
        )
        audit["accepted_tokens"] += total_tokens

        if self._history_repository is not None:
            anonymous_session = hashlib.sha256(raw_session.encode("utf-8")).hexdigest()[:24]
            self._pending_usage_events.append(
                ClaudeCodeUsageEvent(
                    timestamp=event_time,
                    event_id=event_id,
                    session_id=anonymous_session,
                    model=model,
                    runtime_kind=runtime_kind,
                    workspace_label=workspace_label,
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    cached_tokens=cached_tokens,
                    reasoning_tokens=reasoning_tokens,
                    total_tokens=total_tokens,
                )
            )

    def usage_audit(self, days: int = 30) -> dict[str, int]:
        today = datetime.now().astimezone().date()
        cutoff = today - timedelta(days=days - 1)
        keys = ("raw_tokens", "accepted_tokens", "duplicate_tokens", "duplicate_events")
        rows = list(self._daily_audit.items())
        return {key: sum(value[key] for day, value in rows if cutoff <= day <= today) for key in keys}

    def _apply_daily_usage(self, snapshot: ProviderSnapshot) -> ProviderSnapshot:
        today = datetime.now().astimezone().date()
        yesterday = today - timedelta(days=1)

        if self._history_repository is not None:
            summary = self._history_repository.get_claude_code_usage_summary()
            today_usage = summary.range_usage.get("24H", UsageBreakdown())
            # 若数据库最新记录（如经由 :11435 /v1/messages 代理捕获的新请求）比本地 JSONL 更新，优先采用数据库最新模型名
            model = summary.model or snapshot.model
            detail = snapshot.detail
            if summary.model and classify_claude_model_runtime(summary.model) == "local":
                detail = "Claude Code · local model"
            return snapshot.model_copy(
                update={
                    "model": model,
                    "detail": detail,
                    "total_tokens": today_usage.total_tokens,
                    "input_tokens": today_usage.input_tokens,
                    "output_tokens": today_usage.output_tokens,
                    "cached_tokens": today_usage.cached_tokens,
                    "reasoning_tokens": today_usage.reasoning_tokens,
                    "sessions_today": today_usage.interactions,
                    "previous_day_tokens": summary.previous_day_tokens,
                    "tokens_7d": summary.range_usage.get("7D", today_usage).total_tokens,
                    "tokens_30d": summary.range_usage.get("30D", today_usage).total_tokens,
                    "range_usage": summary.range_usage,
                }
            )

        def aggregate(days: int) -> UsageBreakdown:
            cutoff = today - timedelta(days=days - 1)
            inp = out = cached = reas = tot = count = 0
            sessions: set[str] = set()
            for day, i, o, c, r, t, sess, _ in self._accepted_by_id.values():
                if cutoff <= day <= today:
                    inp += i
                    out += o
                    cached += c
                    reas += r
                    tot += t
                    count += 1
                    sessions.add(sess)
            return UsageBreakdown(
                total_tokens=tot,
                input_tokens=inp,
                output_tokens=out,
                cached_tokens=cached,
                reasoning_tokens=reas,
                interactions=len(sessions),
                exact_completions=count,
            )

        u24 = aggregate(1)
        u7 = aggregate(7)
        u30 = aggregate(30)
        prev_day = sum(t for day, _, _, _, _, t, _, _ in self._accepted_by_id.values() if day == yesterday)
        return snapshot.model_copy(
            update={
                "total_tokens": u24.total_tokens,
                "input_tokens": u24.input_tokens,
                "output_tokens": u24.output_tokens,
                "cached_tokens": u24.cached_tokens,
                "reasoning_tokens": u24.reasoning_tokens,
                "sessions_today": u24.interactions,
                "previous_day_tokens": prev_day,
                "tokens_7d": u7.total_tokens,
                "tokens_30d": u30.total_tokens,
                "range_usage": {"24H": u24, "7D": u7, "30D": u30},
            }
        )

    def _is_recently_updated(self, path: Path) -> bool:
        try:
            age = time.time() - path.stat().st_mtime
            return 0 <= age <= self._active_window_seconds
        except OSError:
            return False

    @staticmethod
    def _event_datetime(row: dict[str, Any]) -> datetime | None:
        raw_ts = row.get("timestamp")
        if not isinstance(raw_ts, str):
            return None
        try:
            parsed = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.astimezone()
        return parsed

    @staticmethod
    def _number(container: dict[str, Any], key: str) -> int:
        value = container.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return max(0, int(value))
        return 0
