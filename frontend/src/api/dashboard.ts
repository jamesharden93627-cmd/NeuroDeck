import type {
  CostAnalyticsResponse,
  HistoryEventsResponse,
  LlamaSlotsResponse,
  McpSettingsResponse,
  OllamaModelsResponse,
  OllamaProxyStatus,
  OllamaProxyTestResult,
  OllamaRequestRecord,
  OverviewSnapshot,
  PricingConfig,
  PricingSettingsResponse,
  ProcessInspectResponse,
  ProcessListResponse,
  ProcessSortKey,
  TimeRange,
  TokenActivityPoint,
  TokenVolumeBucket,
  TrendPoint,
} from "../types/dashboard";
import type { CodexAnalyticsResponse } from "../types/codexAnalytics";

export interface ClaudeCodeRuntimeBucket {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  reasoning_tokens: number;
  completions: number;
  sessions: number;
  share_percent: number;
}

export interface ClaudeCodeAnalyticsResponse extends CodexAnalyticsResponse {
  runtime_split?: {
    cloud: ClaudeCodeRuntimeBucket;
    local: ClaudeCodeRuntimeBucket;
  };
  models: Array<CodexAnalyticsResponse["models"][number] & { runtime_kind?: "cloud" | "local" }>;
  sessions: Array<CodexAnalyticsResponse["sessions"][number] & { runtime_kind?: "cloud" | "local" }>;
}

/** 功能：给响应头和 JSON 正文设置统一超时，避免一次挂起请求永久阻止后续轮询。 */
export async function fetchJson<T>(url: string, signal?: AbortSignal, timeoutMs = 10_000): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`Request failed: ${response.status}`);
  return response.json() as Promise<T>;
}

export async function fetchOverview(signal?: AbortSignal): Promise<OverviewSnapshot> {
  return fetchJson("/api/dashboard/overview", signal);
}

