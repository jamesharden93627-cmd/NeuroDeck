"""纯只读进程检查服务、密钥脱敏、AI 进程识别与 API 路由测试。"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi.testclient import TestClient

import app.main as main_module
from app.services.process_inspector import (
    ProcessInspectorService,
    detect_ai_tag,
    redact_path,
    sanitize_cmdline,
)


def test_sanitize_cmdline_redacts_secrets_and_home_path() -> None:
    home = str(Path.home())
    cleaned = sanitize_cmdline(
        [
            "python",
            f"{home}/work/run.py",
            "--api-key",
            "sk-secret-12345",
            "--token=tok_abcdef",
            "password=hunter2",
        ]
    )
    assert "sk-secret-12345" not in cleaned
    assert "tok_abcdef" not in cleaned
    assert "hunter2" not in cleaned
    assert home not in cleaned
    assert "***" in cleaned
    assert redact_path(f"{home}/a/b").startswith(("~", "%USERPROFILE%"))


def test_detect_ai_tag_identifies_local_ai_and_dev_processes() -> None:
    assert detect_ai_tag("ollama.exe") == "Ollama"
    assert detect_ai_tag("llama-server.exe") == "llama.cpp"
    assert detect_ai_tag("node.exe", "node /usr/bin/codex --model gpt-5") == "Codex"
    assert detect_ai_tag("python.exe", "python -m uvicorn app.main:app --port 5188") == "NeuroDeck"
    assert detect_ai_tag("python3", "python3 script.py") == "Python"
    assert detect_ai_tag("notepad.exe") is None


def test_process_inspector_lists_groups_and_inspects_current_pid() -> None:
    service = ProcessInspectorService()
    my_pid = os.getpid()

    listed = service.list_processes(sort_by="memory", limit=200)
    assert listed["total_processes"] >= 1
    assert listed["total_threads"] >= 1
    assert isinstance(listed["items"], list)
    assert any(item["pid"] == my_pid for item in listed["items"])

    grouped = service.list_processes(sort_by="cpu", group_by_name=True, limit=200)
    assert grouped["grouped"] is True
    assert all(item["process_count"] >= 1 for item in grouped["items"])

    detail = service.inspect_process(my_pid)
    assert detail is not None
    assert detail["readonly"] is True
    assert detail["basic"]["pid"] == my_pid
    assert detail["basic"]["is_self"] is True
    assert detail["basic"]["num_threads"] >= 1
    assert isinstance(detail["open_files"]["items"], list)
    assert isinstance(detail["connections"]["items"], list)
    assert isinstance(detail["threads"]["items"], list)
    assert len(detail["threads"]["items"]) >= 1

    # 不存在的 PID 返回 None
    assert service.inspect_process(999_999_999) is None


def test_process_inspector_http_endpoints_are_readonly() -> None:
    client = TestClient(main_module.app)
    my_pid = os.getpid()

    res = client.get("/api/hardware/processes?sort_by=memory&limit=50")
    assert res.status_code == 200
    body = res.json()
    assert "items" in body
    assert body["total_processes"] >= 1

    inspect_res = client.get(f"/api/hardware/processes/{my_pid}/inspect")
    assert inspect_res.status_code == 200
    inspected = inspect_res.json()
    assert inspected["readonly"] is True
    assert inspected["basic"]["pid"] == my_pid

    missing = client.get("/api/hardware/processes/999999999/inspect")
    assert missing.status_code == 404

    invalid = client.get("/api/hardware/processes/0/inspect")
    assert invalid.status_code == 400
