"""Claude Code 本地 JSONL（云端模型 + 本地 Ollama 模型）解析与去重回归测试。"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path

from app.collectors.claude_code import ClaudeCodeCollector, classify_claude_model_runtime
from app.db.claude_code_analytics import query_claude_code_analytics
from app.db.history import HistoryRepository


def test_classify_claude_model_runtime() -> None:
    assert classify_claude_model_runtime("claude-sonnet-4-6") == "cloud"
    assert classify_claude_model_runtime("claude-opus-4-6") == "cloud"
    assert classify_claude_model_runtime("gemma4:26b") == "local"
    assert classify_claude_model_runtime("qwen3.5:9b") == "local"
    assert classify_claude_model_runtime("ollama/llama3") == "local"


def test_claude_code_collector_deduplicates_message_id_and_splits_cloud_vs_local(tmp_path: Path) -> None:
    async def run() -> None:
        proj_dir = tmp_path / "projects" / "C--NeuroDeck"
        proj_dir.mkdir(parents=True)
        now = datetime.now(timezone.utc)
        jsonl = proj_dir / "sess-001.jsonl"
        rows = [
            # 同一 message.id 的连续两条多块记录，应去重只计一次
            {
                "type": "assistant",
                "sessionId": "sess-001",
                "cwd": "E:\\05Vibe\\NeuroDeck",
                "timestamp": now.isoformat(),
                "message": {
                    "id": "msg_local_1",
                    "model": "gemma4:26b",
                    "usage": {
                        "input_tokens": 1000,
                        "output_tokens": 200,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 0,
                    },
                },
            },
            {
                "type": "assistant",
                "sessionId": "sess-001",
                "cwd": "E:\\05Vibe\\NeuroDeck",
                "timestamp": now.isoformat(),
                "message": {
                    "id": "msg_local_1",
                    "model": "gemma4:26b",
                    "usage": {
                        "input_tokens": 1000,
                        "output_tokens": 200,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 0,
                    },
                },
            },
            # 云端 Claude 模型记录（含 cache_read + cache_creation）
            {
                "type": "assistant",
                "sessionId": "sess-001",
                "cwd": "E:\\05Vibe\\NeuroDeck",
                "timestamp": now.isoformat(),
                "message": {
                    "id": "msg_cloud_1",
                    "model": "claude-sonnet-4-6",
                    "usage": {
                        "input_tokens": 500,
                        "output_tokens": 300,
                        "cache_creation_input_tokens": 100,
                        "cache_read_input_tokens": 2000,
                        "output_tokens_details": {"thinking_tokens": 150},
                    },
                },
            },
        ]
        jsonl.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

        repo = HistoryRepository(tmp_path / "neurodeck.db")
        repo.initialize()

        collector = ClaudeCodeCollector(tmp_path, history_repository=repo)
        snapshot = await collector.collect()

        assert snapshot.provider == "claude_code"
        assert snapshot.online is True
        assert snapshot.model == "claude-sonnet-4-6"
        # local: 1200, cloud: 500+300+2100 = 2900, total = 4100
        assert snapshot.total_tokens == 4100
        assert snapshot.input_tokens == 1500
        assert snapshot.output_tokens == 500
        assert snapshot.cached_tokens == 2100
        assert snapshot.reasoning_tokens == 150
        assert snapshot.sessions_today == 1

        audit = collector.usage_audit(days=1)
        assert audit["raw_tokens"] == 5300
        assert audit["accepted_tokens"] == 4100
        assert audit["duplicate_tokens"] == 1200
        assert audit["duplicate_events"] == 1

        analytics = query_claude_code_analytics(repo, "24H")
        runtime_split = analytics["runtime_split"]
        assert isinstance(runtime_split, dict)
        assert runtime_split["cloud"]["total_tokens"] == 2900
        assert runtime_split["local"]["total_tokens"] == 1200
        assert analytics["summary"]["total_tokens"] == 4100
        assert analytics["summary"]["models"] == 2
        assert analytics["summary"]["workspaces"] == 1
        assert analytics["baseline_comparison"]["today_tokens"] == 4100
        assert sum(item["total_tokens"] for item in analytics["timeline"]) == 4100
        assert sum(item["total_tokens"] for item in analytics["activity_heatmap"]) == 4100
        assert len(analytics["activity_heatmap"]) == 7 * 24

    asyncio.run(run())



def test_claude_code_syncs_v1_messages_proxy_and_deduplicates_jsonl(tmp_path: Path) -> None:
    """经由 :11435 /v1/messages 的请求应同步到 Claude Code，并与同时间本地 JSONL 去重。"""

    from app.schemas.dashboard import OllamaUsageEvent

    async def run() -> None:
        repo = HistoryRepository(tmp_path / "neurodeck.db")
        repo.initialize()
        now = datetime.now(timezone.utc)

        # 写入两条 /v1/messages 代理记录：一条无本地 JSONL（如局域网/WSL 客户端），一条与本地 JSONL 重叠
        repo.save_ollama_usage(
            OllamaUsageEvent(
                timestamp=now,
                request_id="req-lan-1",
                endpoint="/v1/messages",
                model="claude-sonnet-4-5:latest",
                prompt_tokens=4000,
                completion_tokens=500,
                status="completed",
                metric_precision="exact",
            )
        )
        repo.save_ollama_usage(
            OllamaUsageEvent(
                timestamp=now,
                request_id="req-dup-2",
                endpoint="/v1/messages",
                model="gemma4:26b",
                prompt_tokens=1000,
                completion_tokens=200,
                status="completed",
                metric_precision="exact",
            )
        )

        # 写入本地 JSONL（与 req-dup-2 相同 input/output 且同时间戳，应去重）
        proj_dir = tmp_path / "projects" / "C--Demo"
        proj_dir.mkdir(parents=True)
        (proj_dir / "s1.jsonl").write_text(
            json.dumps(
                {
                    "type": "assistant",
                    "sessionId": "s1",
                    "cwd": "E:\\Demo",
                    "timestamp": now.isoformat(),
                    "message": {
                        "id": "msg_dup_2",
                        "model": "gemma4:26b",
                        "usage": {"input_tokens": 1000, "output_tokens": 200},
                    },
                }
            )
            + "\n",
            encoding="utf-8",
        )

        collector = ClaudeCodeCollector(tmp_path, history_repository=repo)
        snapshot = await collector.collect()

        # 合计应为 4500 (req-lan-1) + 1200 (msg_dup_2) = 5700，而不是 6900
        assert snapshot.online is True
        assert snapshot.total_tokens == 5700
        assert snapshot.input_tokens == 5000
        assert snapshot.output_tokens == 700

    asyncio.run(run())



def test_claude_proxy_overlap_tokens_and_incremental_sync(tmp_path: Path) -> None:
    """验证 /v1/messages 重叠扣重统计与增量水位避免重复全表同步。"""

    from app.schemas.dashboard import OllamaUsageEvent

    repo = HistoryRepository(tmp_path / "neurodeck.db")
    repo.initialize()
    now = datetime.now(timezone.utc)

    repo.save_ollama_usage(
        OllamaUsageEvent(
            timestamp=now,
            request_id="ov-1",
            endpoint="/v1/messages",
            model="claude-sonnet-4-5:latest",
            prompt_tokens=3000,
            completion_tokens=400,
            status="completed",
            metric_precision="exact",
        )
    )
    # 首次同步插入 1 条，二次无新增时命中水位直接返回缓存计数
    first_count = repo.sync_claude_proxy_messages()
    second_count = repo.sync_claude_proxy_messages()
    assert first_count == 1
    assert second_count == 1

    overlap = repo.get_claude_proxy_overlap_tokens()
    assert overlap["24H"] == 3400
    assert overlap["7D"] == 3400
    assert overlap["30D"] == 3400
