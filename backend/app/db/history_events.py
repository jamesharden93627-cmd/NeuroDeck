"""基于持久化趋势点与 AI 事件账本的区间异常事件汇总与采样空档（gap）检测。

设计参考 Argus `history/events.rs`（仅借鉴思路，未复制代码）：
- 把单点阈值告警升级为按分钟持续时间判定的**区间事件**（from / to / duration_seconds / peak / peak_at / threshold / unit），
  相隔不超过 3 分钟的同类型高负载段自动合并；
- 显式识别并输出超过阈值的**未采集/休眠空档**（``kind: "gap"``），与真实的 0 负载严格区分；
- 对已检出的高负载区间，回查对应时段各 AI 引擎的 token 用量账本，归因主要活跃负载（``top``）。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from app.core.time_ranges import calendar_range_start
from app.db.history import HistoryRange, HistoryRepository

# 与 Argus 一致：合并间隔 ≤ 3 分钟的相邻同类型事件；默认 ≥ 10 分钟无采样视为记录空档。
MERGE_GAP_SECONDS = 180
DEFAULT_GAP_THRESHOLD_SECONDS = 600


@dataclass(frozen=True, slots=True)
class MetricRule:
    """单个硬件资源维度的持续异常判定规则。"""

    kind: str
    column: str
    threshold: float
    unit: str
    min_duration_seconds: int = 60


RULES: tuple[MetricRule, ...] = (
    MetricRule(kind="cpu", column="cpu_usage", threshold=85.0, unit="%", min_duration_seconds=60),
    MetricRule(kind="gpu", column="gpu_usage", threshold=85.0, unit="%", min_duration_seconds=60),
    MetricRule(kind="gpu_temp", column="gpu_temperature_c", threshold=80.0, unit="°C", min_duration_seconds=60),
    MetricRule(kind="ram", column="ram_usage", threshold=88.0, unit="%", min_duration_seconds=60),
    MetricRule(kind="vram", column="vram_usage", threshold=88.0, unit="%", min_duration_seconds=60),
)

_PROVIDER_LABELS: dict[str, str] = {
    "ollama": "Ollama",
    "llama": "llama.cpp",
    "codex": "Codex",
    "antigravity": "Antigravity",
    "claude_code": "Claude Code",
    "opencode": "OpenCode",
}


def _parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _detect_gaps(
    timestamps: list[datetime],
    gap_threshold_seconds: int,
) -> list[dict[str, object]]:
    """从有序采样时间戳中检出超过阈值的记录空档。"""

    gaps: list[dict[str, object]] = []
    if len(timestamps) < 2:
        return gaps
    for prev, curr in zip(timestamps, timestamps[1:]):
        delta = int((curr - prev).total_seconds())
        if delta >= gap_threshold_seconds:
            gaps.append(
                {
                    "kind": "gap",
                    "from": _format_iso(prev),
                    "to": _format_iso(curr),
                    "duration_seconds": delta,
                }
            )
    return gaps


def _detect_rule_events(
    samples: list[tuple[datetime, dict[str, float | None]]],
    rule: MetricRule,
    gap_threshold_seconds: int,
) -> list[dict[str, object]]:
    """针对单条规则按 UTC 分钟聚合、合并相邻段并筛选满足持续时长的区间事件。"""

    if not samples:
        return []

    # 先按 UTC 自然分钟汇总：记录该分钟的最大值及其精确采样时间，同时保留最后一条样本时间。
    # 这样在 10s 采样下既平滑毛刺，又能精确回溯 peak_at。
    minute_buckets: dict[int, tuple[datetime, datetime, float, datetime]] = {}
    for ts, metrics in samples:
        value = metrics.get(rule.column)
        if value is None:
            continue
        minute_key = int(ts.timestamp() // 60)
        entry = minute_buckets.get(minute_key)
        if entry is None:
            minute_buckets[minute_key] = (ts, ts, value, ts)
        else:
            first_ts, _, peak_val, peak_ts = entry
            if value > peak_val:
                peak_val, peak_ts = value, ts
            minute_buckets[minute_key] = (first_ts, ts, peak_val, peak_ts)

    ordered_minutes = sorted(minute_buckets.items(), key=lambda item: item[0])
    raw_segments: list[dict[str, object]] = []
    active: dict[str, object] | None = None
    last_minute_key: int | None = None

    for minute_key, (first_ts, last_ts, peak_val, peak_ts) in ordered_minutes:
        # 跨越记录空档时必须打断当前段，不能把休眠前后错误拼成连续高负载。
        if active is not None and last_minute_key is not None:
            minute_gap_sec = (minute_key - last_minute_key) * 60
            if minute_gap_sec >= gap_threshold_seconds:
                raw_segments.append(active)
                active = None

        last_minute_key = minute_key
        if peak_val >= rule.threshold:
            if active is None:
                active = {
                    "start_ts": first_ts,
                    "end_ts": last_ts,
                    "start_min": minute_key,
                    "end_min": minute_key,
                    "peak": peak_val,
                    "peak_at": peak_ts,
                }
            else:
                active["end_ts"] = last_ts
                active["end_min"] = minute_key
                if peak_val > float(active["peak"]):
                    active["peak"] = peak_val
                    active["peak_at"] = peak_ts
        else:
            if active is not None:
                raw_segments.append(active)
                active = None

    if active is not None:
        raw_segments.append(active)

    if not raw_segments:
        return []

    # 合并中间相隔不超过 MERGE_GAP_SECONDS（3 分钟）且未跨空档的同类型段。
    merged: list[dict[str, object]] = [raw_segments[0]]
    for seg in raw_segments[1:]:
        prev = merged[-1]
        gap_sec = (seg["start_ts"] - prev["end_ts"]).total_seconds()  # type: ignore[operator]
        if 0 <= gap_sec <= MERGE_GAP_SECONDS:
            prev["end_ts"] = seg["end_ts"]
            prev["end_min"] = seg["end_min"]
            if float(seg["peak"]) > float(prev["peak"]):
                prev["peak"] = seg["peak"]
                prev["peak_at"] = seg["peak_at"]
        else:
            merged.append(seg)

    # 过滤掉持续时间不足的瞬时抖动：
    # 若跨越 ≥ 2 个自然分钟，或精确起止时间差 ≥ min_duration_seconds，则视为有效持续区间。
    result: list[dict[str, object]] = []
    for seg in merged:
        start_ts: datetime = seg["start_ts"]  # type: ignore[assignment]
        end_ts: datetime = seg["end_ts"]  # type: ignore[assignment]
        minute_span_seconds = (int(seg["end_min"]) - int(seg["start_min"]) + 1) * 60
        exact_span_seconds = int(round((end_ts - start_ts).total_seconds()))
        effective_duration = max(exact_span_seconds, minute_span_seconds if int(seg["end_min"]) > int(seg["start_min"]) else 0)
        # 单分钟内若精确跨度不足 30 秒，且只占 1 个分钟桶，则判定为瞬时尖峰。
        if effective_duration < rule.min_duration_seconds and exact_span_seconds < rule.min_duration_seconds:
            continue
        duration_seconds = max(rule.min_duration_seconds, exact_span_seconds)
        result.append(
            {
                "kind": rule.kind,
                "from": _format_iso(start_ts),
                "to": _format_iso(end_ts),
                "duration_seconds": duration_seconds,
                "peak": round(float(seg["peak"]), 1),
                "peak_at": _format_iso(seg["peak_at"]),  # type: ignore[arg-type]
                "threshold": rule.threshold,
                "unit": rule.unit,
                "top": None,
            }
        )
    return result


def _attribute_top_provider(
    connection: sqlite3.Connection,
    from_iso: str,
    to_iso: str,
) -> dict[str, object] | None:
    """回查高负载区间内各 AI 引擎账本，找出贡献 token 最多的活跃负载。"""

    # 前后各放宽 60 秒窗口，覆盖推理完成写日志与硬件负载峰值之间的小幅时间偏移。
    window_start = _format_iso(_parse_iso(from_iso) - timedelta(seconds=60))
    window_end = _format_iso(_parse_iso(to_iso) + timedelta(seconds=60))

    queries: tuple[tuple[str, str], ...] = (
        (
            "ollama",
            """
            SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0)
            FROM ollama_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
        (
            "llama",
            """
            SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0)
            FROM llama_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
        (
            "codex",
            """
            SELECT COALESCE(SUM(total_tokens), 0)
            FROM codex_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
        (
            "antigravity",
            """
            SELECT COALESCE(SUM(total_tokens), 0)
            FROM antigravity_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
        (
            "claude_code",
            """
            SELECT COALESCE(SUM(total_tokens), 0)
            FROM claude_code_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
        (
            "opencode",
            """
            SELECT COALESCE(SUM(total_tokens), 0)
            FROM opencode_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            """,
        ),
    )

    best_provider: str | None = None
    best_tokens = 0
    for provider, sql in queries:
        try:
            row = connection.execute(sql, (window_start, window_end)).fetchone()
            tokens = int(row[0] or 0) if row else 0
        except sqlite3.Error:
            tokens = 0
        if tokens > best_tokens:
            best_tokens = tokens
            best_provider = provider

    if best_provider is None or best_tokens <= 0:
        return None
    return {
        "provider": best_provider,
        "label": _PROVIDER_LABELS.get(best_provider, best_provider),
        "tokens": best_tokens,
    }


def query_history_events(
    repository: HistoryRepository,
    time_range: HistoryRange = "24H",
    limit: int = 50,
    *,
    from_dt: datetime | None = None,
    to_dt: datetime | None = None,
    gap_threshold_seconds: int = DEFAULT_GAP_THRESHOLD_SECONDS,
) -> dict[str, object]:
    """查询指定范围的持续硬件异常事件与采样空档，按开始时间倒序返回。"""

    now = datetime.now(timezone.utc)
    start_dt = from_dt.astimezone(timezone.utc) if from_dt is not None else calendar_range_start(time_range, now)
    end_dt = to_dt.astimezone(timezone.utc) if to_dt is not None else now
    start_iso = _format_iso(start_dt)
    end_iso = _format_iso(end_dt)

    samples: list[tuple[datetime, dict[str, float | None]]] = []
    timestamps: list[datetime] = []

    with sqlite3.connect(repository.database_path, timeout=5) as connection:
        connection.row_factory = sqlite3.Row
        rows = connection.execute(
            """
            SELECT timestamp, cpu_usage, gpu_usage, gpu_temperature_c, ram_usage, vram_usage
            FROM trend_points
            WHERE timestamp >= ? AND timestamp <= ?
            ORDER BY timestamp ASC, id ASC
            """,
            (start_iso, end_iso),
        ).fetchall()

        for row in rows:
            ts = _parse_iso(str(row["timestamp"]))
            timestamps.append(ts)
            samples.append(
                (
                    ts,
                    {
                        "cpu_usage": float(row["cpu_usage"]) if row["cpu_usage"] is not None else None,
                        "gpu_usage": float(row["gpu_usage"]) if row["gpu_usage"] is not None else None,
                        "gpu_temperature_c": (
                            float(row["gpu_temperature_c"]) if row["gpu_temperature_c"] is not None else None
                        ),
                        "ram_usage": float(row["ram_usage"]) if row["ram_usage"] is not None else None,
                        "vram_usage": float(row["vram_usage"]) if row["vram_usage"] is not None else None,
                    },
                )
            )

        events: list[dict[str, object]] = _detect_gaps(timestamps, gap_threshold_seconds)
        for rule in RULES:
            events.extend(_detect_rule_events(samples, rule, gap_threshold_seconds))

        # 最新在前；先截断再做归因查询，避免长范围时对未返回的事件多查库。
        events.sort(key=lambda item: (str(item["to"]), str(item["from"])), reverse=True)
        capped = events[: max(1, min(limit, 200))]
        for item in capped:
            if item["kind"] != "gap":
                item["top"] = _attribute_top_provider(connection, str(item["from"]), str(item["to"]))

    return {
        "range": time_range,
        "generated_at": _format_iso(now),
        "gap_threshold_seconds": gap_threshold_seconds,
        "events": capped,
    }


def query_history_series_with_gaps(
    repository: HistoryRepository,
    *,
    from_dt: datetime,
    to_dt: datetime,
    max_points: int = 120,
    gap_threshold_seconds: int = DEFAULT_GAP_THRESHOLD_SECONDS,
) -> dict[str, object]:
    """按任意时间窗返回分桶硬件/吞吐序列及显式空档，供 MCP 与诊断查询使用。"""

    start_dt = from_dt.astimezone(timezone.utc)
    end_dt = to_dt.astimezone(timezone.utc)
    if end_dt <= start_dt:
        return {"from": _format_iso(start_dt), "to": _format_iso(end_dt), "bucket_seconds": 60, "points": [], "gaps": []}

    span_seconds = max(1, int((end_dt - start_dt).total_seconds()))
    points_cap = max(1, min(max_points, 200))
    bucket_seconds = max(10, int(span_seconds // points_cap) or 10)
    start_iso = _format_iso(start_dt)
    end_iso = _format_iso(end_dt)

    with sqlite3.connect(repository.database_path, timeout=5) as connection:
        connection.row_factory = sqlite3.Row
        raw_ts_rows = connection.execute(
            """
            SELECT timestamp FROM trend_points
            WHERE timestamp >= ? AND timestamp <= ?
            ORDER BY timestamp ASC, id ASC
            """,
            (start_iso, end_iso),
        ).fetchall()
        raw_timestamps = [_parse_iso(str(r["timestamp"])) for r in raw_ts_rows]
        gaps = _detect_gaps(raw_timestamps, gap_threshold_seconds)

        rows = connection.execute(
            """
            SELECT
                MAX(timestamp) AS timestamp,
                AVG(cpu_usage) AS cpu_avg,
                MAX(cpu_usage) AS cpu_max,
                AVG(gpu_usage) AS gpu_avg,
                MAX(gpu_usage) AS gpu_max,
                AVG(gpu_temperature_c) AS gpu_temp_avg,
                MAX(gpu_temperature_c) AS gpu_temp_max,
                AVG(ram_usage) AS ram_avg,
                MAX(ram_usage) AS ram_max,
                AVG(vram_usage) AS vram_avg,
                MAX(vram_usage) AS vram_max,
                AVG(ollama_tokens_per_second) AS ollama_tps_avg,
                MAX(ollama_tokens_per_second) AS ollama_tps_max,
                AVG(llama_tokens_per_second) AS llama_tps_avg,
                MAX(llama_tokens_per_second) AS llama_tps_max,
                COUNT(*) AS samples
            FROM trend_points
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY CAST(strftime('%s', timestamp) / ? AS INTEGER)
            ORDER BY timestamp ASC
            """,
            (start_iso, end_iso, bucket_seconds),
        ).fetchall()

    points = [
        {
            "timestamp": str(row["timestamp"]),
            "samples": int(row["samples"]),
            "cpu_avg": round(float(row["cpu_avg"]), 1),
            "cpu_max": round(float(row["cpu_max"]), 1),
            "gpu_avg": round(float(row["gpu_avg"]), 1),
            "gpu_max": round(float(row["gpu_max"]), 1),
            "gpu_temp_avg": round(float(row["gpu_temp_avg"]), 1) if row["gpu_temp_avg"] is not None else None,
            "gpu_temp_max": round(float(row["gpu_temp_max"]), 1) if row["gpu_temp_max"] is not None else None,
            "ram_avg": round(float(row["ram_avg"]), 1),
            "ram_max": round(float(row["ram_max"]), 1),
            "vram_avg": round(float(row["vram_avg"]), 1),
            "vram_max": round(float(row["vram_max"]), 1),
            "ollama_tps_avg": round(float(row["ollama_tps_avg"]), 1),
            "ollama_tps_max": round(float(row["ollama_tps_max"]), 1),
            "llama_tps_avg": round(float(row["llama_tps_avg"]), 1),
            "llama_tps_max": round(float(row["llama_tps_max"]), 1),
        }
        for row in rows
    ]
    return {
        "from": start_iso,
        "to": end_iso,
        "bucket_seconds": bucket_seconds,
        "points": points,
        "gaps": gaps,
    }


def query_recorded_history_bounds(repository: HistoryRepository) -> dict[str, object]:
    """返回数据库中已保存历史记录的时间起止点及样本总数，供 MCP get_overview 使用。"""

    try:
        with sqlite3.connect(repository.database_path, timeout=5) as connection:
            row = connection.execute(
                "SELECT MIN(timestamp), MAX(timestamp), COUNT(*) FROM trend_points"
            ).fetchone()
            if not row or not row[2]:
                return {"earliest": None, "latest": None, "samples": 0}
            return {
                "earliest": str(row[0]),
                "latest": str(row[1]),
                "samples": int(row[2]),
            }
    except sqlite3.Error:
        return {"earliest": None, "latest": None, "samples": 0}
