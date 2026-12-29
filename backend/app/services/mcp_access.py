"""NeuroDeck 只读 MCP 访问控制、设置持久化与工具执行器。

设计借鉴 Argus 的 AI 访问安全边界（仅参考设计思路）：
- 默认关闭，必须由用户在设置面板显式开启后才响应本机回环查询；
- 纯只读，不暴露卸载模型、修改配置或写入操作；
- 所有返回结果不含 prompt/response 内容，并对意外出现的用户主目录路径做脱敏替换；
- ``get_overview`` 显式返回本机带偏移的当前时间与数据库已记录的历史范围，减少模型猜错时间窗。
"""

from __future__ import annotations

import json
import os
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from app.core.time_ranges import calendar_range_start
from app.db.antigravity_analytics import query_antigravity_analytics
from app.db.claude_code_analytics import query_claude_code_analytics, query_opencode_analytics
from app.db.codex_analytics import query_codex_analytics
from app.db.history import HistoryRange, HistoryRepository
from app.db.history_events import (
    DEFAULT_GAP_THRESHOLD_SECONDS,
    query_history_events,
    query_history_series_with_gaps,
    query_recorded_history_bounds,
)
from app.db.operations import query_operations
from app.services.dashboard import DashboardService
from app.services.pricing import query_cost_analytics

_VALID_RANGES: set[str] = {"24H", "7D", "30D"}
_VALID_PROVIDERS: set[str] = {"codex", "antigravity", "claude_code", "opencode"}


def _time_arg_schema(desc: str) -> dict[str, object]:
    return {
        "type": "string",
        "description": (
            f"{desc}: ISO 8601 timestamp, e.g. 2026-12-29T14:30:00+08:00. "
            'Without a timezone offset it is interpreted as local time; "now" means current time.'
        ),
    }


