"""公开 API 参考单价估算、缓存节省与本地 Ollama 回本计算测试。"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from app.db.history import HistoryRepository
from app.schemas.dashboard import (
    AntigravityUsageEvent,
    ClaudeCodeUsageEvent,
    CodexUsageEvent,
    OllamaUsageEvent,
)
from app.services.pricing import (
    ModelRate,
    PricingConfig,
    load_pricing_config,
    query_cost_analytics,
    save_pricing_config,
)


def test_pricing_config_roundtrip_and_cost_calculation(tmp_path: Path) -> None:
    db_path = tmp_path / "neurodeck.db"
    cfg_path = tmp_path / "pricing.json"
    repo = HistoryRepository(db_path)
    repo.initialize()

    now = datetime.now(timezone.utc)

    # Codex: input=2_000_000 (其中 cached=1_000_000), output=500_000, model=gpt-5 ($1.25 / $0.125 / $10.0)
    # actual = 1M*1.25 + 1M*0.125 + 0.5M*10 = 1.25 + 0.125 + 5.0 = 6.375
    # uncached = 2M*1.25 + 0.5M*10 = 7.5 -> cache_saved = 1.125
    repo.save_codex_usage(
        [
            CodexUsageEvent(
                timestamp=now,
                event_id="codex-1",
                session_id="sess-c1",
                model="gpt-5-codex",
                input_tokens=2_000_000,
                cached_tokens=1_000_000,
                output_tokens=500_000,
                total_tokens=2_500_000,
            )
        ]
    )

    # Antigravity: uncached_in=1_000_000, cached=4_000_000, out=100_000, model=Gemini 3.8 ($0.30 / $0.075 / $2.50)
    # actual = 0.30 + 0.30 + 0.25 = 0.85; uncached = 5*0.30 + 0.25 = 1.75 -> cache_saved = 0.90
    repo.save_antigravity_usage(
        [
            AntigravityUsageEvent(
                timestamp=now,
                event_id="ag-1",
                session_id="sess-a1",
                model="Gemini 3.8",
                input_tokens=1_000_000,
                cached_tokens=4_000_000,
                output_tokens=100_000,
                total_tokens=5_100_000,
            )
        ]
    )

    # Ollama: prompt=1_000_000, completion=200_000 -> local_reference ($3 / $15) => 3.0 + 3.0 = 6.0
    repo.save_ollama_usage(
        OllamaUsageEvent(
            timestamp=now,
            request_id="ol-1",
            endpoint="/api/chat",
            model="qwen3.5:9b",
            prompt_tokens=1_000_000,
            completion_tokens=200_000,
            status="completed",
            metric_precision="exact",
        )
    )

    # Claude Code cloud: claude-sonnet-4-6 ($3 / $0.3 / $15)
    repo.save_claude_code_usage(
        [
            ClaudeCodeUsageEvent(
                timestamp=now,
                event_id="cc-1",
                session_id="sess-cc1",
                model="claude-sonnet-4-6",
                runtime_kind="cloud",
                input_tokens=1_000_000,
                cached_tokens=0,
                output_tokens=0,
                total_tokens=1_000_000,
            )
        ]
    )

    res = query_cost_analytics(repo, "24H", cfg_path)
    summary = res["summary"]
    assert isinstance(summary, dict)
    # api_equivalent = 6.375 + 0.85 + 3.0 = 10.225
    assert abs(summary["api_equivalent_usd"] - 10.225) < 1e-4
    # cache_saved = 1.125 + 0.90 = 2.025
    assert abs(summary["cache_saved_usd"] - 2.025) < 1e-4
    # local_saved = 6.0
    assert abs(summary["local_saved_usd"] - 6.0) < 1e-4
    assert abs(summary["total_saved_usd"] - 8.025) < 1e-4

    # 验证自定义单价与汇率持久化覆盖
    custom = PricingConfig(
        usd_to_cny=7.3,
        local_reference=ModelRate(input_per_m=1.0, cached_per_m=0.1, output_per_m=5.0, label="Custom Local"),
    )
    save_pricing_config(cfg_path, custom)
    reloaded = load_pricing_config(cfg_path)
    assert reloaded.usd_to_cny == 7.3
    res2 = query_cost_analytics(repo, "24H", cfg_path)
    assert res2["usd_to_cny"] == 7.3
    # local_saved = 1M*1.0 + 0.2M*5.0 = 2.0
    assert abs(res2["summary"]["local_saved_usd"] - 2.0) < 1e-4
