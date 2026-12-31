export interface ProviderSnapshot {
  provider: "ollama" | "codex" | string;
  online: boolean;
  model: string;
  status: "active" | "idle" | "offline" | "error" | string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  reasoning_tokens: number;
  tokens_per_second: number;
  last_tokens_per_second: number;
  context_used: number;
  context_size: number;
  sessions_today: number;
  completed_requests_today?: number;
  previous_day_tokens: number;
  tokens_7d?: number;
  tokens_30d?: number;
  range_usage?: Partial<Record<TimeRange, UsageBreakdown>>;
  live_output_tokens: number;
  inflight_requests: number;
  metric_precision: "exact" | "estimated" | string;
  detail: string | null;
}

export interface DiskVolumeInfo {
  mount: string;
  device: string;
  fstype: string;
  used_gb: number;
  total_gb: number;
  percent: number;
}

export interface HardwareSnapshot {
  cpu_name?: string;
  cpu_cores_physical?: number;
  cpu_cores_logical?: number;
  cpu_usage: number;
  cpu_kernel_usage?: number;
  cpu_per_core_usage?: number[];
  cpu_frequency_mhz: number;
  cpu_base_frequency_mhz?: number;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_available_gb?: number;
  ram_cached_gb?: number | null;
  ram_free_gb?: number | null;
  ram_committed_gb?: number | null;
  ram_commit_limit_gb?: number | null;
  gpu_available: boolean;
  gpu_name: string;
  gpu_usage: number;
  vram_used_gb: number;
  vram_total_gb: number;
  gpu_temperature_c: number | null;
  gpu_hotspot_c?: number | null;
  gpu_power_w: number | null;
  gpu_fan_percent: number | null;
  gpu_clock_mhz?: number | null;
  gpu_power_limit_w?: number | null;
  gpu_pcie_gen?: number | null;
  gpu_pcie_width?: number | null;
  gpu_pstate?: string | null;
  gpu_fan_state?: "spinning" | "stopped" | "no_fan" | string | null;
  gpu_throttle_reasons?: string[];
  gpu_throttle_seconds?: Record<string, number>;
  gpu_telemetry_source?: "nvml" | "nvidia-smi" | "adl" | "windows" | string | null;
  gpu_kind?: "discrete" | "integrated" | string | null;
  gpu_low_power?: boolean;
  disk_read_mb_s?: number;
  disk_write_mb_s?: number;
  disk_volumes?: DiskVolumeInfo[];
  net_recv_mb_s?: number;
  net_send_mb_s?: number;
  net_interface_name?: string;
  process_count?: number;
  thread_count?: number;
  handle_count?: number | null;
  uptime_seconds: number;
}

export interface HardwareLiveSample {
  timestamp: string;
  timeMs: number;
  cpu_usage: number;
  cpu_kernel_usage: number;
  cpu_per_core_usage: number[];
  ram_percent: number;
  ram_used_gb: number;
  disk_read_mb_s: number;
  disk_write_mb_s: number;
  net_recv_mb_s: number;
  net_send_mb_s: number;
  gpu_usage: number;
  vram_percent: number;
  gpu_temperature_c: number | null;
  gpu_power_w: number | null;
}

export interface TrendPoint {
  timestamp: string;
  ollama_tokens: number;
  llama_tokens?: number;
  codex_tokens: number;
  antigravity_tokens: number;
  claude_code_tokens?: number;
  opencode_tokens?: number;
  ollama_tokens_per_second: number;
  llama_tokens_per_second?: number;
  cpu_usage: number;
  cpu_kernel_usage?: number;
  gpu_usage: number;
  gpu_temperature_c?: number | null;
  ram_usage: number;
  vram_usage: number;
  disk_read_mb_s?: number;
  disk_write_mb_s?: number;
  net_recv_mb_s?: number;
  net_send_mb_s?: number;
}

export interface TokenVolumeBucket {
  timestamp: string;
  ollama_tokens: number;
  llama_tokens?: number;
  codex_tokens: number;
  antigravity_tokens: number;
  claude_code_tokens?: number;
  opencode_tokens?: number;
}

export interface TokenActivityPoint {
  timestamp: string;
  ollama_tokens: number;
  llama_tokens?: number;
  codex_tokens: number;
  antigravity_tokens: number;
  claude_code_tokens?: number;
  opencode_tokens?: number;
}

