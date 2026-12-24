"""Claude Code 匿名事件账本分析（同时支持云端模型与本地 Ollama 模型拆分）。"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core.time_ranges import calendar_range_start
from app.db.analytics_insights import (
    compute_activity_heatmap,
    compute_baseline_comparison,
    compute_timeline,
    query_heatmap_rows,
)
from app.db.history import HistoryRange, HistoryRepository


_TOKEN_FIELDS = (
    "total_tokens",
    "input_tokens",
    "output_tokens",
    "cached_tokens",
    "reasoning_tokens",
)


def _empty_usage() -> dict[str, Any]:
    return {
        **{field: 0 for field in _TOKEN_FIELDS},
        "completions": 0,
        "sessions": set(),
    }


def _add_usage(target: dict[str, Any], row: dict[str, Any] | sqlite3.Row) -> None:
    for field in _TOKEN_FIELDS:
        target[field] += int(row[field])
    target["completions"] += 1
    target["sessions"].add(row["session_id"])


def _public_usage(target: dict[str, Any]) -> dict[str, Any]:
    return {
        **{field: int(target[field]) for field in _TOKEN_FIELDS},
        "completions": int(target["completions"]),
        "sessions": len(target["sessions"]),
    }


def query_claude_code_analytics(
    repository: HistoryRepository,
    time_range: HistoryRange,
    *,
    table_name: str = "claude_code_usage_events",
    provider: str = "claude_code",
) -> dict[str, object]:
    """返回 Claude Code / OpenCode 账本的模型（含云端/本地标签）、工作区、会话和每日分析。"""

    now = datetime.now(timezone.utc)
    start = calendar_range_start(time_range, now)

    with repository._connect() as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("BEGIN")
        watermark = int(connection.execute(
            f"SELECT COALESCE(MAX(id), 0) FROM {table_name}"
        ).fetchone()[0])

        start_text = repository._serialize_time(start)
        end_text = repository._serialize_time(now)

        rows = [dict(row) for row in connection.execute(
            f"""
            SELECT id, timestamp, session_id, model, runtime_kind, workspace_label,
                   input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens
            FROM {table_name}
            WHERE timestamp >= ? AND timestamp <= ? AND id <= ?
            ORDER BY timestamp ASC, id ASC
            """,
            (start_text, end_text, watermark),
        ).fetchall()]
        baselines = compute_baseline_comparison(
            connection, repository, table_name, now, watermark
        )
        heatmap_rows = query_heatmap_rows(
            connection, repository, table_name, now, watermark
        )

    totals = _empty_usage()
    runtime_split: dict[str, dict[str, Any]] = {
        "cloud": _empty_usage(),
        "local": _empty_usage(),
    }
    models: dict[str, dict[str, Any]] = {}
    workspaces: dict[str, dict[str, Any]] = {}
    sessions: dict[str, dict[str, Any]] = {}
    daily: dict[str, dict[str, Any]] = {}

    for row in rows:
        _add_usage(totals, row)

        rt = str(row["runtime_kind"] or "cloud")
        if rt not in runtime_split:
            rt = "cloud"
        _add_usage(runtime_split[rt], row)

        model_name = str(row["model"] or "Unknown")
        model_usage = models.setdefault(
            model_name,
            {**_empty_usage(), "model": model_name, "runtime_kind": rt},
        )
        _add_usage(model_usage, row)

        ws_label = str(row["workspace_label"] or "Unassigned")
        ws_usage = workspaces.setdefault(
            ws_label,
            {**_empty_usage(), "workspace": ws_label, "workspace_id": ws_label, "last_active": row["timestamp"]},
        )
        _add_usage(ws_usage, row)
        ws_usage["last_active"] = row["timestamp"]

        sess_id = str(row["session_id"])
        sess_usage = sessions.setdefault(
            sess_id,
            {
                **_empty_usage(),
                "session_id": sess_id,
                "session": f"CC-{sess_id[:8].upper()}",
                "model": model_name,
                "runtime_kind": rt,
                "workspace": ws_label,
                "last_active": row["timestamp"],
            },
        )
        _add_usage(sess_usage, row)
        sess_usage["model"] = model_name
        sess_usage["runtime_kind"] = rt
        sess_usage["last_active"] = row["timestamp"]

        local_day = datetime.fromisoformat(str(row["timestamp"])).astimezone().date().isoformat()
        day_usage = daily.setdefault(local_day, {**_empty_usage(), "day": local_day})
        _add_usage(day_usage, row)

    total_tokens = int(totals["total_tokens"])

    def share(val: int) -> float:
        return round((val / total_tokens) * 100, 1) if total_tokens > 0 else 0.0

    model_rows = [
        {
            "model": m["model"],
            "runtime_kind": m["runtime_kind"],
            **_public_usage(m),
            "share_percent": share(m["total_tokens"]),
        }
        for m in sorted(models.values(), key=lambda x: x["total_tokens"], reverse=True)
    ]

    workspace_rows = [
        {
            "workspace": w["workspace"],
            "workspace_id": w["workspace_id"],
            "last_active": w["last_active"],
            **_public_usage(w),
            "share_percent": share(w["total_tokens"]),
        }
        for w in sorted(workspaces.values(), key=lambda x: x["total_tokens"], reverse=True)
    ]

    session_rows = [
        {
            "session": s["session"],
            "session_id": s["session_id"],
            "model": s["model"],
            "runtime_kind": s["runtime_kind"],
            "workspace": s["workspace"],
            "last_active": s["last_active"],
            **_public_usage(s),
            "share_percent": share(s["total_tokens"]),
        }
        for s in sorted(sessions.values(), key=lambda x: x["total_tokens"], reverse=True)[:30]
    ]

    day_count = {"24H": 1, "7D": 7, "30D": 30}[time_range]
    today = now.astimezone().date()
    daily_rows = []
    for offset in range(day_count - 1, -1, -1):
        day_str = (today - timedelta(days=offset)).isoformat()
        entry = daily.get(day_str)
        daily_rows.append(
            {
                "day": day_str,
                **(_public_usage(entry) if entry else {**_public_usage(_empty_usage())}),
            }
        )

    summary = _public_usage(totals)
    summary.update({
        "models": len([key for key in models if key]),
        "workspaces": len([key for key in workspaces if key]),
        "cache_ratio": (
            (summary["cached_tokens"] / (summary["input_tokens"] + summary["cached_tokens"]) * 100)
            if (summary["input_tokens"] + summary["cached_tokens"]) > 0
            else 0
        ),
    })

    return {
        "provider": provider,
        "range": time_range,
        "start": start.isoformat(),
        "local_start": start.astimezone().isoformat(),
        "local_end": now.astimezone().isoformat(),
        "baseline_comparison": baselines,
        "timeline": compute_timeline(rows, start, now, time_range),
        "activity_heatmap": compute_activity_heatmap(heatmap_rows),
        "updated_at": now.isoformat(),
        "snapshot_id": watermark,
        "summary": summary,
        "totals": _public_usage(totals),
        "runtime_split": {
            "cloud": {**_public_usage(runtime_split["cloud"]), "share_percent": share(runtime_split["cloud"]["total_tokens"])},
            "local": {**_public_usage(runtime_split["local"]), "share_percent": share(runtime_split["local"]["total_tokens"])},
        },
        "models": model_rows,
        "workspaces": workspace_rows,
        "sessions": session_rows,
        "daily": daily_rows,
    }


def query_opencode_analytics(
    repository: HistoryRepository,
    time_range: HistoryRange,
) -> dict[str, object]:
    """返回 OpenCode 账本的模型（云端/本地）、工作区、会话和每日分析。"""

    return query_claude_code_analytics(
        repository,
        time_range,
        table_name="opencode_usage_events",
        provider="opencode",
    )
