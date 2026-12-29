"""只读 MCP Server、访问开关、stdio JSON-RPC 协议与自适应采样测试。"""

from __future__ import annotations

import io
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.db.history import HistoryRepository
from app.schemas.dashboard import (
    HardwareSnapshot,
    OverviewSnapshot,
    ProviderSnapshot,
    SignalEvent,
    TrendPoint,
)
from app.services.mcp_access import McpAccessController, sanitize_for_mcp
from app.services.mcp_stdio import McpStdioSession, serve_stdio


def test_mcp_controller_defaults_off_and_persists(tmp_path: Path) -> None:
    db_path = tmp_path / "neurodeck.db"
    ctrl = McpAccessController(db_path)
    assert ctrl.enabled is False

    status = ctrl.status_payload(port=5188)
    assert status["enabled"] is False
    assert status["server_name"] == "neurodeck"
    assert status["calls_since_start"] == 0
    assert len(status["tools"]) == 7
    parsed = json.loads(str(status["config_json"]))
    assert "neurodeck" in parsed["mcpServers"]
    assert "neurodeck_mcp.py" in str(parsed["mcpServers"]["neurodeck"]["args"][0])
    assert "neurodeck" in str(status["agent_prompt"])

    ctrl.set_enabled(True)
    reloaded = McpAccessController(db_path)
    assert reloaded.enabled is True

    reloaded.record_access(tool="get_overview", client="Claude Desktop")
    after = reloaded.status_payload(port=5188)
    assert after["calls_since_start"] == 1
    assert after["last_client"] == "Claude Desktop"
    assert after["last_tool"] == "get_overview"
    assert after["last_access_at"] is not None


def test_sanitize_for_mcp_redacts_home_directory() -> None:
    home = str(Path.home())
    payload = {"path": f"{home}/projects/secret", "nested": [f"file://{home}/demo"]}
    cleaned = sanitize_for_mcp(payload)
    assert home not in json.dumps(cleaned)


def test_mcp_stdio_session_protocol() -> None:
    calls: list[tuple[str, dict[str, object], str]] = []

    def fake_caller(tool: str, args: dict[str, object], client: str) -> tuple[bool, object]:
        calls.append((tool, args, client))
        if tool == "get_overview":
            return True, {"local_time": "2026-12-29T10:00:00+08:00", "ok": True}
        return False, "AI access is turned off in NeuroDeck."

    stdin = io.StringIO(
        "\n".join(
            [
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "protocolVersion": "2024-11-05",
                            "clientInfo": {"name": "Codex", "version": "1.0"},
                        },
                    }
                ),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
                json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 4,
                        "method": "tools/call",
                        "params": {"name": "get_overview", "arguments": {}},
                    }
                ),
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 5,
                        "method": "tools/call",
                        "params": {"name": "find_history_events", "arguments": {"range": "7D"}},
                    }
                ),
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    serve_stdio(fake_caller, stdin=stdin, stdout=stdout)

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    # notifications/initialized 不返回响应，共 5 条响应
    assert [msg["id"] for msg in lines] == [1, 2, 3, 4, 5]
    assert lines[0]["result"]["serverInfo"]["name"] == "neurodeck"
    assert lines[1]["result"] == {}
    tool_names = [t["name"] for t in lines[2]["result"]["tools"]]
    assert "get_overview" in tool_names
    assert "find_history_events" in tool_names
    assert lines[3]["result"]["isError"] is False
    assert "2026-12-29T10:00:00+08:00" in lines[3]["result"]["content"][0]["text"]
    assert lines[4]["result"]["isError"] is True
    assert "turned off" in lines[4]["result"]["content"][0]["text"]
    assert calls[0] == ("get_overview", {}, "Codex 1.0")

    # 未知方法返回标准 JSON-RPC -32601
    session = McpStdioSession(fake_caller)
    unknown = session.handle_message({"jsonrpc": "2.0", "id": 9, "method": "resources/list"})
    assert unknown is not None
    assert unknown["error"]["code"] == -32601


