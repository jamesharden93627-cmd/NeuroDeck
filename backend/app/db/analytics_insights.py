"""多 Provider 账本共用深度洞察计算（基线环比、构成趋势、30 日活跃热力图）。"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping, Sequence

from app.core.time_ranges import calendar_range_start
from app.db.history import HistoryRange, HistoryRepository

_ALLOWED_USAGE_TABLES = frozenset({
    "codex_usage_events",
    "antigravity_usage_events",
    "claude_code_usage_events",
    "opencode_usage_events",
})

_TIMELINE_TOKEN_FIELDS = (
    "total_tokens",
    "input_tokens",
    "output_tokens",
    "cached_tokens",
    "reasoning_tokens",
)


def _validate_usage_table(table_name: str) -> str:
    if table_name not in _ALLOWED_USAGE_TABLES:
        raise ValueError(f"Unsupported usage table: {table_name}")
    return table_name


def _empty_bucket() -> dict[str, Any]:
    return {
        **{field: 0 for field in _TIMELINE_TOKEN_FIELDS},
        "completions": 0,
        "sessions": set(),
    }


def _public_bucket(bucket: dict[str, Any]) -> dict[str, int]:
    return {
        **{field: int(bucket[field]) for field in _TIMELINE_TOKEN_FIELDS},
        "completions": int(bucket["completions"]),
        "sessions": len(bucket["sessions"]),
    }


def compute_baseline_comparison(
    connection: sqlite3.Connection,
    repository: HistoryRepository,
    table_name: str,
    now: datetime,
    watermark: int,
) -> dict[str, int]:
    """一次扫描计算今日、昨日和近 7/30 个自然日均值，避免轮询时重复查询。"""

    table = _validate_usage_table(table_name)
    today_start = calendar_range_start("24H", now)
    seven_start = calendar_range_start("7D", now)
    thirty_start = calendar_range_start("30D", now)
    local_yesterday = now.astimezone().date() - timedelta(days=1)
    yesterday_start = datetime.combine(local_yesterday, datetime.min.time()).astimezone(timezone.utc)
    row = connection.execute(
        f"""
        SELECT
            COALESCE(SUM(CASE WHEN timestamp >= ? THEN total_tokens ELSE 0 END), 0) AS today_tokens,
            COALESCE(SUM(CASE WHEN timestamp >= ? AND timestamp < ? THEN total_tokens ELSE 0 END), 0) AS yesterday_tokens,
            COALESCE(SUM(CASE WHEN timestamp >= ? THEN total_tokens ELSE 0 END), 0) AS seven_day_tokens,
            COALESCE(SUM(total_tokens), 0) AS thirty_day_tokens
        FROM {table}
        WHERE timestamp >= ? AND timestamp <= ? AND id <= ?
        """,
        (
            repository._serialize_time(today_start),
            repository._serialize_time(yesterday_start),
            repository._serialize_time(today_start),
            repository._serialize_time(seven_start),
            repository._serialize_time(thirty_start),
            repository._serialize_time(now),
            watermark,
        ),
    ).fetchone()
    values = dict(row)
    return {
        "today_tokens": int(values["today_tokens"]),
        "yesterday_tokens": int(values["yesterday_tokens"]),
        "average_7d_tokens": round(int(values["seven_day_tokens"]) / 7),
        "average_30d_tokens": round(int(values["thirty_day_tokens"]) / 30),
    }


def compute_timeline(
    rows: Sequence[Mapping[str, Any] | sqlite3.Row],
    start: datetime,
    now: datetime,
    time_range: HistoryRange,
) -> list[dict[str, Any]]:
    """按今日小时或长范围自然日生成构成趋势，并显式补齐没有事件的时间桶。"""

    buckets: dict[str, dict[str, Any]] = {}
    for row in rows:
        local_time = datetime.fromisoformat(str(row["timestamp"])).astimezone()
        key = (
            local_time.replace(minute=0, second=0, microsecond=0).isoformat()
            if time_range == "24H"
            else local_time.date().isoformat()
        )
        usage = buckets.setdefault(key, _empty_bucket())
        keys = row.keys()
        usage["total_tokens"] += int(row["total_tokens"])
        usage["input_tokens"] += int(row["input_tokens"])
        usage["output_tokens"] += int(row["output_tokens"])
        usage["cached_tokens"] += int(row["cached_tokens"])
        if "reasoning_tokens" in keys:
            usage["reasoning_tokens"] += int(row["reasoning_tokens"])
        usage["completions"] += 1
        usage["sessions"].add(row["session_id"])

    result: list[dict[str, Any]] = []
    if time_range == "24H":
        cursor = start.astimezone().replace(minute=0, second=0, microsecond=0)
        end = now.astimezone().replace(minute=0, second=0, microsecond=0)
        while cursor <= end:
            key = cursor.isoformat()
            result.append({"timestamp": key, **_public_bucket(buckets.get(key, _empty_bucket()))})
            cursor += timedelta(hours=1)
        return result

    day = start.astimezone().date()
    end_day = now.astimezone().date()
    while day <= end_day:
        key = day.isoformat()
        timestamp = datetime.combine(day, datetime.min.time()).astimezone().isoformat()
        result.append({"timestamp": timestamp, **_public_bucket(buckets.get(key, _empty_bucket()))})
        day += timedelta(days=1)
    return result


def compute_activity_heatmap(
    rows: Sequence[Mapping[str, Any] | sqlite3.Row],
) -> list[dict[str, int]]:
    """把最近 30 个自然日压缩为星期×小时矩阵，空单元也返回以保持图形稳定。"""

    cells: dict[tuple[int, int], dict[str, int]] = {}
    for row in rows:
        local_time = datetime.fromisoformat(str(row["timestamp"])).astimezone()
        cell = cells.setdefault(
            (local_time.weekday(), local_time.hour),
            {"total_tokens": 0, "events": 0},
        )
        cell["total_tokens"] += int(row["total_tokens"])
        cell["events"] += 1
    return [
        {
            "weekday": weekday,
            "hour": hour,
            **cells.get((weekday, hour), {"total_tokens": 0, "events": 0}),
        }
        for weekday in range(7)
        for hour in range(24)
    ]


def query_heatmap_rows(
    connection: sqlite3.Connection,
    repository: HistoryRepository,
    table_name: str,
    now: datetime,
    watermark: int,
) -> list[dict[str, Any]]:
    """在同一事务水位下读取近 30 日事件时间戳与总量，供活动热力图聚合。"""

    table = _validate_usage_table(table_name)
    return [
        dict(row)
        for row in connection.execute(
            f"""
            SELECT timestamp, total_tokens
            FROM {table}
            WHERE timestamp >= ? AND timestamp <= ? AND id <= ?
            ORDER BY timestamp ASC, id ASC
            """,
            (
                repository._serialize_time(calendar_range_start("30D", now)),
                repository._serialize_time(now),
                watermark,
            ),
        )
    ]