export interface SignalEvent {
  timestamp: string;
  source: string;
  event: string;
  detail: string;
  severity: "ok" | "warn" | "error" | string;
}

export interface OverviewSnapshot {
  timestamp: string;
  range_starts?: Partial<Record<TimeRange, string>>;
  mode: "live" | "demo" | string;
  ollama: ProviderSnapshot;
  llama?: ProviderSnapshot;
  codex: ProviderSnapshot;
  antigravity: ProviderSnapshot;
  claude_code?: ProviderSnapshot;
  opencode?: ProviderSnapshot;
  codex_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  antigravity_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  claude_code_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  token_overlap?: Partial<Record<TimeRange, number>>;
  hardware: HardwareSnapshot;
  history: TrendPoint[];
  recent_signals: SignalEvent[];
}

export interface RealtimeUpdate {
  type: "realtime_update";
  range_starts?: Partial<Record<TimeRange, string>>;
  timestamp: string;
  mode: "live" | "demo" | string;
  ollama: ProviderSnapshot;
  llama?: ProviderSnapshot;
  codex: ProviderSnapshot;
  antigravity: ProviderSnapshot;
  claude_code?: ProviderSnapshot;
  opencode?: ProviderSnapshot;
  codex_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  antigravity_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  claude_code_accounting?: Partial<Record<TimeRange, AccountingSummary>>;
  token_overlap?: Partial<Record<TimeRange, number>>;
  hardware: HardwareSnapshot;
  history_point: TrendPoint | null;
  history: [];
  recent_signals: SignalEvent[];
}

export type ConnectionState = "connecting" | "live" | "demo" | "offline";
export interface AccountingSummary { raw_tokens: number; accepted_tokens: number; duplicate_tokens: number; duplicate_events: number }
export interface UsageBreakdown {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  reasoning_tokens: number;
  interactions: number;
  exact_completions: number;
}
export type TimeRange = "24H" | "7D" | "30D";
export type DashboardView = "overview" | "ollama" | "llama" | "codex" | "antigravity" | "claude_code" | "opencode" | "hardware" | "operations";

export interface OllamaRequestRecord {
  timestamp: string;
  request_id: string;
  endpoint: string;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  tokens_per_second: number | null;
  status: string;
  http_status: number | null;
  metric_precision: string;
  error_type: string | null;
}

export interface OllamaProxyStatus {
  backend?: "llamacpp" | "ollama" | string;
  proxy_url: string;
  lan_url?: string | null;
  upstream_url: string;
  requests_today: number;
  total_tokens: number;
  tokens_7d: number;
  tokens_30d: number;
  last_request_at: string | null;
  inflight_requests: number;
  live_output_tokens: number;
  metric_precision: string;
}

export interface OllamaModelInfo {
  name: string;
  size_gb: number;
  parameter_size: string;
  quantization_level: string;
  family: string;
  modified_at: string | null;
  loaded: boolean;
  loading?: boolean;
  size_vram_gb: number;
  context_length: number;
  expires_at: string | null;
  can_unload?: boolean;
}

export interface OllamaModelsResponse {
  online: boolean;
  backend?: "llamacpp" | "ollama" | string;
  router_mode?: boolean;
  can_unload?: boolean;
  models: OllamaModelInfo[];
  loaded_count: number;
  total_size_gb: number;
  loaded_vram_gb: number;
  detail: string | null;
}

export interface OllamaProxyTestResult {
  ok: boolean;
  backend?: "llamacpp" | "ollama" | string;
  proxy_ok: boolean;
  upstream_ok: boolean;
  latency_ms: number;
  ollama_version: string | null;
  proxy_url: string;
  lan_url: string | null;
  upstream_url: string;
  detail: string | null;
}

export interface LlamaSlotInfo {
  id: number;
  n_ctx: number;
  is_processing: boolean;
  speculative: boolean;
  id_task: number;
  n_prompt_tokens: number;
  n_prompt_tokens_cache: number;
  n_prompt_tokens_processed: number;
  kv_used_pct: number;
  cache_hit_pct: number;
}

export interface LlamaSlotsResponse {
  online: boolean;
  model: string | null;
  total_slots: number;
  active_slots: number;
  slots: LlamaSlotInfo[];
  detail: string | null;
}

