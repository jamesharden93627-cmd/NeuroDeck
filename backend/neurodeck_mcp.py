#!/usr/bin/env python3
"""NeuroDeck 只读 MCP stdio 启动入口。

支持从任意工作目录启动，供本机 AI 客户端（Claude Desktop / Codex / Cursor / Antigravity 等）
以 stdio 方式连接正在运行的 NeuroDeck。
"""

from __future__ import annotations

import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from app.services.mcp_stdio import main  # noqa: E402

if __name__ == "__main__":
    main()