def test_mcp_endpoints_and_websocket_visibility_adaptive_sampling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = HistoryRepository(tmp_path / "mcp_api.db", retention_days=30)
    repo.initialize()
    base = datetime.now(timezone.utc) - timedelta(minutes=15)
    for idx in range(4):
        repo.save_sample(
            TrendPoint(
                timestamp=base + timedelta(seconds=idx * 30),
                cpu_usage=91.0,
                gpu_usage=40.0,
                ram_usage=50.0,
                vram_usage=35.0,
            ),
            [SignalEvent(source="SYSTEM", event="TEST", detail="ready")] if idx == 0 else [],
        )

    fake_snapshot = OverviewSnapshot(
        ollama=ProviderSnapshot(provider="ollama", online=True, model="qwen3:32b", status="running"),
        codex=ProviderSnapshot(provider="codex", online=True, model="gpt-5", status="idle"),
        hardware=HardwareSnapshot(
            cpu_usage=22.0,
            ram_used_gb=16.0,
            ram_total_gb=64.0,
            gpu_available=True,
            gpu_name="RTX 4090",
            gpu_usage=12.0,
            gpu_telemetry_source="nvml",
        ),
        recent_signals=[SignalEvent(source="SYSTEM", event="TEST", detail="ready")],
    )

    ctrl = McpAccessController(tmp_path / "mcp_api.db")
    monkeypatch.setattr(main_module, "history_repository", repo)
    monkeypatch.setattr(main_module, "mcp_controller", ctrl)
    monkeypatch.setattr(main_module.dashboard_service, "_latest", fake_snapshot)
    monkeypatch.setattr(main_module.dashboard_service, "_history_repository", repo)

    # 跳过 lifespan 后台服务，直接测 HTTP 路由与 WebSocket 可见性状态机
    client = TestClient(main_module.app)

    # 默认关闭：GET 返回 enabled=False，调用 /api/mcp/call 返回 403
    res = client.get("/api/settings/mcp")
    assert res.status_code == 200
    assert res.json()["enabled"] is False

    denied = client.post("/api/mcp/call", json={"tool": "get_overview", "arguments": {}})
    assert denied.status_code == 403
    assert "turned off" in denied.json()["detail"]

    # 开启后可调用各只读工具，并记录审计信息
    enabled = client.put("/api/settings/mcp", json={"enabled": True})
    assert enabled.status_code == 200
    assert enabled.json()["enabled"] is True

    ov = client.post(
        "/api/mcp/call",
        json={"tool": "get_overview", "arguments": {}, "client": "TestClient"},
    )
    assert ov.status_code == 200
    body = ov.json()["result"]
    assert "local_time" in body
    assert body["recorded_history"]["samples"] == 4
    assert body["hardware"]["gpu_name"] == "RTX 4090"

    ev = client.post(
        "/api/mcp/call",
        json={"tool": "find_history_events", "arguments": {"range": "24H", "limit": 10}},
    )
    assert ev.status_code == 200
    assert any(item["kind"] == "cpu" for item in ev.json()["result"]["events"])

    # HTTP /api/history/events 路由一致
    http_events = client.get("/api/history/events?range=24H&limit=10")
    assert http_events.status_code == 200
    assert any(item["kind"] == "cpu" for item in http_events.json()["events"])

    # 审计字段已更新
    after = client.get("/api/settings/mcp").json()
    assert after["calls_since_start"] == 2
    assert after["last_tool"] == "find_history_events"

    # 自适应采样状态：无连接时为 idle，连接可见客户端时为 active，发 hidden=true 切回 idle
    main_module.connected_clients.clear()
    main_module.client_visibility.clear()
    assert main_module.current_sampling_mode()[0] == "idle"

    with client.websocket_connect(
        "/ws/realtime",
        headers={"origin": f"http://127.0.0.1:{main_module.settings.port}"},
    ) as ws:
        _ = ws.receive_text()
        assert main_module.current_sampling_mode()[0] == "active"

        ws.send_text(json.dumps({"type": "visibility", "hidden": True}))
        # 发送一条普通消息以确保前一条 visibility 已由服务端读取处理
        ws.send_text(json.dumps({"type": "ping"}))
        # 验证 health 接口暴露自适应状态
        health = client.get("/api/health").json()
        assert health["connected_clients"] == 1
        assert health["visible_clients"] == 0
        assert health["sampling_mode"] == "idle"

        ws.send_text(json.dumps({"type": "visibility", "hidden": False}))
        ws.send_text(json.dumps({"type": "ping"}))
        health2 = client.get("/api/health").json()
        assert health2["visible_clients"] == 1
        assert health2["sampling_mode"] == "active"