/** 功能：按 UI 选择的时间范围获取 SQLite 聚合趋势。 */
export async function fetchHistory(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<TrendPoint[]> {
  return fetchJson(`/api/analytics/history?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取来自 Ollama / Codex 独立事件账本的真实 Token 增量。 */
export async function fetchTokenVolume(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<TokenVolumeBucket[]> {
  return fetchJson(`/api/analytics/token-volume?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取由精确事件账本重建的范围累计 Token 曲线。 */
export async function fetchTokenActivity(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<TokenActivityPoint[]> {
  return fetchJson(`/api/analytics/token-activity?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取 Codex 匿名账本的模型、工作区和会话分析。 */
export async function fetchCodexAnalytics(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<CodexAnalyticsResponse> {
  return fetchJson(`/api/analytics/codex?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取 Antigravity 匿名账本的模型、工作区和会话分析。 */
export async function fetchAntigravityAnalytics(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<CodexAnalyticsResponse> {
  return fetchJson(`/api/analytics/antigravity?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取 Claude Code 匿名账本的模型（云端/本地）、工作区和会话分析。 */
export async function fetchClaudeCodeAnalytics(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<ClaudeCodeAnalyticsResponse> {
  return fetchJson(`/api/analytics/claude-code?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取 OpenCode 匿名账本的模型（云端/本地）、工作区和会话分析。 */
export async function fetchOpenCodeAnalytics(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<ClaudeCodeAnalyticsResponse> {
  return fetchJson(`/api/analytics/opencode?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：获取最近的 Ollama 代理请求流水。 */
export async function fetchOllamaRequests(
  limit = 25,
  signal?: AbortSignal,
): Promise<OllamaRequestRecord[]> {
  return fetchJson(`/api/ollama/requests?limit=${encodeURIComponent(String(limit))}`, signal);
}

/** 功能：获取 Ollama 代理监听地址与实时统计摘要。 */
export async function fetchOllamaProxyStatus(
  signal?: AbortSignal,
): Promise<OllamaProxyStatus> {
  return fetchJson("/api/ollama/proxy-status", signal);
}

/** 功能：获取本机已安装 Ollama 模型清单与显存驻留状态。 */
export async function fetchOllamaModels(
  signal?: AbortSignal,
): Promise<OllamaModelsResponse> {
  return fetchJson("/api/ollama/models", signal);
}

/** 功能：一键卸载常驻本地模型（llama-server Router / Ollama）以释放显存。 */
export async function unloadOllamaModel(model: string): Promise<{ ok: boolean; model: string; detail?: string }> {
  const response = await fetch("/api/ollama/models/unload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Unload failed: ${response.status}`);
  return response.json() as Promise<{ ok: boolean; model: string; detail?: string }>;
}

/** 功能：在 llama-server Router 模式下按需预热加载指定预设模型。 */
export async function loadOllamaModel(model: string): Promise<{ ok: boolean; model: string; detail?: string }> {
  const response = await fetch("/api/ollama/models/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(65_000),
  });
  if (!response.ok) throw new Error(`Load failed: ${response.status}`);
  return response.json() as Promise<{ ok: boolean; model: string; detail?: string }>;
}

/** 功能：触发 :11435 代理与 Ollama 上游的端到端探活测试。 */
export async function testOllamaProxy(): Promise<OllamaProxyTestResult> {
  const response = await fetch("/api/ollama/proxy-test", {
    method: "POST",
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw new Error(`Proxy test failed: ${response.status}`);
  return response.json() as Promise<OllamaProxyTestResult>;
}

/** 功能：获取最近的 llama.cpp 代理请求流水。 */
export async function fetchLlamaRequests(
  limit = 25,
  signal?: AbortSignal,
): Promise<OllamaRequestRecord[]> {
  return fetchJson(`/api/llama/requests?limit=${encodeURIComponent(String(limit))}`, signal);
}

/** 功能：获取 llama.cpp 代理监听地址与实时统计摘要。 */
export async function fetchLlamaProxyStatus(
  signal?: AbortSignal,
): Promise<OllamaProxyStatus> {
  return fetchJson("/api/llama/proxy-status", signal);
}

/** 功能：获取本机 llama-server 预设模型清单与驻留状态。 */
export async function fetchLlamaModels(
  signal?: AbortSignal,
): Promise<OllamaModelsResponse> {
  return fetchJson("/api/llama/models", signal);
}

/** 功能：卸载 llama-server Router 常驻模型以释放显存。 */
export async function unloadLlamaModel(model: string): Promise<{ ok: boolean; model: string; detail?: string }> {
  const response = await fetch("/api/llama/models/unload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Unload failed: ${response.status}`);
  return response.json() as Promise<{ ok: boolean; model: string; detail?: string }>;
}

/** 功能：在 llama-server Router 模式下按需预热加载指定预设模型。 */
export async function loadLlamaModel(model: string): Promise<{ ok: boolean; model: string; detail?: string }> {
  const response = await fetch("/api/llama/models/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(65_000),
  });
  if (!response.ok) throw new Error(`Load failed: ${response.status}`);
  return response.json() as Promise<{ ok: boolean; model: string; detail?: string }>;
}

/** 功能：获取当前加载 llama-server 模型的并发 Slots 与 KV Cache 状态。 */
export async function fetchLlamaSlots(
  signal?: AbortSignal,
): Promise<LlamaSlotsResponse> {
  return fetchJson("/api/llama/slots", signal);
}

/** 功能：触发 :11437 代理与 llama-server 上游的端到端探活测试。 */
export async function testLlamaProxy(): Promise<OllamaProxyTestResult> {
  const response = await fetch("/api/llama/proxy-test", {
    method: "POST",
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw new Error(`Proxy test failed: ${response.status}`);
  return response.json() as Promise<OllamaProxyTestResult>;
}

/** 功能：获取基于公开 API 单价的费用估算、缓存节省与本地替代节省。 */
export async function fetchCostAnalytics(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<CostAnalyticsResponse> {
  return fetchJson(`/api/analytics/cost?range=${encodeURIComponent(range)}`, signal);
}

/** 功能：读取本地定价配置与内置公开单价表。 */
export async function fetchPricingSettings(
  signal?: AbortSignal,
): Promise<PricingSettingsResponse> {
  return fetchJson("/api/settings/pricing", signal);
}

/** 功能：保存用户自定义汇率与本地参考单价到 data/pricing.json。 */
export async function savePricingSettings(
  config: PricingConfig,
): Promise<{ ok: boolean; config: PricingConfig }> {
  const response = await fetch("/api/settings/pricing", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw new Error(`Save pricing failed: ${response.status}`);
  return response.json() as Promise<{ ok: boolean; config: PricingConfig }>;
}

/** 功能：查询持续高负载/高温历史区间事件与未采集空档（gap）。 */
export async function fetchHistoryEvents(
  range: TimeRange,
  limit = 50,
  signal?: AbortSignal,
): Promise<HistoryEventsResponse> {
  return fetchJson(
    `/api/history/events?range=${encodeURIComponent(range)}&limit=${encodeURIComponent(String(limit))}`,
    signal,
  );
}

/** 功能：获取本机只读 MCP AI 访问开关、审计状态与客户端配置。 */
export async function fetchMcpSettings(signal?: AbortSignal): Promise<McpSettingsResponse> {
  return fetchJson("/api/settings/mcp", signal);
}

/** 功能：开启或关闭本机只读 MCP AI 访问。 */
export async function updateMcpSettings(enabled: boolean): Promise<McpSettingsResponse> {
  const response = await fetch("/api/settings/mcp", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw new Error(`Save MCP settings failed: ${response.status}`);
  return response.json() as Promise<McpSettingsResponse>;
}

/** 功能：纯只读获取本机实时进程排行（支持按应用合并、AI/开发进程筛选与搜索）。 */
export async function fetchHardwareProcesses(
  options: {
    sortBy?: ProcessSortKey;
    search?: string;
    groupByName?: boolean;
    aiOnly?: boolean;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<ProcessListResponse> {
  const params = new URLSearchParams();
  if (options.sortBy) params.set("sort_by", options.sortBy);
  if (options.search) params.set("search", options.search);
  if (options.groupByName) params.set("group_by_name", "true");
  if (options.aiOnly) params.set("ai_only", "true");
  if (options.limit) params.set("limit", String(options.limit));
  return fetchJson(`/api/hardware/processes?${params.toString()}`, signal);
}

/** 功能：纯只读深度检查单个 PID 的概况、打开文件、网络连接与线程明细。 */
export async function inspectHardwareProcess(
  pid: number,
  signal?: AbortSignal,
): Promise<ProcessInspectResponse> {
  return fetchJson(`/api/hardware/processes/${encodeURIComponent(String(pid))}/inspect`, signal);
}

export function realtimeUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws/realtime`;
}
