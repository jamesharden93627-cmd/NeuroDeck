"""纯只读本机进程列表与单进程深度检查服务（参考 Argus 进程检查信息结构，不提供结束/修改进程能力）。

安全与性能边界：
- 仅执行只读查询，不请求管理员提权，不提供结束、暂停或改优先级接口；
- 对权限不足（AccessDenied）的进程或子项分节降级标记，不中断整次查询；
- 对命令行预览中的常见密钥参数与当前用户主目录做脱敏替换；
- 单进程打开文件、网络连接与线程明细均设置 200 条上限，避免大进程卡顿界面。
"""

from __future__ import annotations

import os
import re
import socket
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import psutil

ProcessSortKey = Literal["cpu", "memory", "disk_read", "disk_write", "threads", "name", "pid"]

_MAX_INSPECT_ITEMS = 200
_SECRET_ASSIGN_RE = re.compile(
    r"(?i)(--?(?:api[-_]?key|token|secret|password|passwd|auth|bearer)[=\s]+)([^\s\"']+)"
)
_SECRET_KV_RE = re.compile(
    r"(?i)\b((?:api[-_]?key|access[-_]?token|auth[-_]?token|secret|password|passwd)\s*=\s*)([^\s,;\"']+)"
)

_AI_NAME_RULES: tuple[tuple[str, str], ...] = (
    ("ollama", "Ollama"),
    ("llama-server", "llama.cpp"),
    ("llama-cli", "llama.cpp"),
    ("llama.cpp", "llama.cpp"),
    ("codex", "Codex"),
    ("claude", "Claude Code"),
    ("opencode", "OpenCode"),
    ("antigravity", "Antigravity"),
    ("lm-studio", "LM Studio"),
    ("lmstudio", "LM Studio"),
    ("vllm", "vLLM"),
    ("comfyui", "ComfyUI"),
)


def redact_path(path_text: str | None) -> str:
    """将当前用户主目录路径替换为环境变量或 ~，保护本机隐私。"""

    if not path_text:
        return ""
    home = str(Path.home())
    placeholder = "%USERPROFILE%" if sys.platform == "win32" else "~"
    out = path_text
    for variant in (home, home.replace("\\", "/")):
        if variant and variant in out:
            out = out.replace(variant, placeholder)
    return out


def sanitize_cmdline(argv: list[str] | None) -> str:
    """拼接并脱敏命令行预览（隐藏常见密钥/口令参数并截断过长文本）。"""

    if not argv:
        return ""
    joined = " ".join(str(part) for part in argv if part)
    cleaned = _SECRET_ASSIGN_RE.sub(r"\1***", joined)
    cleaned = _SECRET_KV_RE.sub(r"\1***", cleaned)
    cleaned = redact_path(cleaned)
    return cleaned[:400] + ("…" if len(cleaned) > 400 else "")


def detect_ai_tag(name: str, cmdline: str = "") -> str | None:
    """识别本地 AI 推理、编程助手与核心开发运行进程，便于在进程页一键筛选。"""

    low_name = name.lower()
    low_cmd = cmdline.lower()
    for needle, label in _AI_NAME_RULES:
        if needle in low_name or (needle in low_cmd and low_name.startswith(("python", "node", "bun", "deno", "cmd", "pwsh", "powershell", "bash"))):
            return label
    if "neurodeck" in low_cmd or "app.main:app" in low_cmd:
        return "NeuroDeck"
    if low_name.startswith(("python", "py.exe")):
        return "Python"
    if low_name in {"node", "node.exe", "bun", "bun.exe", "deno", "deno.exe"}:
        return "Node"
    return None


def _format_addr(addr: object) -> str:
    if not addr:
        return ""
    ip = getattr(addr, "ip", None)
    port = getattr(addr, "port", None)
    if ip is None:
        return ""
    if ":" in str(ip):
        return f"[{ip}]:{port}" if port is not None else f"[{ip}]"
    return f"{ip}:{port}" if port is not None else str(ip)


