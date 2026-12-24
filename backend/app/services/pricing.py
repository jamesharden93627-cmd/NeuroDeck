"""基于公开 API 单价的费用与省钱估算引擎（支持本地 data/pricing.json 覆盖）。"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from app.core.time_ranges import calendar_range_start
from app.db.history import HistoryRange, HistoryRepository


class ModelRate(BaseModel):
    """每 1M Tokens 的公开参考单价（USD）。"""

    input_per_m: float = Field(ge=0.0)
    cached_per_m: float = Field(ge=0.0)
    output_per_m: float = Field(ge=0.0)
    label: str = ""


class PricingConfig(BaseModel):
    """用户可自定义的本地参考定价与汇率配置。"""

    usd_to_cny: float = Field(default=7.25, gt=0.0, le=100.0)
    local_reference: ModelRate = Field(
        default_factory=lambda: ModelRate(
            input_per_m=3.0,
            cached_per_m=0.3,
            output_per_m=15.0,
            label="Cloud Sonnet Reference",
        )
    )
    overrides: dict[str, ModelRate] = Field(default_factory=dict)


# 内置主流模型家族公开参考单价（USD / 1M Tokens，按匹配优先级从具体到通用）
DEFAULT_MODEL_RATES: list[tuple[str, ModelRate]] = [
    ("claude-opus", ModelRate(input_per_m=15.0, cached_per_m=1.5, output_per_m=75.0, label="Claude Opus")),
    ("claude opus", ModelRate(input_per_m=15.0, cached_per_m=1.5, output_per_m=75.0, label="Claude Opus")),
    ("claude-sonnet", ModelRate(input_per_m=3.0, cached_per_m=0.3, output_per_m=15.0, label="Claude Sonnet")),
    ("claude sonnet", ModelRate(input_per_m=3.0, cached_per_m=0.3, output_per_m=15.0, label="Claude Sonnet")),
    ("claude-haiku", ModelRate(input_per_m=0.8, cached_per_m=0.08, output_per_m=4.0, label="Claude Haiku")),
    ("claude haiku", ModelRate(input_per_m=0.8, cached_per_m=0.08, output_per_m=4.0, label="Claude Haiku")),
    ("gpt-5", ModelRate(input_per_m=1.25, cached_per_m=0.125, output_per_m=10.0, label="GPT-5 / Codex")),
    ("codex", ModelRate(input_per_m=1.25, cached_per_m=0.125, output_per_m=10.0, label="OpenAI Codex")),
    ("gpt-4.1", ModelRate(input_per_m=2.0, cached_per_m=0.5, output_per_m=8.0, label="GPT-4.1")),
    ("gpt-4o-mini", ModelRate(input_per_m=0.15, cached_per_m=0.075, output_per_m=0.6, label="GPT-4o Mini")),
    ("gpt-4o", ModelRate(input_per_m=2.5, cached_per_m=1.25, output_per_m=10.0, label="GPT-4o")),
    ("o4-mini", ModelRate(input_per_m=1.1, cached_per_m=0.275, output_per_m=4.4, label="o4-mini")),
    ("o3", ModelRate(input_per_m=2.0, cached_per_m=0.5, output_per_m=8.0, label="o3")),
    ("gemini 4", ModelRate(input_per_m=1.25, cached_per_m=0.3125, output_per_m=10.0, label="Gemini 4 Series")),
    ("gemini-4", ModelRate(input_per_m=1.25, cached_per_m=0.3125, output_per_m=10.0, label="Gemini 4 Series")),
    ("gemini 3.8 pro", ModelRate(input_per_m=1.25, cached_per_m=0.3125, output_per_m=10.0, label="Gemini 3.8 Pro")),
    ("gemini 3.8", ModelRate(input_per_m=0.3, cached_per_m=0.075, output_per_m=2.5, label="Gemini 3.8 Flash")),
    ("gemini-2.5-pro", ModelRate(input_per_m=1.25, cached_per_m=0.3125, output_per_m=10.0, label="Gemini 2.5 Pro")),
    ("gemini-2.5-flash", ModelRate(input_per_m=0.3, cached_per_m=0.075, output_per_m=2.5, label="Gemini 2.5 Flash")),
    ("flash_lite", ModelRate(input_per_m=0.1, cached_per_m=0.025, output_per_m=0.4, label="Gemini Flash Lite")),
    ("flash", ModelRate(input_per_m=0.3, cached_per_m=0.075, output_per_m=2.5, label="Gemini Flash")),
    ("pro", ModelRate(input_per_m=1.25, cached_per_m=0.3125, output_per_m=10.0, label="Gemini Pro")),
]

_FALLBACK_CLOUD_RATE = ModelRate(input_per_m=1.25, cached_per_m=0.25, output_per_m=8.0, label="Standard Cloud Fallback")


def pricing_config_path(database_path: Path) -> Path:
    """将用户自定义单价保存在数据库同级目录的 pricing.json 中。"""

    return database_path.parent / "pricing.json"


def load_pricing_config(config_path: Path) -> PricingConfig:
    """读取本地 pricing.json；缺失或损坏时安全回退到默认单价表。"""

    if not config_path.exists():
        return PricingConfig()
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
        return PricingConfig.model_validate(raw)
    except Exception:
        return PricingConfig()


def save_pricing_config(config_path: Path, config: PricingConfig) -> PricingConfig:
    """持久化用户自定义单价与汇率到 pricing.json。"""

    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(
        json.dumps(config.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return config


def resolve_model_rate(
    model_name: str,
    config: PricingConfig,
    *,
    is_local: bool = False,
) -> tuple[ModelRate, str]:
    """根据模型名匹配参考单价，用户自定义覆盖优先于内置规则。"""

    cleaned = model_name.strip().lower()
    for key, rate in config.overrides.items():
        if key.strip().lower() == cleaned or (key.strip() and key.strip().lower() in cleaned):
            return rate, key
    if is_local:
        return config.local_reference, "local_reference"
    for prefix, rate in DEFAULT_MODEL_RATES:
        if prefix in cleaned:
            return rate, prefix
    return _FALLBACK_CLOUD_RATE, "fallback"


def _calc_usd(uncached_input: int, cached_read: int, output: int, rate: ModelRate) -> tuple[float, float, float]:
    """返回 (实际等价费用 USD, 无缓存原价 USD, 缓存节省额 USD)。"""

    actual = (
        uncached_input * rate.input_per_m
        + cached_read * rate.cached_per_m
        + output * rate.output_per_m
    ) / 1_000_000.0
    uncached = (
        (uncached_input + cached_read) * rate.input_per_m
        + output * rate.output_per_m
    ) / 1_000_000.0
    saved = max(0.0, uncached - actual)
    return actual, uncached, saved


def query_cost_analytics(
    repository: HistoryRepository,
    time_range: HistoryRange,
    config_path: Path,
) -> dict[str, object]:
    """聚合四端账本并计算 API 等价消耗、Prompt Caching 节省与本地 Ollama 替代节省。"""

    config = load_pricing_config(config_path)
    now = datetime.now().astimezone()
    start = calendar_range_start(time_range, now)
    start_text = repository._serialize_time(start)
    end_text = repository._serialize_time(now)

    with repository._connect() as connection:
        connection.row_factory = sqlite3.Row
        codex_rows = connection.execute(
            """
            SELECT model,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM codex_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY model
            """,
            (start_text, end_text),
        ).fetchall()

        ag_rows = connection.execute(
            """
            SELECT model,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM antigravity_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY model
            """,
            (start_text, end_text),
        ).fetchall()

        cc_rows = connection.execute(
            """
            SELECT model, runtime_kind,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM claude_code_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY model, runtime_kind
            """,
            (start_text, end_text),
        ).fetchall()

        ollama_rows = connection.execute(
            """
            SELECT model,
                   COALESCE(SUM(prompt_tokens), 0) AS input_tokens,
                   COALESCE(SUM(completion_tokens), 0) AS output_tokens,
                   COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens
            FROM ollama_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
              AND status = 'completed' AND metric_precision = 'exact'
            GROUP BY model
            """,
            (start_text, end_text),
        ).fetchall()

        llama_rows = connection.execute(
            """
            SELECT model,
                   COALESCE(SUM(prompt_tokens), 0) AS input_tokens,
                   COALESCE(SUM(completion_tokens), 0) AS output_tokens,
                   COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens
            FROM llama_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
              AND status = 'completed' AND metric_precision = 'exact'
            GROUP BY model
            """,
            (start_text, end_text),
        ).fetchall()

        opencode_rows = connection.execute(
            """
            SELECT model, runtime_kind,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM opencode_usage_events
            WHERE timestamp >= ? AND timestamp <= ?
            GROUP BY model, runtime_kind
            """,
            (start_text, end_text),
        ).fetchall()

    providers: dict[str, dict[str, Any]] = {
        key: {
            "provider": key,
            "api_equivalent_usd": 0.0,
            "cache_saved_usd": 0.0,
            "local_saved_usd": 0.0,
            "tokens": 0,
        }
        for key in ("antigravity", "codex", "claude_code", "opencode", "ollama", "llama")
    }
    model_rows: list[dict[str, Any]] = []

    def record_cloud(provider: str, model: str, uncached_in: int, cached_in: int, out_tok: int, total_tok: int) -> None:
        if total_tok <= 0:
            return
        rate, matched = resolve_model_rate(model, config, is_local=False)
        actual, _, saved = _calc_usd(uncached_in, cached_in, out_tok, rate)
        providers[provider]["api_equivalent_usd"] += actual
        providers[provider]["cache_saved_usd"] += saved
        providers[provider]["tokens"] += total_tok
        model_rows.append(
            {
                "provider": provider,
                "model": model or "Unknown",
                "runtime_kind": "cloud",
                "tokens": total_tok,
                "api_equivalent_usd": round(actual, 4),
                "cache_saved_usd": round(saved, 4),
                "local_saved_usd": 0.0,
                "matched_rule": matched,
                "rate": rate.model_dump(),
            }
        )

    def record_local(provider: str, model: str, in_tok: int, cached_in: int, out_tok: int, total_tok: int) -> None:
        if total_tok <= 0:
            return
        rate, matched = resolve_model_rate(model, config, is_local=True)
        equiv, _, _ = _calc_usd(in_tok, cached_in, out_tok, rate)
        providers[provider]["local_saved_usd"] += equiv
        providers[provider]["tokens"] += total_tok
        model_rows.append(
            {
                "provider": provider,
                "model": model or "Local Model",
                "runtime_kind": "local",
                "tokens": total_tok,
                "api_equivalent_usd": 0.0,
                "cache_saved_usd": 0.0,
                "local_saved_usd": round(equiv, 4),
                "matched_rule": matched,
                "rate": rate.model_dump(),
            }
        )

    # Codex: input_tokens 包含 cached_tokens
    for row in codex_rows:
        inp = int(row["input_tokens"])
        cached = min(inp, int(row["cached_tokens"]))
        uncached = max(0, inp - cached)
        record_cloud("codex", str(row["model"] or "Codex"), uncached, cached, int(row["output_tokens"]), int(row["total_tokens"]))

    # Antigravity: input_tokens 为新输入，cached_tokens 独立计数
    for row in ag_rows:
        record_cloud(
            "antigravity",
            str(row["model"] or "Antigravity"),
            int(row["input_tokens"]),
            int(row["cached_tokens"]),
            int(row["output_tokens"]),
            int(row["total_tokens"]),
        )

    # Claude Code: 按 runtime_kind 区分云端消耗 vs 本地模型替代节省
    for row in cc_rows:
        rt = str(row["runtime_kind"] or "cloud")
        if rt == "local":
            record_local(
                "claude_code",
                str(row["model"] or "Local"),
                int(row["input_tokens"]),
                int(row["cached_tokens"]),
                int(row["output_tokens"]),
                int(row["total_tokens"]),
            )
        else:
            record_cloud(
                "claude_code",
                str(row["model"] or "Claude"),
                int(row["input_tokens"]),
                int(row["cached_tokens"]),
                int(row["output_tokens"]),
                int(row["total_tokens"]),
            )

    # Ollama: 经由 :11435 代理统计的本地推理替代节省
    for row in ollama_rows:
        record_local(
            "ollama",
            str(row["model"] or "Ollama"),
            int(row["input_tokens"]),
            0,
            int(row["output_tokens"]),
            int(row["total_tokens"]),
        )

    # llama.cpp: 经由 :11437 代理统计的本地推理替代节省
    for row in llama_rows:
        record_local(
            "llama",
            str(row["model"] or "llama.cpp"),
            int(row["input_tokens"]),
            0,
            int(row["output_tokens"]),
            int(row["total_tokens"]),
        )

    # OpenCode: 按 runtime_kind 区分云端消耗 vs 本地模型替代节省
    for row in opencode_rows:
        rt = str(row["runtime_kind"] or "cloud")
        if rt == "local":
            record_local(
                "opencode",
                str(row["model"] or "Local"),
                int(row["input_tokens"]),
                int(row["cached_tokens"]),
                int(row["output_tokens"]),
                int(row["total_tokens"]),
            )
        else:
            record_cloud(
                "opencode",
                str(row["model"] or "OpenCode"),
                int(row["input_tokens"]),
                int(row["cached_tokens"]),
                int(row["output_tokens"]),
                int(row["total_tokens"]),
            )

    api_equivalent_usd = sum(p["api_equivalent_usd"] for p in providers.values())
    cache_saved_usd = sum(p["cache_saved_usd"] for p in providers.values())
    # 说明：避免本地代理与 IDE 账本双重计算回本金额（Ollama×Claude Code 与 llama.cpp×OpenCode 分别取 max）
    ollama_local = providers["ollama"]["local_saved_usd"]
    llama_local = providers["llama"]["local_saved_usd"]
    cc_local = providers["claude_code"]["local_saved_usd"]
    oc_local = providers["opencode"]["local_saved_usd"]
    ollama_or_cc = max(ollama_local, cc_local) if (ollama_local > 0 and cc_local > 0) else (ollama_local + cc_local)
    llama_or_oc = max(llama_local, oc_local) if (llama_local > 0 and oc_local > 0) else (llama_local + oc_local)
    local_saved_usd = ollama_or_cc + llama_or_oc

    for p in providers.values():
        p["api_equivalent_usd"] = round(p["api_equivalent_usd"], 4)
        p["cache_saved_usd"] = round(p["cache_saved_usd"], 4)
        p["local_saved_usd"] = round(p["local_saved_usd"], 4)

    model_rows.sort(
        key=lambda m: (m["api_equivalent_usd"] + m["local_saved_usd"] + m["cache_saved_usd"]),
        reverse=True,
    )

    return {
        "range": time_range,
        "updated_at": now.isoformat(),
        "is_estimate": True,
        "usd_to_cny": config.usd_to_cny,
        "summary": {
            "api_equivalent_usd": round(api_equivalent_usd, 4),
            "cache_saved_usd": round(cache_saved_usd, 4),
            "local_saved_usd": round(local_saved_usd, 4),
            "total_saved_usd": round(cache_saved_usd + local_saved_usd, 4),
            "uncached_equivalent_usd": round(api_equivalent_usd + cache_saved_usd, 4),
        },
        "providers": list(providers.values()),
        "models": model_rows[:16],
        "local_reference": config.local_reference.model_dump(),
    }
