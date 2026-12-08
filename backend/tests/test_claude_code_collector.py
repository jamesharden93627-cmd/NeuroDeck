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

    asyncio.run(run())