export interface ModelRate {
  input_per_m: number;
  cached_per_m: number;
  output_per_m: number;
  label: string;
}

export interface PricingConfig {
  usd_to_cny: number;
  local_reference: ModelRate;
  overrides: Record<string, ModelRate>;
}

export interface PricingSettingsResponse {
  config: PricingConfig;
  defaults: Array<ModelRate & { pattern: string }>;
}

export interface CostProviderBreakdown {
  provider: string;
  api_equivalent_usd: number;
  cache_saved_usd: number;
  local_saved_usd: number;
  tokens: number;
}

export interface CostAnalyticsResponse {
  range: TimeRange;
  updated_at: string;
  is_estimate: boolean;
  usd_to_cny: number;
  summary: {
    api_equivalent_usd: number;
    cache_saved_usd: number;
    local_saved_usd: number;
    total_saved_usd: number;
    uncached_equivalent_usd: number;
  };
  providers: CostProviderBreakdown[];
  models: Array<{
    provider: string;
    model: string;
    runtime_kind: "cloud" | "local";
    tokens: number;
    api_equivalent_usd: number;
    cache_saved_usd: number;
    local_saved_usd: number;
    matched_rule: string;
    rate: ModelRate;
  }>;
  local_reference: ModelRate;
}

export interface HistoryEventTop {
  provider: string;
  label: string;
  tokens: number;
}

export interface HistoryResourceEvent {
  kind: "cpu" | "gpu" | "gpu_temp" | "ram" | "vram";
  from: string;
  to: string;
  duration_seconds: number;
  peak: number;
  peak_at: string;
  threshold: number;
  unit: "%" | "°C" | string;
  top: HistoryEventTop | null;
}

export interface HistoryGapEvent {
  kind: "gap";
  from: string;
  to: string;
  duration_seconds: number;
}

export type HistoryEvent = HistoryResourceEvent | HistoryGapEvent;

export interface HistoryEventsResponse {
  range: TimeRange;
  generated_at: string;
  gap_threshold_seconds: number;
  events: HistoryEvent[];
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpSettingsResponse {
  enabled: boolean;
  last_access_at: string | null;
  last_client: string | null;
  last_tool: string | null;
  calls_since_start: number;
  server_name: string;
  command: string;
  args: string[];
  config_json: string;
  agent_prompt: string;
  tools: McpToolInfo[];
}

export type ProcessSortKey = "cpu" | "memory" | "disk_read" | "disk_write" | "threads" | "name" | "pid";

export interface ProcessListItem {
  pid: number;
  ppid: number;
  name: string;
  username: string;
  status: string;
  cpu_percent: number;
  memory_mb: number;
  memory_percent: number;
  disk_read_kb_s: number;
  disk_write_kb_s: number;
  num_threads: number;
  num_handles: number | null;
  uptime_seconds: number;
  process_count: number;
  pids: number[];
  ai_tag: string | null;
}

export interface ProcessListResponse {
  timestamp: string;
  grouped: boolean;
  total_processes: number;
  total_threads: number;
  matched_count: number;
  items: ProcessListItem[];
}

export interface ProcessInspectSection<T> {
  items: T[];
  total: number;
  truncated: boolean;
  access_denied: boolean;
}

export interface ProcessInspectResponse {
  timestamp: string;
  readonly: true;
  basic: {
    pid: number;
    ppid: number;
    parent_name: string;
    name: string;
    exe: string;
    cwd: string;
    cmdline_preview: string;
    status: string;
    username: string;
    nice: number | null;
    create_time: string;
    uptime_seconds: number;
    cpu_percent: number;
    memory_rss_mb: number;
    memory_vms_mb: number;
    memory_percent: number;
    io_read_mb: number | null;
    io_write_mb: number | null;
    num_threads: number;
    num_handles: number | null;
    children_count: number;
    children: Array<{ pid: number; name: string; memory_mb: number }>;
    ai_tag: string | null;
    access_limited: boolean;
    is_self: boolean;
  };
  open_files: ProcessInspectSection<{ path: string; fd: number }>;
  connections: ProcessInspectSection<{
    fd: number;
    family: string;
    type: string;
    laddr: string;
    raddr: string;
    status: string;
  }>;
  threads: ProcessInspectSection<{
    id: number;
    user_time: number;
    system_time: number;
    total_time: number;
  }>;
}