def _format_socket_family(family: int) -> str:
    if family == socket.AF_INET:
        return "IPv4"
    if family == socket.AF_INET6:
        return "IPv6"
    return str(family)


def _format_socket_type(sock_type: int) -> str:
    if sock_type == socket.SOCK_STREAM:
        return "TCP"
    if sock_type == socket.SOCK_DGRAM:
        return "UDP"
    return str(sock_type)


class ProcessInspectorService:
    """缓存 Process 句柄以计算准确的整机归一化 CPU% 与磁盘 I/O 速率，并提供单进程只读深查。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._logical_cpus = max(1, psutil.cpu_count(logical=True) or 1)
        # (pid, create_time) -> psutil.Process（复用以持续追踪两次采样间的 CPU% 增量）
        self._proc_cache: dict[tuple[int, float], psutil.Process] = {}
        # (pid, create_time) -> (monotonic_ts, read_bytes, write_bytes)
        self._io_cache: dict[tuple[int, float], tuple[float, int, int]] = {}
        # (pid, create_time) -> ai_tag（减少重复读取 cmdline 的系统调用开销）
        self._tag_cache: dict[tuple[int, float], str | None] = {}

    def list_processes(
        self,
        *,
        sort_by: ProcessSortKey = "cpu",
        search: str = "",
        group_by_name: bool = False,
        ai_only: bool = False,
        limit: int = 120,
    ) -> dict[str, object]:
        """返回本机实时进程排行（支持按应用合并、关键字搜索与仅 AI/开发进程筛选）。"""

        now_mono = time.monotonic()
        now_wall = time.time()
        total_mem = max(1, int(psutil.virtual_memory().total))
        active_keys: set[tuple[int, float]] = set()
        raw_rows: list[dict[str, object]] = []
        total_processes = 0
        total_threads = 0

        with self._lock:
            for proc in psutil.process_iter():
                try:
                    pid = proc.pid
                    if pid == 0:
                        continue
                    create_time = float(proc.create_time())
                    key = (pid, create_time)
                    active_keys.add(key)
                    cached = self._proc_cache.get(key)
                    if cached is None:
                        cached = proc
                        self._proc_cache[key] = cached
                        # 首帧预热 cpu_percent 基线
                        cached.cpu_percent(interval=None)
                        cpu_pct = 0.0
                    else:
                        raw_cpu = float(cached.cpu_percent(interval=None) or 0.0)
                        cpu_pct = min(100.0, max(0.0, raw_cpu / self._logical_cpus))

                    with cached.oneshot():
                        name = cached.name() or f"pid-{pid}"
                        status = cached.status() or "unknown"
                        ppid = int(cached.ppid() or 0)
                        mem_info = cached.memory_info()
                        rss_bytes = int(getattr(mem_info, "rss", 0) or 0)
                        threads = int(cached.num_threads() or 0)
                        handles: int | None = None
                        if hasattr(cached, "num_handles"):
                            try:
                                handles = int(cached.num_handles())
                            except (psutil.Error, OSError):
                                handles = None
                        try:
                            username = cached.username() or ""
                        except (psutil.Error, OSError):
                            username = ""

                        disk_read_kb_s = 0.0
                        disk_write_kb_s = 0.0
                        try:
                            io_counters = cached.io_counters()
                            r_bytes = int(io_counters.read_bytes)
                            w_bytes = int(io_counters.write_bytes)
                            prev_io = self._io_cache.get(key)
                            self._io_cache[key] = (now_mono, r_bytes, w_bytes)
                            if prev_io is not None:
                                elapsed = now_mono - prev_io[0]
                                if elapsed > 0.05:
                                    disk_read_kb_s = max(0.0, (r_bytes - prev_io[1]) / elapsed / 1024.0)
                                    disk_write_kb_s = max(0.0, (w_bytes - prev_io[2]) / elapsed / 1024.0)
                        except (psutil.Error, OSError, AttributeError):
                            pass

                    if key in self._tag_cache:
                        ai_tag = self._tag_cache[key]
                    else:
                        cmd_str = ""
                        low = name.lower()
                        if low.startswith(("python", "node", "bun", "deno", "cmd", "pwsh", "powershell", "bash", "ollama", "llama", "codex", "claude", "opencode")):
                            try:
                                cmd_str = " ".join(cached.cmdline()[:6])
                            except (psutil.Error, OSError):
                                cmd_str = ""
                        ai_tag = detect_ai_tag(name, cmd_str)
                        self._tag_cache[key] = ai_tag

                    total_processes += 1
                    total_threads += threads

                    raw_rows.append(
                        {
                            "pid": pid,
                            "ppid": ppid,
                            "name": name,
                            "username": username.split("\\")[-1] if "\\" in username else username,
                            "status": status,
                            "cpu_percent": round(cpu_pct, 1),
                            "memory_mb": round(rss_bytes / (1024 * 1024), 1),
                            "memory_percent": round(rss_bytes / total_mem * 100.0, 1),
                            "disk_read_kb_s": round(disk_read_kb_s, 1),
                            "disk_write_kb_s": round(disk_write_kb_s, 1),
                            "num_threads": threads,
                            "num_handles": handles,
                            "uptime_seconds": max(0, int(now_wall - create_time)),
                            "process_count": 1,
                            "pids": [pid],
                            "ai_tag": ai_tag,
                        }
                    )
                except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess, OSError):
                    continue

            # 清理已退出进程的缓存条目，避免长跑后内存泄漏
            stale_keys = [k for k in self._proc_cache if k not in active_keys]
            for k in stale_keys:
                self._proc_cache.pop(k, None)
                self._io_cache.pop(k, None)
                self._tag_cache.pop(k, None)

        rows = raw_rows
        if group_by_name:
            rows = self._group_rows_by_name(raw_rows)

        if ai_only:
            rows = [r for r in rows if r["ai_tag"] is not None]

        q = search.strip().lower()
        if q:
            rows = [
                r
                for r in rows
                if q in str(r["name"]).lower()
                or q in str(r["pid"])
                or q in str(r["username"]).lower()
                or (r["ai_tag"] is not None and q in str(r["ai_tag"]).lower())
            ]

        rows = self._sort_rows(rows, sort_by)
        capped = rows[: max(1, min(limit, 300))]
        return {
            "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "grouped": group_by_name,
            "total_processes": total_processes,
            "total_threads": total_threads,
            "matched_count": len(rows),
            "items": capped,
        }

    @staticmethod
    def _group_rows_by_name(rows: list[dict[str, object]]) -> list[dict[str, object]]:
        """按可执行程序名称聚合同类进程（类似 Argus 按应用视图）。"""

        buckets: dict[str, list[dict[str, object]]] = {}
        for row in rows:
            key = str(row["name"]).lower()
            buckets.setdefault(key, []).append(row)

        grouped: list[dict[str, object]] = []
        for members in buckets.values():
            members.sort(key=lambda m: (float(m["cpu_percent"]), float(m["memory_mb"])), reverse=True)
            lead = members[0]
            handles_vals = [int(m["num_handles"]) for m in members if m["num_handles"] is not None]
            ai_tags = [str(m["ai_tag"]) for m in members if m["ai_tag"] is not None]
            grouped.append(
                {
                    "pid": lead["pid"],
                    "ppid": lead["ppid"],
                    "name": lead["name"],
                    "username": lead["username"],
                    "status": lead["status"],
                    "cpu_percent": round(min(100.0, sum(float(m["cpu_percent"]) for m in members)), 1),
                    "memory_mb": round(sum(float(m["memory_mb"]) for m in members), 1),
                    "memory_percent": round(min(100.0, sum(float(m["memory_percent"]) for m in members)), 1),
                    "disk_read_kb_s": round(sum(float(m["disk_read_kb_s"]) for m in members), 1),
                    "disk_write_kb_s": round(sum(float(m["disk_write_kb_s"]) for m in members), 1),
                    "num_threads": sum(int(m["num_threads"]) for m in members),
                    "num_handles": sum(handles_vals) if handles_vals else None,
                    "uptime_seconds": max(int(m["uptime_seconds"]) for m in members),
                    "process_count": len(members),
                    "pids": [int(m["pid"]) for m in members[:20]],
                    "ai_tag": ai_tags[0] if ai_tags else None,
                }
            )
        return grouped

    @staticmethod
    def _sort_rows(rows: list[dict[str, object]], sort_by: ProcessSortKey) -> list[dict[str, object]]:
        if sort_by == "name":
            return sorted(rows, key=lambda r: (str(r["name"]).lower(), int(r["pid"])))
        if sort_by == "pid":
            return sorted(rows, key=lambda r: int(r["pid"]))
        field_map = {
            "cpu": "cpu_percent",
            "memory": "memory_mb",
            "disk_read": "disk_read_kb_s",
            "disk_write": "disk_write_kb_s",
            "threads": "num_threads",
        }
        primary = field_map.get(sort_by, "cpu_percent")
        return sorted(
            rows,
            key=lambda r: (float(r[primary]), float(r["memory_mb"]), -int(r["pid"])),
            reverse=True,
        )

    def inspect_process(self, pid: int) -> dict[str, object] | None:
        """按需对单个 PID 执行纯只读深度检查（概况、打开文件、网络连接、线程）。"""

        try:
            proc = psutil.Process(pid)
            create_time = float(proc.create_time())
        except (psutil.NoSuchProcess, psutil.ZombieProcess, ValueError):
            return None
        except (psutil.AccessDenied, OSError):
            return None

        now_wall = time.time()
        total_mem = max(1, int(psutil.virtual_memory().total))
        key = (pid, create_time)

        with self._lock:
            cached = self._proc_cache.get(key)
            if cached is not None:
                raw_cpu = float(cached.cpu_percent(interval=None) or 0.0)
                cpu_pct = round(min(100.0, max(0.0, raw_cpu / self._logical_cpus)), 1)
            else:
                cpu_pct = 0.0

        def _safe_call(fn, default=None):
            try:
                return fn(), False
            except psutil.AccessDenied:
                return default, True
            except (psutil.NoSuchProcess, psutil.ZombieProcess, OSError, AttributeError):
                return default, False

        name, _ = _safe_call(proc.name, f"pid-{pid}")
        status, _ = _safe_call(proc.status, "unknown")
        ppid, _ = _safe_call(proc.ppid, 0)
        exe, exe_denied = _safe_call(proc.exe, "")
        cwd, _ = _safe_call(proc.cwd, "")
        username, _ = _safe_call(proc.username, "")
        nice_val, _ = _safe_call(proc.nice, None)
        cmdline_raw, cmd_denied = _safe_call(proc.cmdline, [])
        mem_info, _ = _safe_call(proc.memory_info, None)
        io_counters, _ = _safe_call(proc.io_counters, None)
        num_threads, _ = _safe_call(proc.num_threads, 0)
        num_handles = None
        if hasattr(proc, "num_handles"):
            num_handles, _ = _safe_call(proc.num_handles, None)

        parent_name = ""
        if ppid:
            try:
                parent_name = psutil.Process(int(ppid)).name()
            except (psutil.Error, OSError):
                parent_name = ""

        children_rows: list[dict[str, object]] = []
        raw_children, _ = _safe_call(lambda: proc.children(recursive=False), [])
        for child in (raw_children or [])[:20]:
            try:
                c_mem = child.memory_info()
                children_rows.append(
                    {
                        "pid": child.pid,
                        "name": child.name(),
                        "memory_mb": round(int(getattr(c_mem, "rss", 0)) / (1024 * 1024), 1),
                    }
                )
            except (psutil.Error, OSError):
                continue

        # 1. 打开文件明细
        raw_files, files_denied = _safe_call(proc.open_files, [])
        files_all = raw_files or []
        open_files = [
            {"path": redact_path(str(f.path)), "fd": int(getattr(f, "fd", -1))}
            for f in files_all[:_MAX_INSPECT_ITEMS]
        ]

        # 2. 网络连接与监听端口明细
        conn_fn = getattr(proc, "net_connections", None) or getattr(proc, "connections", None)
        raw_conns, conns_denied = _safe_call(lambda: conn_fn(kind="inet") if conn_fn else [], [])
        conns_all = raw_conns or []
        connections = [
            {
                "fd": int(getattr(c, "fd", -1)),
                "family": _format_socket_family(int(getattr(c, "family", 0))),
                "type": _format_socket_type(int(getattr(c, "type", 0))),
                "laddr": _format_addr(getattr(c, "laddr", None)),
                "raddr": _format_addr(getattr(c, "raddr", None)),
                "status": str(getattr(c, "status", "") or ""),
            }
            for c in conns_all[:_MAX_INSPECT_ITEMS]
        ]

        # 3. 线程列表（按累计 CPU 时间降序）
        raw_threads, threads_denied = _safe_call(proc.threads, [])
        threads_sorted = sorted(
            raw_threads or [],
            key=lambda th: float(th.user_time) + float(th.system_time),
            reverse=True,
        )
        threads = [
            {
                "id": int(th.id),
                "user_time": round(float(th.user_time), 3),
                "system_time": round(float(th.system_time), 3),
                "total_time": round(float(th.user_time) + float(th.system_time), 3),
            }
            for th in threads_sorted[:_MAX_INSPECT_ITEMS]
        ]

        rss_mb = round(int(getattr(mem_info, "rss", 0)) / (1024 * 1024), 1) if mem_info else 0.0
        vms_mb = round(int(getattr(mem_info, "vms", 0)) / (1024 * 1024), 1) if mem_info else 0.0
        mem_pct = round(int(getattr(mem_info, "rss", 0)) / total_mem * 100.0, 1) if mem_info else 0.0
        io_read_mb = round(int(io_counters.read_bytes) / (1024 * 1024), 1) if io_counters else None
        io_write_mb = round(int(io_counters.write_bytes) / (1024 * 1024), 1) if io_counters else None
        sanitized_cmd = sanitize_cmdline(cmdline_raw)

        return {
            "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "readonly": True,
            "basic": {
                "pid": pid,
                "ppid": int(ppid or 0),
                "parent_name": parent_name,
                "name": str(name),
                "exe": redact_path(str(exe)),
                "cwd": redact_path(str(cwd)),
                "cmdline_preview": sanitized_cmd,
                "status": str(status),
                "username": str(username),
                "nice": nice_val,
                "create_time": datetime.fromtimestamp(create_time, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
                "uptime_seconds": max(0, int(now_wall - create_time)),
                "cpu_percent": cpu_pct,
                "memory_rss_mb": rss_mb,
                "memory_vms_mb": vms_mb,
                "memory_percent": mem_pct,
                "io_read_mb": io_read_mb,
                "io_write_mb": io_write_mb,
                "num_threads": int(num_threads or 0),
                "num_handles": num_handles,
                "children_count": len(raw_children or []),
                "children": children_rows,
                "ai_tag": detect_ai_tag(str(name), " ".join(cmdline_raw or [])),
                "access_limited": bool(exe_denied or cmd_denied),
                "is_self": pid == os.getpid(),
            },
            "open_files": {
                "items": open_files,
                "total": len(files_all),
                "truncated": len(files_all) > _MAX_INSPECT_ITEMS,
                "access_denied": files_denied,
            },
            "connections": {
                "items": connections,
                "total": len(conns_all),
                "truncated": len(conns_all) > _MAX_INSPECT_ITEMS,
                "access_denied": conns_denied,
            },
            "threads": {
                "items": threads,
                "total": len(raw_threads or []),
                "truncated": len(raw_threads or []) > _MAX_INSPECT_ITEMS,
                "access_denied": threads_denied,
            },
        }
