"""NeuroDeck FastAPI 入口。"""

from __future__ import annotations

import asyncio
import json
import logging
import socket
import time
from contextlib import asynccontextmanager, suppress
from ipaddress import IPv4Address, ip_address
from pathlib import Path
from typing import Literal

import httpx
import psutil
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.collectors.antigravity import AntigravityCollector
from app.collectors.claude_code import ClaudeCodeCollector
from app.collectors.codex import CodexCollector
from app.collectors.hardware import HardwareCollector
from app.collectors.llama import LlamaCollector
from app.collectors.ollama import OllamaCollector
from app.collectors.opencode import OpenCodeCollector
from app.core.config import settings
from app.db.antigravity_analytics import query_antigravity_analytics
from app.db.claude_code_analytics import query_claude_code_analytics, query_opencode_analytics
from app.db.codex_analytics import query_codex_analytics
from app.db.history import HistoryRange, HistoryRepository
from app.db.history_events import query_history_events
from app.db.operations import operations_csv, query_operations
from app.schemas.dashboard import (
    OverviewSnapshot,
    RealtimeUpdate,
    TokenActivityPoint,
    TokenVolumeBucket,
    TrendPoint,
)
from app.services.dashboard import DashboardService
from app.services.mcp_access import McpAccessController, McpToolError, execute_mcp_tool
from app.services.ollama_live import OllamaLiveTracker
from app.services.ollama_proxy import OllamaProxy
from app.services.ollama_proxy_listener import OllamaProxyListener
from app.services.pricing import (
    DEFAULT_MODEL_RATES,
    PricingConfig,
    load_pricing_config,
    pricing_config_path,
    query_cost_analytics,
    save_pricing_config,
)
from app.services.process_inspector import ProcessInspectorService, ProcessSortKey


history_repository = HistoryRepository(
    settings.database_path, settings.history_retention_days
)
mcp_controller = McpAccessController(settings.database_path)
process_inspector = ProcessInspectorService()
ollama_live_tracker = OllamaLiveTracker()
ollama_collector = OllamaCollector(
    settings.ollama_base_url,
    history_repository,
    ollama_live_tracker,
)
llama_live_tracker = OllamaLiveTracker()
llama_collector = LlamaCollector(
    settings.llama_base_url,
    history_repository,
    llama_live_tracker,
)


def _is_local_inference_active() -> bool:
    """检查本地 Ollama 或 llama.cpp 是否有在途流式推理请求。"""

    return (
        ollama_live_tracker.snapshot().inflight_requests > 0
        or llama_live_tracker.snapshot().inflight_requests > 0
    )


dashboard_service = DashboardService(
    ollama=ollama_collector,
    llama=llama_collector,
    codex=CodexCollector(
        settings.codex_home,
        settings.codex_tail_bytes,
        history_repository=history_repository,
    ),
    hardware=HardwareCollector(is_gpu_workload_active=_is_local_inference_active),
    antigravity=AntigravityCollector(
        settings.antigravity_home,
        settings.antigravity_tail_bytes,
        history_repository=history_repository,
    ),
    claude_code=ClaudeCodeCollector(
        settings.claude_home,
        settings.claude_tail_bytes,
        history_repository=history_repository,
    ),
    opencode=OpenCodeCollector(
        settings.opencode_db_path,
        history_repository=history_repository,
    ),
    history_repository=history_repository,
    history_sample_interval_seconds=settings.history_sample_interval_seconds,
)
ollama_proxy = OllamaProxy(
    settings.ollama_base_url,
    history_repository,
    ollama_live_tracker,
    provider="ollama",
)
ollama_proxy_listener = OllamaProxyListener(
    ollama_proxy,
    settings.ollama_base_url,
    settings.ollama_proxy_host,
    settings.ollama_proxy_port,
)
llama_proxy = OllamaProxy(
    settings.llama_base_url,
    history_repository,
    llama_live_tracker,
    provider="llama",
)
llama_proxy_listener = OllamaProxyListener(
    llama_proxy,
    settings.llama_base_url,
    settings.llama_proxy_host,
    settings.llama_proxy_port,
)
connected_clients: set[WebSocket] = set()
client_visibility: dict[WebSocket, bool] = {}
_sampling_wake: asyncio.Event | None = None
logger = logging.getLogger("neurodeck")

