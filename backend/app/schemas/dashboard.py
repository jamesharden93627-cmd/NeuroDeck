"""Overview API 使用的统一数据结构。"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field
from app.core.time_ranges import calendar_range_starts


def utc_now() -> datetime:
    """返回带时区的 UTC 时间，避免前端混用本地时间与无时区时间。"""

    return datetime.now(timezone.utc)


class UsageBreakdown(BaseModel):
    """单个供应商在一个时间范围内的精确用量分项。"""

    total_tokens: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    reasoning_tokens: int = 0
    interactions: int = 0
    exact_completions: int = 0


class ProviderSnapshot(BaseModel):
    """Ollama 或 Codex 的标准化实时状态。"""

    provider: str
    online: bool = False
    model: str = "Unavailable"
    status: str = "offline"
    total_tokens: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    reasoning_tokens: int = 0
    tokens_per_second: float = 0.0
    last_tokens_per_second: float = 0.0
    context_used: int = 0
    context_size: int = 0
    sessions_today: int = 0
    completed_requests_today: int = 0
    previous_day_tokens: int = 0
    tokens_7d: int = 0
    tokens_30d: int = 0
    range_usage: dict[str, UsageBreakdown] = Field(default_factory=dict)
    live_output_tokens: int = 0
    inflight_requests: int = 0
    metric_precision: str = "exact"
    detail: str | None = None


class DiskVolumeInfo(BaseModel):
    """单个逻辑卷容量与占用摘要。"""

    mount: str
    device: str = ""
    fstype: str = ""
    used_gb: float = 0.0
    total_gb: float = 0.0
    percent: float = 0.0


class HardwareSnapshot(BaseModel):
    """本机 CPU、内存、磁盘、网络与首张 GPU 的实时状态。"""

    cpu_name: str = ""
    cpu_cores_physical: int = 0
    cpu_cores_logical: int = 0
    cpu_usage: float = 0.0
    cpu_kernel_usage: float = 0.0
    cpu_per_core_usage: list[float] = Field(default_factory=list)
    cpu_frequency_mhz: float = 0.0
    cpu_base_frequency_mhz: float = 0.0
    ram_used_gb: float = 0.0
    ram_total_gb: float = 0.0
    ram_available_gb: float = 0.0
    ram_cached_gb: float | None = None
    ram_free_gb: float | None = None
    ram_committed_gb: float | None = None
    ram_commit_limit_gb: float | None = None
    gpu_available: bool = False
    gpu_name: str = "GPU unavailable"
    gpu_usage: float = 0.0
    vram_used_gb: float = 0.0
    vram_total_gb: float = 0.0
    gpu_temperature_c: float | None = None
    gpu_hotspot_c: float | None = None
    gpu_power_w: float | None = None
    gpu_fan_percent: float | None = None
    gpu_clock_mhz: float | None = None
    # 扩展遥测：缺测一律为 None/空，不用 0 伪装读数。
    gpu_power_limit_w: float | None = None
    gpu_pcie_gen: int | None = None
    gpu_pcie_width: int | None = None
    gpu_pstate: str | None = None
    # "spinning" | "stopped"（有风扇但停转）| "no_fan"（板卡无风扇/不支持）| None
    gpu_fan_state: str | None = None
    # 当前生效的降频原因：power_cap / sw_thermal / hw_thermal / hw_slowdown / power_brake / ...
    gpu_throttle_reasons: list[str] = Field(default_factory=list)
    # 本次后端运行以来各降频原因累计生效秒数。
    gpu_throttle_seconds: dict[str, float] = Field(default_factory=dict)
    # "nvml" | "nvidia-smi" | "adl" | "windows" | None
    gpu_telemetry_source: str | None = None
    # "discrete" | "integrated" | None
    gpu_kind: str | None = None
    # True 表示 GPU 空闲退避中，驱动读数可能沿用最多 20 秒前的值。
    gpu_low_power: bool = False
    disk_read_mb_s: float = 0.0
    disk_write_mb_s: float = 0.0
    disk_volumes: list[DiskVolumeInfo] = Field(default_factory=list)
    net_recv_mb_s: float = 0.0
    net_send_mb_s: float = 0.0
    net_interface_name: str = ""
    process_count: int = 0
    thread_count: int = 0
    handle_count: int | None = None
    uptime_seconds: int = 0


class TrendPoint(BaseModel):
    """硬件和实时吞吐量的采样趋势；Token 长周期曲线使用独立事件账本。"""

    timestamp: datetime = Field(default_factory=utc_now)
    ollama_tokens: int = 0
    llama_tokens: int = 0
    codex_tokens: int = 0
    antigravity_tokens: int = 0
    claude_code_tokens: int = 0
    opencode_tokens: int = 0
    ollama_tokens_per_second: float = 0.0
    llama_tokens_per_second: float = 0.0
    cpu_usage: float = 0.0
    cpu_kernel_usage: float = 0.0
    gpu_usage: float = 0.0
    gpu_temperature_c: float | None = None
    ram_usage: float = 0.0
    vram_usage: float = 0.0
    disk_read_mb_s: float = 0.0
    disk_write_mb_s: float = 0.0
    net_recv_mb_s: float = 0.0
    net_send_mb_s: float = 0.0


class SignalEvent(BaseModel):
    """Overview 右下角最近信号流中的一条安全事件。"""

    timestamp: datetime = Field(default_factory=utc_now)
    source: str
    event: str
    detail: str
    severity: str = "ok"


class OllamaUsageEvent(BaseModel):
    """一次经过 NeuroDeck 代理的匿名化 Ollama 使用记录。"""

    timestamp: datetime = Field(default_factory=utc_now)
    request_id: str
    endpoint: str
    model: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_duration_ns: int = 0
    prompt_eval_duration_ns: int = 0
    eval_duration_ns: int = 0
    tokens_per_second: float = 0.0
    status: str = "completed"
    http_status: int | None = None
    metric_precision: str = "exact"
    error_type: str | None = None


class CodexUsageEvent(BaseModel):
    """一次从 Codex 本地日志提取的匿名 Token 用量事件。

    total_tokens 是本次响应增量；activity_tokens 保留同一时刻的会话累计快照，
    仅用于与 Codex 桌面端“Token 活动”这类累计样本口径对账。
    """

    timestamp: datetime = Field(default_factory=utc_now)
    event_id: str
    session_id: str
    model: str = ""
    workspace_id: str = ""
    workspace_label: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0
    activity_tokens: int = 0


class AntigravityUsageEvent(BaseModel):
    """一次从 Antigravity transcript 提取的匿名 Token 用量事件。"""

    timestamp: datetime = Field(default_factory=utc_now)
    event_id: str
    session_id: str
    model: str = ""
    workspace_label: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0


class ClaudeCodeUsageEvent(BaseModel):
    """一次从 Claude Code 本地 JSONL 提取的匿名 Token 用量事件（兼容云端与本地模型）。"""

    timestamp: datetime = Field(default_factory=utc_now)
    event_id: str
    session_id: str
    model: str = ""
    runtime_kind: str = "cloud"  # "cloud" | "local"
    workspace_label: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0


class OpenCodeUsageEvent(BaseModel):
    """一次从 OpenCode 本地 SQLite 提取的匿名 Token 用量事件（兼容云端与本地模型）。"""

    timestamp: datetime = Field(default_factory=utc_now)
    event_id: str
    session_id: str
    model: str = ""
    runtime_kind: str = "cloud"  # "cloud" | "local"
    workspace_label: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    reasoning_tokens: int = 0
    total_tokens: int = 0


class TokenVolumeBucket(BaseModel):
    """按小时或自然日聚合的供应商 Token 增量。"""

    timestamp: datetime
    ollama_tokens: int = 0
    llama_tokens: int = 0
    codex_tokens: int = 0
    antigravity_tokens: int = 0
    claude_code_tokens: int = 0
    opencode_tokens: int = 0


class TokenActivityPoint(BaseModel):
    """从事件账本按固定时间桶重建的供应商累计 Token 曲线点。"""

    timestamp: datetime
    ollama_tokens: int = 0
    llama_tokens: int = 0
    codex_tokens: int = 0
    antigravity_tokens: int = 0
    claude_code_tokens: int = 0
    opencode_tokens: int = 0


class CodexUsageSummary(BaseModel):
    """Codex 持久化事件在常用自然日范围内的汇总。"""

    model: str = ""
    previous_day_tokens: int = 0
    range_usage: dict[str, UsageBreakdown] = Field(default_factory=dict)


class AntigravityUsageSummary(BaseModel):
    """Antigravity 持久化事件在常用自然日范围内的汇总。"""

    model: str = ""
    previous_day_tokens: int = 0
    range_usage: dict[str, UsageBreakdown] = Field(default_factory=dict)


class ClaudeCodeUsageSummary(BaseModel):
    """Claude Code 持久化事件在常用自然日范围内的汇总（含云端/本地分类）。"""

    model: str = ""
    previous_day_tokens: int = 0
    range_usage: dict[str, UsageBreakdown] = Field(default_factory=dict)
    cloud_tokens_24h: int = 0
    local_tokens_24h: int = 0


class OllamaUsageSummary(BaseModel):
    """Ollama Collector 合并使用的代理累计统计。"""

    model: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    tokens_per_second: float = 0.0
    context_used: int = 0
    requests_today: int = 0
    completed_requests_today: int = 0
    previous_day_tokens: int = 0
    tokens_7d: int = 0
    tokens_30d: int = 0
    range_usage: dict[str, UsageBreakdown] = Field(default_factory=dict)
    last_request_at: datetime | None = None


class AccountingSummary(BaseModel):
    """Codex 本地日志在一个自然日范围内的原始值与去重结果。"""

    raw_tokens: int = 0
    accepted_tokens: int = 0
    duplicate_tokens: int = 0
    duplicate_events: int = 0


class OverviewSnapshot(BaseModel):
    """前端首次加载与 WebSocket 推送共用的完整快照。"""

    timestamp: datetime = Field(default_factory=utc_now)
    mode: str = "live"
    range_starts: dict[str, datetime] = Field(default_factory=calendar_range_starts)
    ollama: ProviderSnapshot
    llama: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="llama", online=False, status="offline")
    )
    codex: ProviderSnapshot
    antigravity: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="antigravity", online=False, status="offline")
    )
    claude_code: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="claude_code", online=False, status="offline")
    )
    opencode: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="opencode", online=False, status="offline")
    )
    codex_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    antigravity_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    claude_code_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    token_overlap: dict[str, int] = Field(default_factory=dict)
    hardware: HardwareSnapshot
    history: list[TrendPoint] = Field(default_factory=list)
    recent_signals: list[SignalEvent] = Field(default_factory=list)


class RealtimeUpdate(BaseModel):
    """WebSocket 使用的轻量增量帧，避免每秒重复发送整段历史。"""

    type: Literal["realtime_update"] = "realtime_update"
    timestamp: datetime = Field(default_factory=utc_now)
    mode: str = "live"
    range_starts: dict[str, datetime] = Field(default_factory=calendar_range_starts)
    ollama: ProviderSnapshot
    llama: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="llama", online=False, status="offline")
    )
    codex: ProviderSnapshot
    antigravity: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="antigravity", online=False, status="offline")
    )
    claude_code: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="claude_code", online=False, status="offline")
    )
    opencode: ProviderSnapshot = Field(
        default_factory=lambda: ProviderSnapshot(provider="opencode", online=False, status="offline")
    )
    codex_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    antigravity_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    claude_code_accounting: dict[str, AccountingSummary] = Field(default_factory=dict)
    token_overlap: dict[str, int] = Field(default_factory=dict)
    hardware: HardwareSnapshot
    history_point: TrendPoint | None = None
    # 兼容：旧版前端会读取 history.at(-1)；保留空数组可避免热升级时页面崩溃。
    history: list[TrendPoint] = Field(default_factory=list)
    recent_signals: list[SignalEvent] = Field(default_factory=list)

    @classmethod
    def from_snapshot(cls, snapshot: OverviewSnapshot) -> "RealtimeUpdate":
        """从完整 REST 快照生成单点增量，保留实时页面所需状态。"""

        return cls(
            timestamp=snapshot.timestamp,
            mode=snapshot.mode,
            range_starts=snapshot.range_starts,
            ollama=snapshot.ollama,
            llama=snapshot.llama,
            codex=snapshot.codex,
            antigravity=snapshot.antigravity,
            claude_code=snapshot.claude_code,
            opencode=snapshot.opencode,
            codex_accounting=snapshot.codex_accounting,
            antigravity_accounting=snapshot.antigravity_accounting,
            claude_code_accounting=snapshot.claude_code_accounting,
            token_overlap=snapshot.token_overlap,
            hardware=snapshot.hardware,
            history_point=snapshot.history[-1] if snapshot.history else None,
            recent_signals=snapshot.recent_signals,
        )
