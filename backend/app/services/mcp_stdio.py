"""NeuroDeck 只读 MCP stdio 桥接器（JSON-RPC 2.0 over newline-delimited JSON）。

AI 客户端通过 stdio 启动 ``backend/neurodeck_mcp.py``，本模块将 ``tools/call`` 转发给
运行中的本机 NeuroDeck 回环接口 ``http://127.0.0.1:<port>/api/mcp/call``，
不直接持有数据库写锁，也不触发额外硬件采样。
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable
from typing import Any, TextIO

import httpx

from app.services.mcp_access import MCP_TOOL_SCHEMAS

SERVER_NAME = "neurodeck"
SERVER_VERSION = "0.2.0"
DEFAULT_PROTOCOL_VERSION = "2024-11-05"

ToolCaller = Callable[[str, dict[str, object], str], tuple[bool, object]]


def make_http_tool_caller(base_url: str, timeout: float = 10.0) -> ToolCaller:
    """构造访问本机 NeuroDeck 回环 HTTP 接口的调用函数（禁用系统代理）。"""

    clean_base = base_url.rstrip("/")

    def _call(tool_name: str, arguments: dict[str, object], client_name: str) -> tuple[bool, object]:
        try:
            with httpx.Client(base_url=clean_base, timeout=timeout, trust_env=False) as client:
                response = client.post(
                    "/api/mcp/call",
                    json={"tool": tool_name, "arguments": arguments, "client": client_name},
                )
        except httpx.ConnectError:
            return False, "NeuroDeck is not running."
        except httpx.TimeoutException:
            return False, "NeuroDeck timed out while answering the request."
        except httpx.HTTPError as exc:
            return False, f"Failed to reach NeuroDeck: {type(exc).__name__}."

        if response.status_code == 200:
            try:
                body = response.json()
                return True, body.get("result", body)
            except ValueError:
                return False, "NeuroDeck returned malformed JSON."

        try:
            err = response.json()
            detail = err.get("detail") if isinstance(err, dict) else None
        except ValueError:
            detail = None

        if response.status_code == 403:
            return (
                False,
                str(detail or "AI access is turned off in NeuroDeck. Enable it in NeuroDeck Settings -> AI Access (MCP)."),
            )
        if response.status_code == 503:
            return False, str(detail or "NeuroDeck has not taken its first sample yet. Please retry shortly.")
        return False, str(detail or f"NeuroDeck returned HTTP {response.status_code}.")

    return _call


class McpStdioSession:
    """有状态的单连接 MCP JSON-RPC 2.0 会话处理器。"""

    def __init__(self, caller: ToolCaller) -> None:
        self._caller = caller
        self._client_name = "mcp-client"

    def handle_message(self, message: dict[str, Any]) -> dict[str, Any] | None:
        """处理单条 JSON-RPC 请求或通知；通知返回 None。"""

        msg_id = message.get("id")
        method = message.get("method")
        params = message.get("params") if isinstance(message.get("params"), dict) else {}

        # JSON-RPC 通知没有 id，不应返回响应。
        if not isinstance(method, str):
            if msg_id is None:
                return None
            return self._error(msg_id, -32600, "Invalid Request: missing method")

        if method == "initialize":
            client_info = params.get("clientInfo")
            if isinstance(client_info, dict) and client_info.get("name"):
                name = str(client_info["name"]).strip()
                version = str(client_info.get("version") or "").strip()
                self._client_name = f"{name} {version}".strip() if version else name
            requested_version = params.get("protocolVersion")
            protocol_version = (
                str(requested_version)
                if isinstance(requested_version, str) and requested_version.strip()
                else DEFAULT_PROTOCOL_VERSION
            )
            return self._result(
                msg_id,
                {
                    "protocolVersion": protocol_version,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                    "instructions": (
                        "Read-only local telemetry from NeuroDeck. Call get_overview first to obtain "
                        "the computer's local time and available history range."
                    ),
                },
            )

        if method in {"notifications/initialized", "notifications/cancelled"}:
            return None

        if method == "ping":
            return self._result(msg_id, {})

        if method == "tools/list":
            return self._result(msg_id, {"tools": MCP_TOOL_SCHEMAS})

        if method == "tools/call":
            tool_name = params.get("name")
            raw_args = params.get("arguments")
            if not isinstance(tool_name, str) or not tool_name:
                return self._error(msg_id, -32602, "Invalid params: tool name is required")
            arguments = raw_args if isinstance(raw_args, dict) else {}
            ok, payload = self._caller(tool_name, arguments, self._client_name)
            text = (
                json.dumps(payload, ensure_ascii=False, indent=2)
                if ok
                else str(payload)
            )
            return self._result(
                msg_id,
                {
                    "content": [{"type": "text", "text": text}],
                    "isError": not ok,
                },
            )

        if msg_id is None:
            return None
        return self._error(msg_id, -32601, f"Method not found: {method}")

    @staticmethod
    def _result(msg_id: Any, result: dict[str, Any]) -> dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "result": result}

    @staticmethod
    def _error(msg_id: Any, code: int, message: str) -> dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def serve_stdio(
    caller: ToolCaller,
    *,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
) -> None:
    """按行读取 JSON-RPC 消息并向 stdout 写出响应，直到 EOF。"""

    in_stream = stdin or sys.stdin
    out_stream = stdout or sys.stdout
    session = McpStdioSession(caller)

    for line in in_stream:
        stripped = line.strip()
        if not stripped:
            continue
        try:
            message = json.loads(stripped)
        except json.JSONDecodeError:
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
            out_stream.write(json.dumps(resp, ensure_ascii=False) + "\n")
            out_stream.flush()
            continue

        if not isinstance(message, dict):
            continue
        response = session.handle_message(message)
        if response is not None:
            out_stream.write(json.dumps(response, ensure_ascii=False) + "\n")
            out_stream.flush()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="NeuroDeck read-only MCP stdio server")
    parser.add_argument("--host", default="127.0.0.1", help="Local NeuroDeck host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=5188, help="Local NeuroDeck port (default: 5188)")
    args = parser.parse_args(argv)
    base_url = f"http://{args.host}:{args.port}"
    serve_stdio(make_http_tool_caller(base_url))


if __name__ == "__main__":
    main()