# 安全：浏览器实时连接只接受正式页面和本地 Vite 开发页的精确来源。
LOCAL_UI_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    f"http://127.0.0.1:{settings.port}",
    f"http://localhost:{settings.port}",
}


def _is_loopback_host(client_host: str | None) -> bool:
    if not client_host:
        return False
    if client_host.lower() in {"localhost", "testclient"}:
        return True
    try:
        return ip_address(client_host).is_loopback
    except ValueError:
        return False


def _websocket_origin_allowed(origin: str | None, client_host: str | None) -> bool:
    """验证 WebSocket 来源；无 Origin 的原生客户端仅允许从回环地址连接。"""

    if origin is not None:
        return origin.rstrip("/") in LOCAL_UI_ORIGINS
    if not client_host:
        return False
    if client_host.lower() == "localhost":
        return True
    try:
        return ip_address(client_host).is_loopback
    except ValueError:
        return False


def _visible_client_count() -> int:
    """返回当前处于前台可见状态的浏览器实时连接数。"""

    return sum(1 for client in connected_clients if client_visibility.get(client, True))


def current_sampling_mode() -> tuple[str, float]:
    """根据前台连接状态与本地推理活跃度动态选择采样间隔（类似 Argus 后台降频）。"""

    if _visible_client_count() > 0 or _is_local_inference_active():
        return "active", settings.collection_interval_seconds
    return "idle", max(settings.collection_interval_seconds, settings.idle_collection_interval_seconds)


def _notify_sampling_wake() -> None:
    """前台页面接入或从后台恢复可见时，立即唤醒采集循环避免等待慢速周期。"""

    if _sampling_wake is not None:
        with suppress(RuntimeError):
            _sampling_wake.set()


async def _broadcast(snapshot: OverviewSnapshot) -> None:
    """向浏览器推送轻量增量帧，失败连接会被安全移除。"""

    payload = RealtimeUpdate.from_snapshot(snapshot).model_dump_json()
    stale: list[WebSocket] = []
    for client in tuple(connected_clients):
        try:
            await client.send_text(payload)
        except (RuntimeError, WebSocketDisconnect):
            stale.append(client)
    for client in stale:
        connected_clients.discard(client)
        client_visibility.pop(client, None)


async def _collection_loop() -> None:
    """持续采集；无可见页面且无在途推理时自动降频，单次失败不会终止后台任务。"""

    while True:
        try:
            snapshot = await dashboard_service.collect()
            await _broadcast(snapshot)
        except Exception:  # noqa: BLE001 - 后台监控必须保持存活，但必须留下可诊断日志。
            logger.exception("后台采集或 WebSocket 广播失败")
        _, interval = current_sampling_mode()
        if _sampling_wake is not None:
            _sampling_wake.clear()
            with suppress(TimeoutError):
                await asyncio.wait_for(_sampling_wake.wait(), timeout=interval)
        else:
            await asyncio.sleep(interval)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """启动采集循环和 11435 Ollama 兼容代理，并统一释放资源。"""

    global _sampling_wake
    task: asyncio.Task[None] | None = None
    _sampling_wake = asyncio.Event()
    try:
        await dashboard_service.initialize()
        await dashboard_service.collect()
        await ollama_proxy_listener.start()
        await llama_proxy_listener.start()
        task = asyncio.create_task(_collection_loop())
        yield
    finally:
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        _sampling_wake = None
        await asyncio.gather(ollama_proxy_listener.close(), llama_proxy_listener.close())
        await asyncio.gather(dashboard_service.close(), ollama_proxy.close(), llama_proxy.close())


app = FastAPI(
    title="NeuroDeck",
    version="0.2.0",
    description="Local AI observability and command center",
    lifespan=lifespan,
)

# 安全：开发环境只允许本机 Vite 和正式服务来源访问。
app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(LOCAL_UI_ORIGINS),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health() -> dict[str, object]:
    """返回轻量健康检查及当前自适应采样模式。"""

    base = await dashboard_service.health()
    mode, interval = current_sampling_mode()
    return {
        **base,
        "sampling_mode": mode,
        "sampling_interval_seconds": interval,
        "connected_clients": len(connected_clients),
        "visible_clients": _visible_client_count(),
    }


@app.get("/api/codex/accounting")
async def codex_accounting(
    time_range: HistoryRange = Query(default="30D", alias="range"),
) -> dict[str, int]:
    """返回所选自然日范围的原始事件与去重后用量。"""

    return dashboard_service.codex_accounting({"24H": 1, "7D": 7, "30D": 30}[time_range])