MCP_TOOL_SCHEMAS: list[dict[str, object]] = [
    {
        "name": "get_overview",
        "description": (
            "Current state of this computer and all local AI workflows monitored by NeuroDeck: "
            "CPU, RAM, GPU (utilization, VRAM, temperature, power, limit, PCIe link, P-state, throttle reasons), "
            "disk I/O, active AI providers (Ollama, llama.cpp, Codex, Antigravity, Claude Code, OpenCode), "
            "the computer's current local time, and the earliest/latest timestamps of recorded history. "
            "Call this first before querying history ranges."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "get_provider_analytics",
        "description": (
            "Detailed read-only usage analytics for one coding assistant over 24H, 7D, or 30D: "
            "token breakdown (input/output/cached/reasoning), period comparison, top models, "
            "anonymized workspaces, recent sessions, and daily totals."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "provider": {
                    "type": "string",
                    "enum": ["codex", "antigravity", "claude_code", "opencode"],
                    "description": "Which coding assistant ledger to query.",
                },
                "range": {
                    "type": "string",
                    "enum": ["24H", "7D", "30D"],
                    "description": "Calendar-day window including today; defaults to 24H.",
                },
            },
            "required": ["provider"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_local_inference",
        "description": (
            "Local LLM proxy operations for Ollama and/or llama.cpp: total requests, success/failure/cancelled "
            "counts, average and peak tokens/s, top models, daily volume, and recent anonymized request records."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "source": {
                    "type": "string",
                    "enum": ["all", "ollama", "llama"],
                    "description": "Filter by local inference engine; defaults to all.",
                },
                "range": {
                    "type": "string",
                    "enum": ["24H", "7D", "30D"],
                    "description": "Calendar-day window; defaults to 24H.",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "description": "Number of recent requests to include; defaults to 20.",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_cost_summary",
        "description": (
            "Estimated equivalent API spend across all tracked AI providers, prompt cache savings, "
            "and estimated savings from running local Ollama/llama.cpp models instead of cloud APIs."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "range": {
                    "type": "string",
                    "enum": ["24H", "7D", "30D"],
                    "description": "Calendar-day window; defaults to 24H.",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_history_series",
        "description": (
            "Bucketed hardware utilization (CPU, GPU, GPU temp, RAM, VRAM) and local inference throughput "
            "(Ollama/llama.cpp tok/s) over a time window, returning averages, maxima, and explicit `gaps` "
            "where no telemetry was recorded (distinguishing sleep/downtime from zero load)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "range": {
                    "type": "string",
                    "enum": ["24H", "7D", "30D"],
                    "description": "Shortcut calendar range if `from`/`to` are omitted; defaults to 24H.",
                },
                "from": _time_arg_schema("Start of the query window"),
                "to": _time_arg_schema("End of the query window"),
                "points": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 200,
                    "description": "Maximum number of time buckets to return; defaults to 60.",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "find_history_events",
        "description": (
            "Sustained periods of high CPU, GPU, GPU temperature, RAM, or VRAM usage over a time window "
            "(newest first), each with duration, peak, peak time, and the most active AI provider during that window, "
            "interleaved with recording `gap` periods where no telemetry was captured."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "range": {
                    "type": "string",
                    "enum": ["24H", "7D", "30D"],
                    "description": "Shortcut calendar range if `from`/`to` are omitted; defaults to 24H.",
                },
                "from": _time_arg_schema("Start of the query window"),
                "to": _time_arg_schema("End of the query window"),
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "description": "Maximum number of events to return; defaults to 20.",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_recent_signals",
        "description": (
            "Recent NeuroDeck telemetry events and status transitions (provider connect/disconnect, "
            "model changes, completed local inferences, GPU high-utilization warnings)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 50,
                    "description": "Maximum number of signals to return; defaults to 20.",
                },
            },
            "additionalProperties": False,
        },
    },
]

_TOOL_NAME_SET = {str(tool["name"]) for tool in MCP_TOOL_SCHEMAS}


def parse_mcp_time(raw: str | None, *, default: datetime) -> datetime:
    """解析 MCP 工具传入的时间参数；无偏移量按本机时区解释，支持 'now'。"""

    if raw is None:
        return default
    cleaned = str(raw).strip()
    if not cleaned or cleaned.lower() == "now":
        return datetime.now(timezone.utc)
    dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        local_tz = datetime.now().astimezone().tzinfo or timezone.utc
        dt = dt.replace(tzinfo=local_tz)
    return dt.astimezone(timezone.utc)


def sanitize_for_mcp(value: Any) -> Any:
    """递归脱敏可能包含当前用户主目录路径的字符串，保护本机隐私。"""

    home = str(Path.home())
    placeholder = "%USERPROFILE%" if sys.platform == "win32" else "~"
    home_variants = {home, home.replace("\\", "/")}

    def _walk(item: Any) -> Any:
        if isinstance(item, str):
            out = item
            for prefix in home_variants:
                if prefix and prefix in out:
                    out = out.replace(prefix, placeholder)
            return out
        if isinstance(item, dict):
            return {k: _walk(v) for k, v in item.items()}
        if isinstance(item, list):
            return [_walk(v) for v in item]
        return item

    return _walk(value)


def mcp_config_path(database_path: Path) -> Path:
    """MCP 开关配置文件，保存在与 SQLite 同目录的 data/mcp_settings.json。"""

    return database_path.parent / "mcp_settings.json"


def mcp_script_path() -> Path:
    """返回可从任意工作目录直接启动的独立 MCP stdio 入口脚本路径。"""

    return Path(__file__).resolve().parents[2] / "neurodeck_mcp.py"


class McpAccessController:
    """管理只读 MCP 开关持久化与本次运行期间的访问审计状态。"""

    def __init__(self, database_path: Path) -> None:
        self._config_path = mcp_config_path(database_path)
        self._lock = threading.Lock()
        self._enabled = self._load_enabled()
        self._last_access_at: str | None = None
        self._last_client: str | None = None
        self._last_tool: str | None = None
        self._calls_since_start = 0

    def _load_enabled(self) -> bool:
        try:
            if self._config_path.is_file():
                data = json.loads(self._config_path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("enabled"), bool):
                    return bool(data["enabled"])
        except (OSError, json.JSONDecodeError):
            pass
        # 安全：默认关闭，避免未授权本机 AI 客户端在用户不知情时读取遥测数据。
        return False

    @property
    def enabled(self) -> bool:
        with self._lock:
            return self._enabled

    def set_enabled(self, enabled: bool) -> bool:
        with self._lock:
            self._enabled = bool(enabled)
            self._config_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = self._config_path.with_suffix(".json.tmp")
            payload = {"enabled": self._enabled}
            tmp_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp_path, self._config_path)
            return self._enabled

    def record_access(self, *, tool: str, client: str | None = None) -> None:
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        clean_client = (client or "unknown-client").strip()[:80] or "unknown-client"
        with self._lock:
            self._last_access_at = now_iso
            self._last_client = clean_client
            self._last_tool = tool
            self._calls_since_start += 1

    def status_payload(self, *, port: int) -> dict[str, object]:
        script = str(mcp_script_path())
        command = sys.executable
        args = [script, "--port", str(port)]
        config_obj = {
            "mcpServers": {
                "neurodeck": {
                    "command": command,
                    "args": args,
                }
            }
        }
        config_json = json.dumps(config_obj, indent=2, ensure_ascii=False)
        agent_prompt = (
            "Please add the read-only local NeuroDeck MCP server to your MCP configuration:\n"
            f"- Server name: neurodeck\n"
            f"- Transport: stdio\n"
            f"- Command: {command}\n"
            f"- Args: {json.dumps(args, ensure_ascii=False)}\n\n"
            "JSON snippet:\n"
            f"```json\n{config_json}\n```\n"
            "After saving the configuration, reload MCP servers so you can call `get_overview`, "
            "`get_provider_analytics`, `get_local_inference`, `get_cost_summary`, "
            "`get_history_series`, `find_history_events`, and `get_recent_signals`."
        )
        with self._lock:
            return {
                "enabled": self._enabled,
                "last_access_at": self._last_access_at,
                "last_client": self._last_client,
                "last_tool": self._last_tool,
                "calls_since_start": self._calls_since_start,
                "server_name": "neurodeck",
                "command": command,
                "args": args,
                "config_json": config_json,
                "agent_prompt": agent_prompt,
                "tools": [
                    {"name": str(t["name"]), "description": str(t["description"])}
                    for t in MCP_TOOL_SCHEMAS
                ],
            }


class McpToolError(Exception):
    """MCP 工具参数或状态错误。"""

    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _validate_range(raw: object) -> HistoryRange:
    value = str(raw or "24H").upper()
    if value not in _VALID_RANGES:
        raise McpToolError("invalid_params", f"range must be one of 24H, 7D, 30D (got {value!r}).")
    return value  # type: ignore[return-value]


def execute_mcp_tool(
    tool_name: str,
    arguments: dict[str, object] | None,
    *,
    dashboard_service: DashboardService,
    history_repository: HistoryRepository,
    pricing_cfg_path: Path,
    sampling_mode: str = "active",
) -> dict[str, object]:
    """同步执行单个只读 MCP 工具并返回脱敏后的结构化 JSON 对象。"""

    if tool_name not in _TOOL_NAME_SET:
        raise McpToolError("unknown_tool", f"Unknown MCP tool: {tool_name}", status_code=404)

    args = arguments or {}
    if not isinstance(args, dict):
        raise McpToolError("invalid_params", "Tool arguments must be a JSON object.")

    if tool_name == "get_overview":
        snap = dashboard_service.latest
        if snap is None:
            raise McpToolError(
                "not_ready",
                "NeuroDeck has not taken its first sample yet.",
                status_code=503,
            )
        local_now = datetime.now().astimezone()
        bounds = query_recorded_history_bounds(history_repository)
        providers = {}
        for key in ("ollama", "llama", "codex", "antigravity", "claude_code", "opencode"):
            p = getattr(snap, key)
            providers[key] = {
                "online": p.online,
                "status": p.status,
                "model": p.model,
                "tokens_today": p.total_tokens,
                "tokens_7d": p.tokens_7d,
                "tokens_30d": p.tokens_30d,
                "tokens_per_second": p.tokens_per_second,
                "inflight_requests": p.inflight_requests,
                "sessions_today": p.sessions_today,
                "completed_requests_today": p.completed_requests_today,
            }
        result: dict[str, object] = {
            "local_time": local_now.isoformat(timespec="seconds"),
            "utc_time": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "sampling_mode": sampling_mode,
            "recorded_history": bounds,
            "hardware": snap.hardware.model_dump(mode="json"),
            "providers": providers,
            "token_overlap": dict(snap.token_overlap),
        }
        return sanitize_for_mcp(result)

    if tool_name == "get_provider_analytics":
        provider = str(args.get("provider") or "").strip().lower()
        if provider not in _VALID_PROVIDERS:
            raise McpToolError(
                "invalid_params",
                "provider must be one of codex, antigravity, claude_code, opencode.",
            )
        time_range = _validate_range(args.get("range", "24H"))
        if provider == "codex":
            data = query_codex_analytics(history_repository, time_range)
        elif provider == "antigravity":
            data = query_antigravity_analytics(history_repository, time_range)
        elif provider == "claude_code":
            data = query_claude_code_analytics(history_repository, time_range)
        else:
            data = query_opencode_analytics(history_repository, time_range)
        return sanitize_for_mcp({"provider": provider, "range": time_range, "analytics": data})

    if tool_name == "get_local_inference":
        raw_source = str(args.get("source") or "all").strip().lower()
        if raw_source not in {"all", "ollama", "llama"}:
            raise McpToolError("invalid_params", "source must be all, ollama, or llama.")
        source = "" if raw_source == "all" else raw_source
        time_range = _validate_range(args.get("range", "24H"))
        limit = int(args.get("limit") or 20)
        limit = max(1, min(limit, 50))
        data = query_operations(history_repository, time_range, "", "", "", 1, limit, None, source)
        return sanitize_for_mcp({"source": raw_source, "range": time_range, "operations": data})

    if tool_name == "get_cost_summary":
        time_range = _validate_range(args.get("range", "24H"))
        data = query_cost_analytics(history_repository, time_range, pricing_cfg_path)
        return sanitize_for_mcp(data)

    if tool_name == "get_history_series":
        now = datetime.now(timezone.utc)
        time_range = _validate_range(args.get("range", "24H"))
        try:
            to_dt = parse_mcp_time(args.get("to") if isinstance(args.get("to"), str) else None, default=now)
            default_from = (
                to_dt - timedelta(hours=24)
                if args.get("to") and not args.get("range")
                else calendar_range_start(time_range, to_dt)
            )
            from_dt = parse_mcp_time(
                args.get("from") if isinstance(args.get("from"), str) else None,
                default=default_from,
            )
        except ValueError as exc:
            raise McpToolError("invalid_params", f"Invalid ISO 8601 timestamp: {exc}") from exc
        max_points = max(1, min(int(args.get("points") or 60), 200))
        data = query_history_series_with_gaps(
            history_repository,
            from_dt=from_dt,
            to_dt=to_dt,
            max_points=max_points,
            gap_threshold_seconds=DEFAULT_GAP_THRESHOLD_SECONDS,
        )
        return sanitize_for_mcp(data)

    if tool_name == "find_history_events":
        now = datetime.now(timezone.utc)
        time_range = _validate_range(args.get("range", "24H"))
        from_arg = args.get("from") if isinstance(args.get("from"), str) else None
        to_arg = args.get("to") if isinstance(args.get("to"), str) else None
        try:
            to_dt = parse_mcp_time(to_arg, default=now) if to_arg is not None else None
            from_dt = (
                parse_mcp_time(from_arg, default=(to_dt or now) - timedelta(hours=24))
                if from_arg is not None
                else None
            )
        except ValueError as exc:
            raise McpToolError("invalid_params", f"Invalid ISO 8601 timestamp: {exc}") from exc
        limit = max(1, min(int(args.get("limit") or 20), 50))
        data = query_history_events(
            history_repository,
            time_range,
            limit=limit,
            from_dt=from_dt,
            to_dt=to_dt,
        )
        return sanitize_for_mcp(data)

    if tool_name == "get_recent_signals":
        limit = max(1, min(int(args.get("limit") or 20), 50))
        signals = history_repository.load_recent_signals(limit)
        if not signals and dashboard_service.latest:
            signals = dashboard_service.latest.recent_signals[:limit]
        return sanitize_for_mcp(
            {"signals": [signal.model_dump(mode="json") for signal in signals]}
        )

    raise McpToolError("unknown_tool", f"Unknown MCP tool: {tool_name}", status_code=404)