@app.get("/api/antigravity/accounting")
async def antigravity_accounting(
    time_range: HistoryRange = Query(default="30D", alias="range"),
) -> dict[str, int]:
    """返回所选自然日范围的 Antigravity 原始事件与去重后用量。"""

    return dashboard_service.antigravity_accounting({"24H": 1, "7D": 7, "30D": 30}[time_range])


@app.get("/api/claude-code/accounting")
async def claude_code_accounting(
    time_range: HistoryRange = Query(default="30D", alias="range"),
) -> dict[str, int]:
    """返回所选自然日范围的 Claude Code 原始事件与去重后用量。"""

    return dashboard_service.claude_code_accounting({"24H": 1, "7D": 7, "30D": 30}[time_range])


@app.get("/api/ollama/requests")
async def ollama_requests(limit: int = Query(default=50, ge=1, le=200)) -> list[dict[str, object]]:
    """读取 Ollama 匿名请求结果，包括失败、取消和缺少精确用量的响应。"""

    return await asyncio.to_thread(history_repository.query_ollama_requests, limit)


@app.get("/api/llama/requests")
async def llama_requests(limit: int = Query(default=50, ge=1, le=200)) -> list[dict[str, object]]:
    """读取 llama.cpp 匿名请求结果，包括失败、取消和缺少精确用量的响应。"""

    return await asyncio.to_thread(history_repository.query_llama_requests, limit)


@app.get("/api/dashboard/overview", response_model=OverviewSnapshot)
async def overview() -> OverviewSnapshot:
    """返回不含重复历史的状态快照；趋势由专用分桶接口加载。"""

    snapshot = dashboard_service.latest or await dashboard_service.collect()
    return snapshot.model_copy(update={"history": []})


@app.get("/api/analytics/history", response_model=list[TrendPoint])
async def analytics_history(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> list[TrendPoint]:
    """返回 SQLite 中按显示范围分桶后的匿名化趋势指标。"""

    return await dashboard_service.get_history(time_range)


@app.get("/api/history/events", response_model=None)
async def history_events(
    time_range: HistoryRange = Query(default="24H", alias="range"),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, object]:
    """返回持续硬件高负载/高温区间事件与显式未采集空档（gap）。"""

    return await asyncio.to_thread(query_history_events, history_repository, time_range, limit)


@app.get("/api/hardware/processes", response_model=None)
async def hardware_processes(
    sort_by: ProcessSortKey = Query(default="cpu"),
    search: str = Query(default="", max_length=120),
    group_by_name: bool = Query(default=False),
    ai_only: bool = Query(default=False),
    limit: int = Query(default=120, ge=1, le=300),
) -> dict[str, object]:
    """纯只读获取本机进程列表（支持按应用合并、AI/开发进程筛选与资源排序）。"""

    return await asyncio.to_thread(
        process_inspector.list_processes,
        sort_by=sort_by,
        search=search,
        group_by_name=group_by_name,
        ai_only=ai_only,
        limit=limit,
    )


@app.get("/api/hardware/processes/{pid}/inspect", response_model=None)
async def inspect_hardware_process(pid: int) -> dict[str, object]:
    """纯只读深度检查单个 PID 的概况、打开文件、网络连接与线程列表。"""

    if pid <= 0:
        raise HTTPException(status_code=400, detail="Invalid PID")
    detail = await asyncio.to_thread(process_inspector.inspect_process, pid)
    if detail is None:
        raise HTTPException(status_code=404, detail="Process not found or inaccessible")
    return detail


@app.get("/api/analytics/token-volume", response_model=list[TokenVolumeBucket])
async def token_volume(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> list[TokenVolumeBucket]:
    """返回来自两个独立事件账本的真实 Token 增量柱状序列。"""

    return await asyncio.to_thread(history_repository.query_token_volume, time_range)


@app.get("/api/analytics/token-activity", response_model=list[TokenActivityPoint])
async def token_activity(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> list[TokenActivityPoint]:
    """返回事件账本重建的范围累计 Token 曲线。"""

    return await asyncio.to_thread(history_repository.query_token_activity, time_range)


@app.get("/api/analytics/codex", response_model=None)
async def codex_analytics(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> dict[str, object]:
    """返回匿名 Codex 账本的模型、工作区、会话和自然日分析。"""

    return await asyncio.to_thread(query_codex_analytics, history_repository, time_range)


@app.get("/api/analytics/antigravity", response_model=None)
async def antigravity_analytics(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> dict[str, object]:
    """返回匿名 Antigravity 账本的模型、工作区、会话和自然日分析。"""

    return await asyncio.to_thread(query_antigravity_analytics, history_repository, time_range)


@app.get("/api/analytics/claude-code", response_model=None)
async def claude_code_analytics(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> dict[str, object]:
    """返回匿名 Claude Code 账本的模型（云端/本地）、工作区、会话和自然日分析。"""

    return await asyncio.to_thread(query_claude_code_analytics, history_repository, time_range)


@app.get("/api/analytics/opencode", response_model=None)
async def opencode_analytics(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> dict[str, object]:
    """返回匿名 OpenCode 账本的模型（云端/本地）、工作区、会话和自然日分析。"""

    return await asyncio.to_thread(query_opencode_analytics, history_repository, time_range)


@app.get("/api/analytics/cost", response_model=None)
async def cost_analytics(
    time_range: HistoryRange = Query(default="24H", alias="range"),
) -> dict[str, object]:
    """返回基于公开 API 单价的估算费用、缓存命中节省与本地 Ollama 替代节省。"""

    cfg_path = pricing_config_path(settings.database_path)
    return await asyncio.to_thread(query_cost_analytics, history_repository, time_range, cfg_path)


@app.get("/api/settings/pricing", response_model=None)
async def get_pricing_settings() -> dict[str, object]:
    """返回当前生效的参考单价配置及内置默认单价表。"""

    cfg_path = pricing_config_path(settings.database_path)
    cfg = await asyncio.to_thread(load_pricing_config, cfg_path)
    return {
        "config": cfg.model_dump(mode="json"),
        "defaults": [
            {"pattern": pattern, **rate.model_dump()}
            for pattern, rate in DEFAULT_MODEL_RATES
        ],
    }


@app.put("/api/settings/pricing", response_model=None)
async def update_pricing_settings(payload: PricingConfig) -> dict[str, object]:
    """保存用户自定义汇率、本地参考单价或模型覆盖单价到 data/pricing.json。"""

    cfg_path = pricing_config_path(settings.database_path)
    saved = await asyncio.to_thread(save_pricing_config, cfg_path, payload)
    return {"ok": True, "config": saved.model_dump(mode="json")}


class McpSettingsPayload(BaseModel):
    """只读 MCP AI 访问开关请求体。"""

    enabled: bool


class McpCallPayload(BaseModel):
    """本机 MCP stdio 桥接器发起的只读工具调用请求体。"""

    tool: str = Field(min_length=1, max_length=64)
    arguments: dict[str, object] = Field(default_factory=dict)
    client: str | None = Field(default=None, max_length=120)


@app.get("/api/settings/mcp", response_model=None)
async def get_mcp_settings() -> dict[str, object]:
    """返回只读 MCP AI 访问的开关、审计状态、复制配置与工具清单。"""

    return mcp_controller.status_payload(port=settings.port)


@app.put("/api/settings/mcp", response_model=None)
async def update_mcp_settings(payload: McpSettingsPayload) -> dict[str, object]:
    """开启或关闭本机只读 MCP AI 访问并持久化到 data/mcp_settings.json。"""

    await asyncio.to_thread(mcp_controller.set_enabled, payload.enabled)
    return mcp_controller.status_payload(port=settings.port)


@app.post("/api/mcp/call", response_model=None)
async def call_mcp_tool(request: Request, payload: McpCallPayload) -> dict[str, object]:
    """执行只读 MCP 工具；仅接受本机回环连接且须显式开启 AI 访问。"""

    client_host = request.client.host if request.client else None
    if not _is_loopback_host(client_host):
        raise HTTPException(status_code=403, detail="MCP access is restricted to localhost.")
    if not mcp_controller.enabled:
        raise HTTPException(
            status_code=403,
            detail="AI access is turned off in NeuroDeck. Enable it in NeuroDeck Settings -> AI Access (MCP).",
        )

    mode, _ = current_sampling_mode()
    cfg_path = pricing_config_path(settings.database_path)
    try:
        result = await asyncio.to_thread(
            execute_mcp_tool,
            payload.tool,
            payload.arguments,
            dashboard_service=dashboard_service,
            history_repository=history_repository,
            pricing_cfg_path=cfg_path,
            sampling_mode=mode,
        )
    except McpToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    mcp_controller.record_access(tool=payload.tool, client=payload.client)
    return {"ok": True, "tool": payload.tool, "result": result}


@app.get("/api/analytics/operations", response_model=None)
async def operations(
    time_range: HistoryRange = Query(default="24H", alias="range"),
    source: Literal["", "ollama", "llama"] = "",
    model: str = Query(default="", max_length=256),
    status: Literal["", "completed", "failed", "cancelled", "unmetered", "incomplete"] = "",
    search: str = Query(default="", max_length=128),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    snapshot_id: int | None = Query(default=None, ge=0),
    format: Literal["json", "csv"] = "json",
) -> dict[str, object] | Response:
    """请求运营看板：按相同筛选返回统计、模型排行、逐日用量和记录（支持按 Ollama / llama.cpp 筛选）。"""

    data = await asyncio.to_thread(query_operations, history_repository, time_range,
                                  model, status, search.strip(), page, page_size, snapshot_id, source)
    # 兼容：使用标准附件响应，避免部分嵌入式浏览器不能下载 Blob URL。
    if format == "csv":
        tag = source or "local"
        return Response(operations_csv(data["requests"]), media_type="text/csv; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="neurodeck-{tag}-{time_range}-page-{data["page"]}.csv"'})
    return data


class UnloadModelRequest(BaseModel):
    """卸载常驻模型请求体。"""

    model: str = Field(min_length=1, max_length=256)


def _detect_lan_ipv4() -> str | None:
    """优先从活跃物理网卡提取 RFC1918 局域网 IPv4，避开 Clash/VPN 虚拟网卡（如 198.18.x.x）。"""

    candidates: list[tuple[int, str]] = []
    try:
        stats = psutil.net_if_stats()
        for iface, addrs in psutil.net_if_addrs().items():
            st = stats.get(iface)
            if st is not None and not st.isup:
                continue
            low_name = iface.lower()
            is_virtual = any(
                k in low_name
                for k in ("clash", "meta", "tun", "tap", "mihomo", "tailscale", "zerotier", "vethernet", "wsl", "docker", "loopback")
            )
            for addr in addrs:
                if addr.family != socket.AF_INET:
                    continue
                try:
                    ip = IPv4Address(addr.address)
                except ValueError:
                    continue
                if ip.is_loopback or ip.is_link_local or ip.is_multicast:
                    continue
                # 排除 TUN/代理常用保留段 198.18.0.0/15 与 100.64.0.0/10
                if (int(ip) & 0xFFFE0000) == 0xC6120000:
                    continue
                if (int(ip) & 0xFFC00000) == 0x64400000:
                    continue
                if ip.is_private:
                    # 优先非虚拟网卡，且 192.168.x.x 优先级最高
                    priority = (10 if is_virtual else 0) + (0 if addr.address.startswith("192.168.") else 1)
                    candidates.append((priority, addr.address))
    except OSError:
        pass

    if candidates:
        candidates.sort(key=lambda item: item[0])
        return candidates[0][1]

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127.") and not ip.startswith("198.18."):
                return ip
    except OSError:
        return None
    return None


@app.get("/api/ollama/proxy-status")
async def ollama_proxy_status() -> dict[str, object]:
    """返回 Ollama 代理接入地址与匿名累计状态，供详情页诊断连接。"""

    summary = await asyncio.to_thread(history_repository.get_ollama_usage_summary)
    live = ollama_live_tracker.snapshot()
    lan_ip = _detect_lan_ipv4() if settings.ollama_proxy_host in {"0.0.0.0", "::"} else None
    return {
        "backend": "ollama",
        "proxy_url": ollama_proxy_listener.address,
        "lan_url": f"http://{lan_ip}:{settings.ollama_proxy_port}" if lan_ip else None,
        "upstream_url": settings.ollama_base_url,
        "requests_today": summary.requests_today,
        "total_tokens": summary.total_tokens,
        "tokens_7d": summary.tokens_7d,
        "tokens_30d": summary.tokens_30d,
        "last_request_at": summary.last_request_at,
        "inflight_requests": live.inflight_requests,
        "live_output_tokens": live.estimated_output_tokens,
        "metric_precision": "estimated" if live.inflight_requests else "exact",
    }


@app.get("/api/ollama/models")
async def ollama_models() -> dict[str, object]:
    """列出本机 Ollama 已安装模型及其显存驻留状态。"""

    return await ollama_collector.list_models()


@app.post("/api/ollama/models/unload")
async def ollama_unload_model(payload: UnloadModelRequest) -> dict[str, object]:
    """向本机 Ollama 发送 keep_alive=0 释放指定模型显存，并立即刷新监控快照。"""

    result = await ollama_collector.unload_model(payload.model.strip())
    if result.get("ok"):
        with suppress(Exception):
            await dashboard_service.collect()
    return result


@app.post("/api/ollama/proxy-test")
async def ollama_proxy_test() -> dict[str, object]:
    """端到端探活测试：验证 :11435 代理监听与经由代理转发到 Ollama 上游的连通性。"""

    local_proxy_base = f"http://127.0.0.1:{settings.ollama_proxy_port}"
    lan_ip = _detect_lan_ipv4() if settings.ollama_proxy_host in {"0.0.0.0", "::"} else None
    started = time.perf_counter()
    proxy_ok = False
    upstream_ok = False
    ollama_version: str | None = None
    detail: str | None = None

    try:
        async with httpx.AsyncClient(base_url=local_proxy_base, timeout=3.0, trust_env=False) as client:
            health_resp = await client.get("/_neurodeck/health")
            proxy_ok = health_resp.status_code == 200 and health_resp.json().get("status") == "ok"
            if proxy_ok:
                ver_resp = await client.get("/api/version")
                if ver_resp.status_code == 200:
                    upstream_ok = True
                    ollama_version = str(ver_resp.json().get("version") or "")
                else:
                    detail = f"Upstream HTTP {ver_resp.status_code}"
            else:
                detail = f"Proxy health HTTP {health_resp.status_code}"
    except (httpx.HTTPError, ValueError) as exc:
        detail = f"{type(exc).__name__}"

    elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
    return {
        "ok": proxy_ok and upstream_ok,
        "backend": "ollama",
        "proxy_ok": proxy_ok,
        "upstream_ok": upstream_ok,
        "latency_ms": elapsed_ms,
        "ollama_version": ollama_version,
        "proxy_url": ollama_proxy_listener.address,
        "lan_url": f"http://{lan_ip}:{settings.ollama_proxy_port}" if lan_ip else None,
        "upstream_url": settings.ollama_base_url,
        "detail": detail,
    }


@app.get("/api/llama/proxy-status")
async def llama_proxy_status() -> dict[str, object]:
    """返回 llama.cpp 代理接入地址与匿名累计状态，供详情页诊断连接。"""

    summary = await asyncio.to_thread(history_repository.get_llama_usage_summary)
    live = llama_live_tracker.snapshot()
    lan_ip = _detect_lan_ipv4() if settings.llama_proxy_host in {"0.0.0.0", "::"} else None
    return {
        "backend": "llamacpp",
        "proxy_url": llama_proxy_listener.address,
        "lan_url": f"http://{lan_ip}:{settings.llama_proxy_port}" if lan_ip else None,
        "upstream_url": settings.llama_base_url,
        "requests_today": summary.requests_today,
        "total_tokens": summary.total_tokens,
        "tokens_7d": summary.tokens_7d,
        "tokens_30d": summary.tokens_30d,
        "last_request_at": summary.last_request_at,
        "inflight_requests": live.inflight_requests,
        "live_output_tokens": live.estimated_output_tokens,
        "metric_precision": "estimated" if live.inflight_requests else "exact",
    }


@app.get("/api/llama/models")
async def llama_models() -> dict[str, object]:
    """列出本机 llama-server 预设模型及其驻留状态。"""

    return await llama_collector.list_models()


@app.get("/api/llama/slots")
async def llama_slots() -> dict[str, object]:
    """返回当前加载 llama-server 模型的并发 Slots 与 KV Cache 状态。"""

    return await llama_collector.list_slots()


@app.post("/api/llama/models/unload")
async def llama_unload_model(payload: UnloadModelRequest) -> dict[str, object]:
    """在 llama-server Router 模式下卸载指定常驻模型释放显存，并刷新监控快照。"""

    result = await llama_collector.unload_model(payload.model.strip())
    if result.get("ok"):
        with suppress(Exception):
            await dashboard_service.collect()
    return result


@app.post("/api/llama/models/load")
async def llama_load_model(payload: UnloadModelRequest) -> dict[str, object]:
    """在 llama-server Router 模式下按需加载指定预设模型，并刷新监控快照。"""

    result = await llama_collector.load_model(payload.model.strip())
    if result.get("ok"):
        with suppress(Exception):
            await dashboard_service.collect()
    return result


@app.post("/api/llama/proxy-test")
async def llama_proxy_test() -> dict[str, object]:
    """端到端探活测试：验证 :11437 代理监听与经由代理转发到 llama-server 上游的连通性。"""

    local_proxy_base = f"http://127.0.0.1:{settings.llama_proxy_port}"
    lan_ip = _detect_lan_ipv4() if settings.llama_proxy_host in {"0.0.0.0", "::"} else None
    started = time.perf_counter()
    proxy_ok = False
    upstream_ok = False
    llama_version: str | None = None
    detail: str | None = None

    try:
        async with httpx.AsyncClient(base_url=local_proxy_base, timeout=3.0, trust_env=False) as client:
            health_resp = await client.get("/_neurodeck/health")
            proxy_ok = health_resp.status_code == 200 and health_resp.json().get("status") == "ok"
            if proxy_ok:
                props_resp = await client.get("/props")
                if props_resp.status_code == 200:
                    props_json = props_resp.json()
                    if isinstance(props_json, dict):
                        upstream_ok = True
                        role = str(props_json.get("role") or "").strip()
                        build_info = str(props_json.get("build_info") or "").strip()
                        llama_version = f"{build_info} ({role})" if build_info and role else (build_info or role or "llama-server")
                if not upstream_ok:
                    h_resp = await client.get("/health")
                    if h_resp.status_code == 200:
                        upstream_ok = True
                        llama_version = "llama-server"
                    else:
                        detail = f"Upstream HTTP {props_resp.status_code}"
            else:
                detail = f"Proxy health HTTP {health_resp.status_code}"
    except (httpx.HTTPError, ValueError) as exc:
        detail = f"{type(exc).__name__}"

    elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
    return {
        "ok": proxy_ok and upstream_ok,
        "backend": "llamacpp",
        "proxy_ok": proxy_ok,
        "upstream_ok": upstream_ok,
        "latency_ms": elapsed_ms,
        "ollama_version": llama_version,
        "proxy_url": llama_proxy_listener.address,
        "lan_url": f"http://{lan_ip}:{settings.llama_proxy_port}" if lan_ip else None,
        "upstream_url": settings.llama_base_url,
        "detail": detail,
    }


@app.api_route(
    "/ollama/{path:path}",
    methods=["GET", "POST", "DELETE", "HEAD", "OPTIONS"],
)
async def proxy_ollama(request: Request, path: str):
    """兼容旧版 5188 路径；新客户端应直接使用独立的 11435 端口。"""

    return await ollama_proxy.forward(request, path)


@app.websocket("/ws/realtime")
async def realtime(websocket: WebSocket) -> None:
    """推送实时快照并监听页面可见性，支持无前台连接时自动降频采样。"""

    client_host = websocket.client.host if websocket.client else None
    if not _websocket_origin_allowed(websocket.headers.get("origin"), client_host):
        await websocket.close(code=1008, reason="Local NeuroDeck origin required")
        return
    await websocket.accept()
    connected_clients.add(websocket)
    client_visibility[websocket] = True
    _notify_sampling_wake()
    if dashboard_service.latest:
        await websocket.send_text(
            RealtimeUpdate.from_snapshot(dashboard_service.latest).model_dump_json()
        )
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except (ValueError, TypeError):
                continue
            if isinstance(msg, dict) and msg.get("type") == "visibility":
                was_visible = client_visibility.get(websocket, True)
                is_visible = not bool(msg.get("hidden", False))
                client_visibility[websocket] = is_visible
                if not was_visible and is_visible:
                    _notify_sampling_wake()
    except WebSocketDisconnect:
        pass
    finally:
        connected_clients.discard(websocket)
        client_visibility.pop(websocket, None)


# 交付：存在 React production build 时由 FastAPI 同端口托管，开发时仍可使用 Vite。
frontend_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if frontend_dist.exists():
    app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="frontend")
