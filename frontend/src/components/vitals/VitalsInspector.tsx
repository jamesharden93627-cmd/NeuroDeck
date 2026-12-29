import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCodexAnalytics } from "../../hooks/useCodexAnalytics";
import type { DashboardView, OverviewSnapshot, TimeRange, TokenActivityPoint, TrendPoint } from "../../types/dashboard";
import { formatCompact, formatDuration, formatPercent } from "../../utils/format";
import { buildGapAwarePaths, findNearestTimePoint, maxGapMsForRange } from "../../utils/historyGaps";
import { getRangeTokenTotal, getRangeUsage } from "../../utils/tokens";
import { AntigravityIcon, ClaudeIcon, CodeIcon, HardwareIcon, ModelIcon, OpenCodeIcon } from "../icons/Icons";

interface VitalsInspectorProps {
  selectedKey: "antigravity" | "codex" | "ollama" | "llama" | "claude_code" | "opencode" | "gpu" | "host" | "volume" | string;
  snapshot: OverviewSnapshot;
  range: TimeRange;
  history: TrendPoint[];
  tokenActivity?: TokenActivityPoint[];
  onNavigate: (view: DashboardView) => void;
}

interface SegmentSlice {
  label: string;
  amount: number;
  formattedAmount: string;
  percent: number;
  color: string;
}

function formatRelativeTime(timestamp: string, isZh: boolean): string {
  try {
    const diff = (Date.now() - new Date(timestamp).getTime()) / 1000;
    if (diff < 5) return isZh ? "刚刚" : "Just now";
    if (diff < 60) return isZh ? `${Math.floor(diff)}秒前` : `${Math.floor(diff)}s ago`;
    if (diff < 3600) return isZh ? `${Math.floor(diff / 60)}分钟前` : `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return isZh ? `${Math.floor(diff / 3600)}小时前` : `${Math.floor(diff / 3600)}h ago`;
    return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return timestamp;
  }
}

export function VitalsInspector({
  selectedKey,
  snapshot,
  range,
  history,
  onNavigate,
}: VitalsInspectorProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const chartGradId = useId().replace(/:/g, "_");

  // 轮询查询 Codex 详细会话数据（用于 Codex 检视）
  const { data: codexData } = useCodexAnalytics(range);

  // 波形图悬停交互状态
  const chartSvgRef = useRef<SVGSVGElement | null>(null);
  const [hoverChartIndex, setHoverChartIndex] = useState<number | null>(null);

  // 根据选中的 key 提取当前检视对象的元数据与度量
  let title: string;
  let subtitle: string;
  let icon: React.ReactNode;
  let tintColor: string;
  let targetView: DashboardView = "overview";
  let targetAction: string;

  interface StatTile {
    label: string;
    value: string;
    sub: string;
  }
  let stats: [StatTile, StatTile, StatTile, StatTile];
  let breakdownTitle = isZh ? "Token 构成分布" : "Token Breakdown";
  let breakdownTotalStr: string;
  let slices: SegmentSlice[];
  let waveformValues: number[];

  // 会话与流水数据
  let sessionHeadTitle: string;
  let sessionCountStr = "";

  if (selectedKey === "antigravity") {
    tintColor = "var(--v-amber)";
    targetView = "antigravity";
    const ag = snapshot.antigravity;
    const total = getRangeTokenTotal(ag, range);
    const usage = getRangeUsage(ag, range);
    const isOnline = ag.online;

    title = isZh ? "Google Antigravity" : "Google Antigravity";
    subtitle = `${ag.model || "M35"} · ${isOnline ? (isZh ? "活跃监控中" : "Active") : (isZh ? "待命" : "Idle")}`;
    icon = <AntigravityIcon style={{ color: "#f59e0b" }} />;
    targetAction = isZh ? "进入 Antigravity 详情" : "View Antigravity Details";
    sessionHeadTitle = isZh ? "近期推理流水记录" : "Recent Inference Stream";

    const cacheHitRate = ((usage.cached_tokens / Math.max(1, usage.input_tokens + usage.cached_tokens)) * 100).toFixed(1);
    stats = [
      {
        label: isZh ? `${range} 全量模型吞吐` : `${range} Total Throughput`,
        value: formatCompact(total),
        sub: isZh ? "含上下文缓存吞吐" : "Full context throughput",
      },
      {
        label: isZh ? "新输入 Token" : "New Input Tokens",
        value: formatCompact(usage.input_tokens),
        sub: isZh ? "未缓存新增 Prompt" : "Uncached prompt delta",
      },
      {
        label: isZh ? "生成输出 Token" : "Generated Output",
        value: formatCompact(usage.output_tokens),
        sub: isZh ? "代码与思考推理" : "Generated code & text",
      },
      {
        label: isZh ? "上下文缓存命中" : "Cached Context",
        value: formatCompact(usage.cached_tokens),
        sub: isZh ? `缓存命中率 ${cacheHitRate}%` : `${cacheHitRate}% cache hit rate`,
      },
    ];

    const inputTotal = usage.input_tokens + usage.output_tokens + usage.cached_tokens || 1;
    breakdownTotalStr = `${formatCompact(total)} Tokens`;
    slices = [
      {
        label: isZh ? "新输入 Token" : "New Input Tokens",
        amount: usage.input_tokens,
        formattedAmount: usage.input_tokens.toLocaleString(),
        percent: Math.round((usage.input_tokens / inputTotal) * 100),
        color: "#3b82f6",
      },
      {
        label: isZh ? "生成输出 Token" : "Generated Output",
        amount: usage.output_tokens,
        formattedAmount: usage.output_tokens.toLocaleString(),
        percent: Math.round((usage.output_tokens / inputTotal) * 100),
        color: "#22c55e",
      },
      {
        label: isZh ? "缓存读取 Token" : "Cached Tokens",
        amount: usage.cached_tokens,
        formattedAmount: usage.cached_tokens.toLocaleString(),
        percent: Math.round((usage.cached_tokens / inputTotal) * 100),
        color: "#a855f7",
      },
    ];

    waveformValues = history.map((p) => p.antigravity_tokens ?? 0);
  } else if (selectedKey === "codex") {
    tintColor = "var(--v-purple)";
    targetView = "codex";
    const codex = snapshot.codex;
    const total = getRangeTokenTotal(codex, range);
    const usage = getRangeUsage(codex, range);

    title = isZh ? "OpenAI Codex CLI" : "OpenAI Codex CLI";
    subtitle = `${codex.model || "gpt-4o"} · ${codex.online ? (isZh ? "活跃" : "Active") : (isZh ? "待命" : "Idle")}`;
    icon = <CodeIcon style={{ color: "#a855f7" }} />;
    targetAction = isZh ? "进入 Codex 详情" : "View Codex Details";
    sessionHeadTitle = isZh ? "活跃会话贡献排行" : "Top Active Sessions";
    sessionCountStr = codexData?.sessions ? `${codexData.sessions.length} sessions` : "";

    stats = [
      {
        label: isZh ? `${range} 累计 Token` : `${range} Total Tokens`,
        value: formatCompact(total),
        sub: isZh ? "自然日去重账本" : "Deduplicated ledger",
      },
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        value: formatCompact(usage.input_tokens),
        sub: isZh ? "Prompt 提示词" : "Prompt tokens",
      },
      {
        label: isZh ? "输出 Token" : "Output Tokens",
        value: formatCompact(usage.output_tokens),
        sub: isZh ? "补全与回答" : "Completions",
      },
      {
        label: isZh ? "缓存命中 Token" : "Cached Tokens",
        value: formatCompact(usage.cached_tokens),
        sub: isZh ? `会话次数: ${usage.interactions}` : `${usage.interactions} sessions`,
      },
    ];

    const inputTotal = usage.input_tokens + usage.output_tokens + usage.cached_tokens || 1;
    breakdownTotalStr = `${formatCompact(total)} Tokens`;
    slices = [
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        amount: usage.input_tokens,
        formattedAmount: usage.input_tokens.toLocaleString(),
        percent: Math.round((usage.input_tokens / inputTotal) * 100),
        color: "#3b82f6",
      },
      {
        label: isZh ? "输出 Token" : "Output Tokens",
        amount: usage.output_tokens,
        formattedAmount: usage.output_tokens.toLocaleString(),
        percent: Math.round((usage.output_tokens / inputTotal) * 100),
        color: "#22c55e",
      },
      {
        label: isZh ? "缓存命中 Token" : "Cached Tokens",
        amount: usage.cached_tokens,
        formattedAmount: usage.cached_tokens.toLocaleString(),
        percent: Math.round((usage.cached_tokens / inputTotal) * 100),
        color: "#a855f7",
      },
    ];

    waveformValues = history.map((p) => p.codex_tokens ?? 0);
  } else if (selectedKey === "claude_code") {
    tintColor = "var(--v-coral)";
    targetView = "claude_code";
    const cc = snapshot.claude_code;
    const total = cc ? getRangeTokenTotal(cc, range) : 0;
    const usage = cc
      ? getRangeUsage(cc, range)
      : { total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, interactions: 0, exact_completions: 0 };
    const isLocal = Boolean(cc?.detail?.toLowerCase().includes("local") || (cc?.model && cc.model.includes(":")));

    title = "Claude Code";
    subtitle = `${cc?.model || "Claude Code"} · ${isLocal ? (isZh ? "本地模型" : "Local Model") : isZh ? "云端模型" : "Cloud Model"}`;
    icon = <ClaudeIcon style={{ color: "#fb7185" }} />;
    targetAction = isZh ? "进入 Claude Code 详情" : "View Claude Code Details";
    sessionHeadTitle = isZh ? "Claude Code 活动" : "Claude Code Activity";

    stats = [
      {
        label: isZh ? `${range} 累计 Token` : `${range} Total Tokens`,
        value: formatCompact(total),
        sub: isZh ? "云端与本地统一账本" : "Cloud + local ledger",
      },
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        value: formatCompact(usage.input_tokens),
        sub: isZh ? "Prompt 提示词" : "Prompt tokens",
      },
      {
        label: isZh ? "输出 Token" : "Output Tokens",
        value: formatCompact(usage.output_tokens),
        sub: isZh ? "代码与回复生成" : "Generated output",
      },
      {
        label: isZh ? "缓存 Token" : "Cached Tokens",
        value: formatCompact(usage.cached_tokens),
        sub: isZh ? `会话数: ${usage.interactions}` : `${usage.interactions} sessions`,
      },
    ];

    const sum = usage.input_tokens + usage.output_tokens + usage.cached_tokens || 1;
    breakdownTotalStr = `${formatCompact(total)} Tokens`;
    slices = [
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        amount: usage.input_tokens,
        formattedAmount: usage.input_tokens.toLocaleString(),
        percent: Math.round((usage.input_tokens / sum) * 100),
        color: "#3b82f6",
      },
      {
        label: isZh ? "输出 Token" : "Output Tokens",
        amount: usage.output_tokens,
        formattedAmount: usage.output_tokens.toLocaleString(),
        percent: Math.round((usage.output_tokens / sum) * 100),
        color: "#fb7185",
      },
      {
        label: isZh ? "缓存 Token" : "Cached Tokens",
        amount: usage.cached_tokens,
        formattedAmount: usage.cached_tokens.toLocaleString(),
        percent: Math.round((usage.cached_tokens / sum) * 100),
        color: "#a855f7",
      },
    ];

    waveformValues = history.map((p) => p.claude_code_tokens ?? 0);
  } else if (selectedKey === "opencode") {
    tintColor = "#38bdf8";
    targetView = "opencode";
    const oc = snapshot.opencode;
    const total = oc ? getRangeTokenTotal(oc, range) : 0;
    const usage = oc
      ? getRangeUsage(oc, range)
      : { total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, interactions: 0, exact_completions: 0 };
    const isLocal = Boolean(oc?.detail?.toLowerCase().includes("local"));

    title = "OpenCode";
    subtitle = `${oc?.model || "OpenCode"} · ${oc?.online ? (isLocal ? (isZh ? "本地模型" : "Local Model") : (isZh ? "云端模型" : "Cloud Model")) : (isZh ? "未检测到账本" : "Offline")}`;
    icon = <OpenCodeIcon style={{ color: "#38bdf8" }} />;
    targetAction = isZh ? "进入 OpenCode 账本" : "View OpenCode Ledger";
    sessionHeadTitle = isZh ? "近期 OpenCode 活动" : "Recent OpenCode Activity";

    const cacheHitRate = ((usage.cached_tokens / Math.max(1, usage.input_tokens + usage.cached_tokens)) * 100).toFixed(1);
    stats = [
      {
        label: isZh ? `${range} 累计 Token` : `${range} Total Tokens`,
        value: formatCompact(total),
        sub: isZh ? `${usage.exact_completions} 次回复 · ${usage.interactions} 会话` : `${usage.exact_completions} turns · ${usage.interactions} sess`,
      },
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        value: formatCompact(usage.input_tokens),
        sub: isZh ? "新增 Prompt 输入" : "Uncached prompt input",
      },
      {
        label: isZh ? "生成输出 Token" : "Output Tokens",
        value: formatCompact(usage.output_tokens),
        sub:
          oc && oc.last_tokens_per_second > 0
            ? isZh
              ? `上次速率 ${oc.last_tokens_per_second.toFixed(1)} T/s`
              : `Last ${oc.last_tokens_per_second.toFixed(1)} T/s`
            : isZh
              ? "代码与回复输出"
              : "Generated output",
      },
      {
        label: isZh ? "缓存读取 Token" : "Cached Tokens",
        value: formatCompact(usage.cached_tokens),
        sub: isZh ? `缓存命中率 ${cacheHitRate}%` : `${cacheHitRate}% cache hit`,
      },
    ];

    const sum = usage.input_tokens + usage.output_tokens + usage.cached_tokens || 1;
    breakdownTitle = isZh ? "Token 构成分布" : "Token Breakdown";
    breakdownTotalStr = `${formatCompact(total)} Tokens`;
    slices = [
      {
        label: isZh ? "输入 Token" : "Input Tokens",
        amount: usage.input_tokens,
        formattedAmount: usage.input_tokens.toLocaleString(),
        percent: Math.round((usage.input_tokens / sum) * 100),
        color: "#3b82f6",
      },
      {
        label: isZh ? "生成输出" : "Output Tokens",
        amount: usage.output_tokens,
        formattedAmount: usage.output_tokens.toLocaleString(),
        percent: Math.round((usage.output_tokens / sum) * 100),
        color: "#38bdf8",
      },
      {
        label: isZh ? "缓存读取" : "Cached Tokens",
        amount: usage.cached_tokens,
        formattedAmount: usage.cached_tokens.toLocaleString(),
        percent: Math.round((usage.cached_tokens / sum) * 100),
        color: "#a855f7",
      },
    ];
    waveformValues = history.map((p) => p.opencode_tokens ?? 0);
  } else if (selectedKey === "ollama") {
    tintColor = "var(--v-cyan)";
    targetView = "ollama";
    const ol = snapshot.ollama;
    const total = getRangeTokenTotal(ol, range);
    const usage = getRangeUsage(ol, range);
    const isLive = ol.tokens_per_second > 0 || ol.inflight_requests > 0;

    title = isZh ? "Ollama 本地推理引擎" : "Ollama Local Engine";
    subtitle = `${ol.model || (isZh ? "本地模型" : "Local Model")} · ${ol.online ? (isLive ? (isZh ? "推理中" : "Streaming") : (isZh ? "在线待命" : "Ready")) : (isZh ? "未启动" : "Offline")}`;
    icon = <ModelIcon style={{ color: "#06b6d4" }} />;
    targetAction = isZh ? "进入 Ollama 驾驶舱" : "Open Ollama Cockpit";
    sessionHeadTitle = isZh ? "推理服务活动" : "Inference Activity";

    stats = [
      {
        label: isZh ? `${range} 累计 Token` : `${range} Total Tokens`,
        value: formatCompact(total),
        sub: isZh
          ? `输入 ${formatCompact(usage.input_tokens)} · 输出 ${formatCompact(usage.output_tokens)}`
          : `In ${formatCompact(usage.input_tokens)} · Out ${formatCompact(usage.output_tokens)}`,
      },
      {
        label: isZh ? "实时生成速度" : "Live Speed",
        value: isLive
          ? `${ol.metric_precision === "estimated" ? "~" : ""}${ol.tokens_per_second.toFixed(1)} T/s`
          : isZh
            ? "空闲待命"
            : "Idle",
        sub:
          ol.last_tokens_per_second > 0
            ? isZh
              ? `上次 ${ol.last_tokens_per_second.toFixed(1)} T/s`
              : `Last ${ol.last_tokens_per_second.toFixed(1)} T/s`
            : isZh
              ? "代理端口 :11435"
              : "Proxy :11435",
      },
      {
        label: isZh ? "上下文窗口占用" : "Context Usage",
        value: ol.context_size > 0 ? `${formatPercent(ol.context_used, ol.context_size).toFixed(0)}%` : "—",
        sub: ol.context_size > 0 ? `${ol.context_used.toLocaleString()} / ${ol.context_size.toLocaleString()}` : isZh ? "未加载上下文" : "No active context",
      },
      {
        label: isZh ? `${range} 代理请求` : `${range} Requests`,
        value: String(usage.interactions),
        sub:
          ol.inflight_requests > 0
            ? isZh
              ? `进行中: ${ol.inflight_requests}`
              : `${ol.inflight_requests} in-flight`
            : isZh
              ? `精确计量: ${usage.exact_completions}`
              : `Exact: ${usage.exact_completions}`,
      },
    ];

    const tokenBreakdownSum = usage.input_tokens + usage.output_tokens;
    if (tokenBreakdownSum > 0) {
      breakdownTitle = isZh ? `${range} Token 构成分布` : `${range} Token Breakdown`;
      breakdownTotalStr = `${formatCompact(total)} Tokens`;
      slices = [
        {
          label: isZh ? "输入 Token" : "Input Tokens",
          amount: usage.input_tokens,
          formattedAmount: usage.input_tokens.toLocaleString(),
          percent: Math.round((usage.input_tokens / tokenBreakdownSum) * 100),
          color: "#3b82f6",
        },
        {
          label: isZh ? "输出 Token" : "Output Tokens",
          amount: usage.output_tokens,
          formattedAmount: usage.output_tokens.toLocaleString(),
          percent: Math.round((usage.output_tokens / tokenBreakdownSum) * 100),
          color: "#06b6d4",
        },
      ];
    } else {
      const ctxUsed = ol.context_used;
      const ctxRemaining = Math.max(0, ol.context_size - ol.context_used);
      const ctxTotal = ol.context_size || 1;
      breakdownTitle = isZh ? "上下文窗口分布" : "Context Window Breakdown";
      breakdownTotalStr = `${ol.context_size.toLocaleString()} Tokens`;
      slices = [
        {
          label: isZh ? "已占用上下文" : "Used Context",
          amount: ctxUsed,
          formattedAmount: ctxUsed.toLocaleString(),
          percent: Math.round((ctxUsed / ctxTotal) * 100),
          color: "#06b6d4",
        },
        {
          label: isZh ? "可用上下文余量" : "Available Space",
          amount: ctxRemaining,
          formattedAmount: ctxRemaining.toLocaleString(),
          percent: Math.round((ctxRemaining / ctxTotal) * 100),
          color: "#2a2b34",
        },
      ];
    }

    waveformValues = history.map((p) => p.ollama_tokens ?? 0);
  } else if (selectedKey === "llama") {
    tintColor = "#10b981";
    targetView = "llama";
    const llama = snapshot.llama ?? snapshot.ollama;
    const total = getRangeTokenTotal(llama, range);
    const usage = getRangeUsage(llama, range);
    const isLive = llama.tokens_per_second > 0 || llama.inflight_requests > 0;

    title = isZh ? "llama.cpp 本地推理引擎" : "llama.cpp Local Engine";
    subtitle = `${llama.model || (isZh ? "llama-server 模型" : "llama-server Model")} · ${llama.online ? (isLive ? (isZh ? "推理中" : "Streaming") : (isZh ? "在线待命" : "Ready")) : (isZh ? "未启动" : "Offline")}`;
    icon = <ModelIcon style={{ color: "#10b981" }} />;
    targetAction = isZh ? "进入 llama.cpp 驾驶舱" : "Open llama.cpp Cockpit";
    sessionHeadTitle = isZh ? "推理服务活动" : "Inference Activity";

    stats = [
      {
        label: isZh ? `${range} 累计 Token` : `${range} Total Tokens`,
        value: formatCompact(total),
        sub: isZh
          ? `输入 ${formatCompact(usage.input_tokens)} · 输出 ${formatCompact(usage.output_tokens)}`
          : `In ${formatCompact(usage.input_tokens)} · Out ${formatCompact(usage.output_tokens)}`,
      },
      {
        label: isZh ? "实时生成速度" : "Live Speed",
        value: isLive
          ? `${llama.metric_precision === "estimated" ? "~" : ""}${llama.tokens_per_second.toFixed(1)} T/s`
          : isZh
            ? "空闲待命"
            : "Idle",
        sub:
          llama.last_tokens_per_second > 0
            ? isZh
              ? `上次 ${llama.last_tokens_per_second.toFixed(1)} T/s`
              : `Last ${llama.last_tokens_per_second.toFixed(1)} T/s`
            : isZh
              ? "代理端口 :11437"
              : "Proxy :11437",
      },
      {
        label: isZh ? "上下文窗口占用" : "Context Usage",
        value: llama.context_size > 0 ? `${formatPercent(llama.context_used, llama.context_size).toFixed(0)}%` : "—",
        sub: llama.context_size > 0 ? `${llama.context_used.toLocaleString()} / ${llama.context_size.toLocaleString()}` : isZh ? "未加载上下文" : "No active context",
      },
      {
        label: isZh ? `${range} 代理请求` : `${range} Requests`,
        value: String(usage.interactions),
        sub:
          llama.inflight_requests > 0
            ? isZh
              ? `进行中: ${llama.inflight_requests}`
              : `${llama.inflight_requests} in-flight`
            : isZh
              ? `精确计量: ${usage.exact_completions}`
              : `Exact: ${usage.exact_completions}`,
      },
    ];

    const tokenBreakdownSum = usage.input_tokens + usage.output_tokens;
    if (tokenBreakdownSum > 0) {
      breakdownTitle = isZh ? `${range} Token 构成分布` : `${range} Token Breakdown`;
      breakdownTotalStr = `${formatCompact(total)} Tokens`;
      slices = [
        {
          label: isZh ? "输入 Token" : "Input Tokens",
          amount: usage.input_tokens,
          formattedAmount: usage.input_tokens.toLocaleString(),
          percent: Math.round((usage.input_tokens / tokenBreakdownSum) * 100),
          color: "#3b82f6",
        },
        {
          label: isZh ? "输出 Token" : "Output Tokens",
          amount: usage.output_tokens,
          formattedAmount: usage.output_tokens.toLocaleString(),
          percent: Math.round((usage.output_tokens / tokenBreakdownSum) * 100),
          color: "#10b981",
        },
      ];
    } else {
      const ctxUsed = llama.context_used;
      const ctxRemaining = Math.max(0, llama.context_size - llama.context_used);
      const ctxTotal = llama.context_size || 1;
      breakdownTitle = isZh ? "上下文窗口分布" : "Context Window Breakdown";
      breakdownTotalStr = `${llama.context_size.toLocaleString()} Tokens`;
      slices = [
        {
          label: isZh ? "已占用上下文" : "Used Context",
          amount: ctxUsed,
          formattedAmount: ctxUsed.toLocaleString(),
          percent: Math.round((ctxUsed / ctxTotal) * 100),
          color: "#10b981",
        },
        {
          label: isZh ? "可用上下文余量" : "Available Space",
          amount: ctxRemaining,
          formattedAmount: ctxRemaining.toLocaleString(),
          percent: Math.round((ctxRemaining / ctxTotal) * 100),
          color: "#2a2b34",
        },
      ];
    }

    waveformValues = history.map((p) => p.llama_tokens ?? 0);
  } else if (selectedKey === "gpu") {
    tintColor = "var(--v-pink)";
    targetView = "hardware";
    const hw = snapshot.hardware;

    title = isZh ? "GPU 硬件加速单元" : "GPU Hardware Acceleration";
    subtitle = `${hw.gpu_name || "NVIDIA GPU"} · ${hw.gpu_available ? (isZh ? "已就绪" : "Ready") : (isZh ? "未检测到" : "Not Found")}`;
    icon = <HardwareIcon style={{ color: "#ec4899" }} />;
    targetAction = isZh ? "进入硬件遥测" : "Hardware Telemetry";
    sessionHeadTitle = isZh ? "加速架构与传感器" : "Architecture & Telemetry";

    const powerText =
      hw.gpu_power_w !== null
        ? hw.gpu_power_limit_w != null && hw.gpu_power_limit_w > 0
          ? `${hw.gpu_power_w.toFixed(0)} / ${hw.gpu_power_limit_w.toFixed(0)} W`
          : `${hw.gpu_power_w} W`
        : "N/A";
    const fanText =
      hw.gpu_fan_state === "no_fan"
        ? isZh ? "无风扇" : "No Fan"
        : hw.gpu_fan_percent !== null
          ? hw.gpu_fan_state === "stopped" || hw.gpu_fan_percent === 0
            ? isZh ? "风扇 0% · 停转" : "Fan 0% · Stopped"
            : isZh ? `风扇 ${hw.gpu_fan_percent.toFixed(0)}%` : `Fan ${hw.gpu_fan_percent.toFixed(0)}%`
          : "";
    const pcieText =
      hw.gpu_pcie_gen && hw.gpu_pcie_width ? `PCIe Gen${hw.gpu_pcie_gen}×${hw.gpu_pcie_width}` : "";
    const powerSub = [
      hw.gpu_clock_mhz != null && hw.gpu_clock_mhz > 0 ? `${hw.gpu_clock_mhz.toFixed(0)} MHz` : "",
      hw.gpu_pstate ?? "",
      fanText,
      pcieText,
    ]
      .filter(Boolean)
      .join(" · ");
    const throttleList = hw.gpu_throttle_reasons ?? [];

    stats = [
      {
        label: isZh ? "GPU 核心负载" : "GPU Core Load",
        value: `${hw.gpu_usage}%`,
        sub:
          throttleList.length > 0
            ? isZh
              ? `降频: ${throttleList.join(", ")}`
              : `Throttled: ${throttleList.join(", ")}`
            : hw.gpu_low_power
              ? isZh ? "低功耗退避中" : "Low-power backoff"
              : hw.gpu_telemetry_source
                ? `${isZh ? "采集源" : "Source"}: ${hw.gpu_telemetry_source.toUpperCase()}`
                : isZh ? "实时算力占用" : "Compute load",
      },
      {
        label: isZh ? "显存使用率 (VRAM)" : "VRAM Allocation",
        value: `${hw.vram_used_gb.toFixed(1)} GB`,
        sub: `${isZh ? "总量" : "Total"}: ${hw.vram_total_gb.toFixed(1)} GB`,
      },
      {
        label: isZh ? "核心工作温度" : "GPU Temperature",
        value: hw.gpu_temperature_c !== null ? `${hw.gpu_temperature_c}°C` : "N/A",
        sub:
          hw.gpu_hotspot_c != null
            ? isZh
              ? `热点 ${hw.gpu_hotspot_c}°C`
              : `Hotspot ${hw.gpu_hotspot_c}°C`
            : isZh
              ? "散热传感器"
              : "Thermal sensor",
      },
      {
        label: isZh ? "实时运行功耗" : "Power Draw",
        value: powerText,
        sub: powerSub || (isZh ? "板载功耗传感器" : "Board power draw"),
      },
    ];

    const vramUsed = hw.vram_used_gb;
    const vramFree = Math.max(0, hw.vram_total_gb - hw.vram_used_gb);
    const vramTotal = hw.vram_total_gb || 1;
    breakdownTitle = isZh ? "显存分配构成" : "VRAM Allocation Breakdown";
    breakdownTotalStr = `${hw.vram_total_gb.toFixed(1)} GB`;
    slices = [
      {
        label: isZh ? "模型推理占用" : "Model VRAM Used",
        amount: vramUsed,
        formattedAmount: `${vramUsed.toFixed(1)} GB`,
        percent: Math.round((vramUsed / vramTotal) * 100),
        color: "#ec4899",
      },
      {
        label: isZh ? "可用空闲显存" : "Free VRAM",
        amount: vramFree,
        formattedAmount: `${vramFree.toFixed(1)} GB`,
        percent: Math.round((vramFree / vramTotal) * 100),
        color: "#2a2b34",
      },
    ];

    waveformValues = history.map((p) => p.gpu_usage ?? 0);
  } else if (selectedKey === "host") {
    tintColor = "var(--v-green)";
    targetView = "hardware";
    const hw = snapshot.hardware;
    const ramPct = Math.round(formatPercent(hw.ram_used_gb, hw.ram_total_gb));
    const coresLabel =
      hw.cpu_cores_physical && hw.cpu_cores_logical
        ? `${hw.cpu_cores_physical}C/${hw.cpu_cores_logical}T · `
        : "";

    title = isZh ? "主机算力与内存概览" : "Host Compute & Memory";
    subtitle = `${hw.cpu_name || `${hw.cpu_frequency_mhz} MHz`} · ${coresLabel}${formatDuration(hw.uptime_seconds, isZh ? "zh" : "en")}`;
    icon = <HardwareIcon style={{ color: "#22c55e" }} />;
    targetAction = isZh ? "进入硬件遥测" : "Hardware Telemetry";
    sessionHeadTitle = isZh ? "主机物理资源拓扑" : "Physical Resource Topology";

    stats = [
      {
        label: isZh ? "CPU 总体负载" : "CPU Utilization",
        value: `${hw.cpu_usage.toFixed(1)}%`,
        sub: hw.cpu_frequency_mhz > 0 ? `${hw.cpu_frequency_mhz.toFixed(0)} MHz` : isZh ? "全部逻辑核心" : "All logical cores",
      },
      {
        label: isZh ? "GPU 核心负载" : "GPU Utilization",
        value: hw.gpu_available ? `${hw.gpu_usage.toFixed(0)}%` : "—",
        sub: hw.gpu_available ? `${hw.vram_used_gb.toFixed(1)} / ${hw.vram_total_gb.toFixed(1)} GB VRAM` : isZh ? "未检测到显卡" : "No GPU",
      },
      {
        label: isZh ? "物理内存占用" : "RAM Usage",
        value: `${hw.ram_used_gb.toFixed(1)} GB`,
        sub: `${ramPct}% · ${isZh ? "总计" : "Total"} ${hw.ram_total_gb.toFixed(0)} GB`,
      },
      {
        label: isZh ? "系统运行时长" : "System Uptime",
        value: formatDuration(hw.uptime_seconds, isZh ? "zh" : "en"),
        sub: coresLabel ? `${hw.cpu_cores_physical} 核 ${hw.cpu_cores_logical} 线程` : isZh ? "主机持续运行" : "Continuous uptime",
      },
    ];

    const ramUsed = hw.ram_used_gb;
    const ramFree = Math.max(0, hw.ram_total_gb - hw.ram_used_gb);
    const ramTotal = hw.ram_total_gb || 1;
    breakdownTitle = isZh ? "主机内存分配构成" : "Host Memory Allocation";
    breakdownTotalStr = `${hw.ram_total_gb.toFixed(1)} GB`;
    slices = [
      {
        label: isZh ? "系统与应用已用" : "Used RAM",
        amount: ramUsed,
        formattedAmount: `${ramUsed.toFixed(1)} GB`,
        percent: Math.round((ramUsed / ramTotal) * 100),
        color: "#22c55e",
      },
      {
        label: isZh ? "空闲物理内存" : "Free RAM",
        amount: ramFree,
        formattedAmount: `${ramFree.toFixed(1)} GB`,
        percent: Math.round((ramFree / ramTotal) * 100),
        color: "#2a2b34",
      },
    ];

    waveformValues = history.map((p) => p.cpu_usage ?? 0);
  } else {
    // volume mode
    tintColor = "var(--v-blue)";
    targetView = "operations";
    const olTotal = getRangeTokenTotal(snapshot.ollama, range);
    const llamaTotal = snapshot.llama ? getRangeTokenTotal(snapshot.llama, range) : 0;
    const codexTotal = getRangeTokenTotal(snapshot.codex, range);
    const agTotal = getRangeTokenTotal(snapshot.antigravity, range);
    const ccTotal = snapshot.claude_code ? getRangeTokenTotal(snapshot.claude_code, range) : 0;
    const ocTotal = snapshot.opencode ? getRangeTokenTotal(snapshot.opencode, range) : 0;
    const overlapTotal = snapshot.token_overlap?.[range] ?? 0;
    const combTotal = Math.max(0, olTotal + llamaTotal + codexTotal + agTotal + ccTotal + ocTotal - overlapTotal);
    const shareDenom = Math.max(1, olTotal + llamaTotal + codexTotal + agTotal + ccTotal + ocTotal);

    title = isZh ? "统一 Token 产出账本" : "Unified Token Output Ledger";
    subtitle =
      overlapTotal > 0
        ? isZh
          ? `六端净汇总 · 已扣减本地代理重叠 ${formatCompact(overlapTotal)}`
          : `Net 6-engine total · ${formatCompact(overlapTotal)} proxy overlap deduped`
        : isZh
          ? "六端模型跨源聚合统计"
          : "Multi-provider telemetry aggregation";
    icon = (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#3b82f6" strokeWidth="2">
        <path d="M18 20V10M12 20V4M6 20v-6" />
      </svg>
    );
    targetAction = isZh ? "查看全量请求" : "View Requests";
    sessionHeadTitle = isZh ? "六端贡献流水分布" : "Provider Contribution Stream";

    const olPct = combTotal > 0 ? Math.round((olTotal / shareDenom) * 100) : 0;
    const llamaPct = combTotal > 0 ? Math.round((llamaTotal / shareDenom) * 100) : 0;
    const codexPct = combTotal > 0 ? Math.round((codexTotal / shareDenom) * 100) : 0;
    const agPct = combTotal > 0 ? Math.round((agTotal / shareDenom) * 100) : 0;
    const ccPct = combTotal > 0 ? Math.round((ccTotal / shareDenom) * 100) : 0;
    const ocPct = combTotal > 0 ? Math.round((ocTotal / shareDenom) * 100) : 0;

    stats = [
      {
        label: "Antigravity / Codex",
        value: `${formatCompact(agTotal)} / ${formatCompact(codexTotal)}`,
        sub: `${agPct + codexPct}% ${isZh ? "云端 IDE 占比" : "cloud IDE"}`,
      },
      {
        label: "Claude Code",
        value: formatCompact(ccTotal),
        sub: `${ccPct}% ${isZh ? "全局占比" : "share"}`,
      },
      {
        label: "OpenCode",
        value: formatCompact(ocTotal),
        sub: `${ocPct}% ${isZh ? "全局占比" : "share"}`,
      },
      {
        label: "llama.cpp / Ollama",
        value: `${formatCompact(llamaTotal)} / ${formatCompact(olTotal)}`,
        sub: `${llamaPct + olPct}% ${isZh ? "本地代理占比" : "local proxy"}`,
      },
    ];

    breakdownTitle = isZh ? "六端模型份额构成" : "Provider Token Share";
    breakdownTotalStr = `${formatCompact(combTotal)} Tokens`;
    slices = [
      {
        label: "Antigravity",
        amount: agTotal,
        formattedAmount: agTotal.toLocaleString(),
        percent: agPct,
        color: "#f59e0b",
      },
      {
        label: "Codex",
        amount: codexTotal,
        formattedAmount: codexTotal.toLocaleString(),
        percent: codexPct,
        color: "#a855f7",
      },
      {
        label: "Claude Code",
        amount: ccTotal,
        formattedAmount: ccTotal.toLocaleString(),
        percent: ccPct,
        color: "#fb7185",
      },
      {
        label: "OpenCode",
        amount: ocTotal,
        formattedAmount: ocTotal.toLocaleString(),
        percent: ocPct,
        color: "#38bdf8",
      },
      {
        label: "llama.cpp",
        amount: llamaTotal,
        formattedAmount: llamaTotal.toLocaleString(),
        percent: llamaPct,
        color: "#10b981",
      },
      {
        label: "Ollama",
        amount: olTotal,
        formattedAmount: olTotal.toLocaleString(),
        percent: olPct,
        color: "#06b6d4",
      },
    ];

    waveformValues = history.map(
      (p) => (p.ollama_tokens ?? 0) + (p.llama_tokens ?? 0) + (p.codex_tokens ?? 0) + (p.antigravity_tokens ?? 0) + (p.claude_code_tokens ?? 0) + (p.opencode_tokens ?? 0)
    );
  }

  // 计算波形图 SVG 坐标（基于真实时间戳定位并在空档处断开，不把停采时段拉成直线）
  const chartHeight = 110;
  const chartWidth = 100;
  const safeChartValues = waveformValues.length > 0 ? waveformValues : [0, 0];
  const chartMin = Math.min(...safeChartValues);
  const chartMax = Math.max(...safeChartValues);

  const timedWave =
    history.length === waveformValues.length && history.length >= 2
      ? waveformValues.map((val, idx) => ({
          timeMs: Date.parse(history[idx].timestamp),
          value: val,
          sourceIndex: idx,
        }))
      : safeChartValues.map((val, idx) => ({
          timeMs: idx * 60_000,
          value: val,
          sourceIndex: idx,
        }));

  const waveGeom = buildGapAwarePaths(timedWave, {
    width: chartWidth,
    height: chartHeight,
    padX: 0,
    padY: 8,
    minVal: chartMin,
    maxVal: chartMax === chartMin ? chartMin + (chartMax > 0 ? chartMax : 1) : chartMax,
    maxGapMs: history.length === waveformValues.length ? maxGapMsForRange(range) : Number.MAX_SAFE_INTEGER,
  });

  // 鼠标交互游标事件
  const handleChartMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!chartSvgRef.current || waveGeom.flatPoints.length <= 1) return;
    const rect = chartSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * chartWidth;
    const nearest = findNearestTimePoint(waveGeom.flatPoints, relX);
    if (nearest) setHoverChartIndex(nearest.sourceIndex);
  };

  const handleChartMouseLeave = () => {
    setHoverChartIndex(null);
  };

  const activeWavePt =
    hoverChartIndex !== null
      ? waveGeom.flatPoints.find((p) => p.sourceIndex === hoverChartIndex) ?? null
      : null;
  const activeWaveVal = hoverChartIndex !== null && safeChartValues[hoverChartIndex] !== undefined ? safeChartValues[hoverChartIndex] : null;

  const getWaveTimeLabel = (idx: number) => {
    if (history[idx]?.timestamp) {
      try {
        const d = new Date(history[idx].timestamp);
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      } catch {
        // fallback
      }
    }
    const totalPts = safeChartValues.length - 1 || 1;
    const hrs = Math.round(24 * (1 - idx / totalPts));
    return hrs === 0 ? (isZh ? "当前" : "Now") : `-${hrs}h`;
  };

  // 提取会话与流水流列表
  const agSignals = snapshot.recent_signals.filter((s) => s.source.toLowerCase().includes("antigravity")).slice(0, 3);
  const olSignals = snapshot.recent_signals.filter((s) => s.source.toLowerCase().includes("ollama")).slice(0, 3);

  return (
    <aside className="vitals-right-col" aria-label="Details Inspector">
      <div className="inspector-panel" key={selectedKey}>
        {/* 顶部身份铭牌 */}
        <div className="inspector-head">
          <div className="inspector-identity">
            <div className="inspector-icon">{icon}</div>
            <div className="inspector-titles">
              <span className="inspector-title">{title}</span>
              <span className="inspector-subtitle">{subtitle}</span>
            </div>
          </div>
        </div>

        {/* 4 宫格快捷指标卡 */}
        <div className="inspector-stats-grid">
          {stats.map((s, idx) => (
            <div className="inspector-stat-tile" key={idx}>
              <span>{s.label}</span>
              <strong>{s.value}</strong>
              <small>{s.sub}</small>
            </div>
          ))}
        </div>

        {/* 多色分段比例条与清单 */}
        <div className="breakdown-box">
          <div className="breakdown-head">
            <span>{breakdownTitle}</span>
            <span style={{ fontFamily: "var(--v-font-mono)", fontSize: "11px", color: "var(--v-ink-2)" }}>
              {breakdownTotalStr}
            </span>
          </div>

          {/* 分段长条 */}
          <div className="segmented-track">
            {slices.map((slice, idx) => (
              <div
                key={idx}
                className="segment-slice"
                style={{
                  width: `${slice.percent}%`,
                  backgroundColor: slice.color,
                }}
                title={`${slice.label}: ${slice.percent}%`}
              />
            ))}
          </div>

          {/* 分级列表项 */}
          <div className="breakdown-list">
            {slices.map((slice, idx) => (
              <div className="breakdown-row" key={idx}>
                <div className="breakdown-row-left">
                  <span className="breakdown-dot" style={{ backgroundColor: slice.color }} />
                  <span>{slice.label}</span>
                </div>
                <div className="breakdown-row-right">
                  <span className="breakdown-percent">{slice.percent}%</span>
                  <span className="breakdown-amount">{slice.formattedAmount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 阶段 3：活跃会话与流速明细 */}
        <div className="inspector-session-box">
          <div className="inspector-session-head">
            <span>{sessionHeadTitle}</span>
            <span style={{ fontSize: "10.5px", color: "var(--v-ink-3)" }}>{sessionCountStr}</span>
          </div>

          <div className="inspector-session-list">
            {selectedKey === "codex" && codexData?.sessions && codexData.sessions.length > 0 ? (
              codexData.sessions.slice(0, 3).map((sess, idx) => (
                <div className="inspector-session-item" key={idx}>
                  <div className="session-left">
                    <span className="session-badge">{sess.session || `S-${sess.session_id.slice(0, 6)}`}</span>
                    <span className="session-meta" title={`${sess.workspace} · ${sess.model}`}>
                      {sess.workspace} · {sess.model}
                    </span>
                  </div>
                  <div className="session-right">
                    <span className="session-tokens">{formatCompact(sess.total_tokens)}</span>
                    <span className="session-share">{sess.share_percent.toFixed(1)}%</span>
                  </div>
                </div>
              ))
            ) : selectedKey === "antigravity" && agSignals.length > 0 ? (
              agSignals.map((sig, idx) => (
                <div className="inspector-session-item" key={idx}>
                  <div className="session-left">
                    <span className="session-badge" style={{ color: "#f59e0b" }}>AG</span>
                    <span className="session-meta" title={sig.detail}>
                      {sig.detail}
                    </span>
                  </div>
                  <div className="session-right">
                    <span className="session-share">{formatRelativeTime(sig.timestamp, isZh)}</span>
                  </div>
                </div>
              ))
            ) : selectedKey === "ollama" && olSignals.length > 0 ? (
              olSignals.map((sig, idx) => (
                <div className="inspector-session-item" key={idx}>
                  <div className="session-left">
                    <span className="session-badge" style={{ color: "#06b6d4" }}>OLLAMA</span>
                    <span className="session-meta" title={sig.detail}>
                      {sig.detail}
                    </span>
                  </div>
                  <div className="session-right">
                    <span className="session-share">{formatRelativeTime(sig.timestamp, isZh)}</span>
                  </div>
                </div>
              ))
            ) : selectedKey === "gpu" ? (
              <div className="inspector-session-item">
                <div className="session-left">
                  <span className="session-badge" style={{ color: "#ec4899" }}>GPU</span>
                  <span className="session-meta">
                    {snapshot.hardware.gpu_name || "DirectX/Vulkan Hardware Device"}
                  </span>
                </div>
                <div className="session-right">
                  <span className="session-tokens">{snapshot.hardware.vram_used_gb.toFixed(1)}G</span>
                </div>
              </div>
            ) : selectedKey === "host" ? (
              <div className="inspector-session-item">
                <div className="session-left">
                  <span className="session-badge" style={{ color: "#22c55e" }}>HOST</span>
                  <span className="session-meta">
                    {snapshot.hardware.cpu_frequency_mhz} MHz · {snapshot.hardware.ram_used_gb.toFixed(1)}G RAM
                  </span>
                </div>
                <div className="session-right">
                  <span className="session-tokens">{snapshot.hardware.cpu_usage}%</span>
                </div>
              </div>
            ) : (
              <div className="inspector-session-item">
                <div className="session-left">
                  <span className="session-badge" style={{ color: "#3b82f6" }}>CROSS-ORIGIN</span>
                  <span className="session-meta">{isZh ? "三源协同捕获" : "Tri-engine unified capture"}</span>
                </div>
                <div className="session-right">
                  <span className="session-tokens">{isZh ? "正常" : "Nominal"}</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 交互式波动波形图 */}
        <div className="inspector-chart-box">
          <div className="inspector-chart-head">
            <span className="inspector-chart-title">
              {isZh
                ? `${range === "24H" ? "今日" : range} 波动趋势`
                : `${range === "24H" ? "Today" : range} Activity Waveform`}
            </span>
            <span className="inspector-chart-scale">
              {chartMax > 0 ? `Max: ${formatCompact(chartMax)}` : "Baseline"}
            </span>
          </div>

          <div className="inspector-chart-container" onMouseLeave={handleChartMouseLeave}>
            {activeWavePt && activeWaveVal !== null && hoverChartIndex !== null && (
              <div
                className="inspector-chart-tooltip"
                style={{ left: `${activeWavePt.x}%` }}
              >
                {formatCompact(activeWaveVal)} · {getWaveTimeLabel(hoverChartIndex)}
              </div>
            )}

            <svg
              ref={chartSvgRef}
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              preserveAspectRatio="none"
              className="inspector-chart-svg"
              style={{ cursor: "crosshair" }}
              onMouseMove={handleChartMouseMove}
              aria-hidden="true"
            >
              <defs>
                <linearGradient id={`inspector-wave-grad-${chartGradId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={tintColor} stopOpacity="0.32" />
                  <stop offset="85%" stopColor={tintColor} stopOpacity="0.04" />
                  <stop offset="100%" stopColor={tintColor} stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* 3 条背景横线 */}
              <line x1="0" y1="25" x2="100" y2="25" stroke="var(--v-svg-grid)" strokeDasharray="2,2" strokeWidth="0.5" />
              <line x1="0" y1="58" x2="100" y2="58" stroke="var(--v-svg-grid)" strokeDasharray="2,2" strokeWidth="0.5" />
              <line x1="0" y1="92" x2="100" y2="92" stroke="var(--v-svg-grid)" strokeDasharray="2,2" strokeWidth="0.5" />

              {waveGeom.gaps.map((gap, idx) => (
                <rect
                  key={`wave-gap-${idx}`}
                  x={gap.x1}
                  y={0}
                  width={Math.max(1, gap.x2 - gap.x1)}
                  height={chartHeight}
                  className="chart-gap-band"
                />
              ))}

              {waveGeom.segments.map((seg, idx) => (
                <g key={`wave-seg-${idx}`}>
                  {seg.areaD && (
                    <path d={seg.areaD} fill={`url(#inspector-wave-grad-${chartGradId})`} />
                  )}
                  {seg.lineD && (
                    <path
                      d={seg.lineD}
                      fill="none"
                      stroke={tintColor}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </g>
              ))}

              {/* 鼠标悬停标尺虚线 */}
              {activeWavePt && (
                <line
                  x1={activeWavePt.x}
                  y1={0}
                  x2={activeWavePt.x}
                  y2={chartHeight}
                  className="sparkline-scrubber-line"
                />
              )}

              {/* 鼠标悬停指示高亮点 */}
              {activeWavePt && (
                <circle
                  cx={activeWavePt.x}
                  cy={activeWavePt.y}
                  r="3.8"
                  fill={tintColor}
                  stroke="#ffffff"
                  strokeWidth="1.8"
                />
              )}
            </svg>
          </div>

          <div className="inspector-chart-footer">
            <span>{range === "24H" ? "-24h" : `-${range.toLowerCase()}`}</span>
            <span>{isZh ? "当前时刻" : "Now"}</span>
          </div>
        </div>

        {/* 底部操作项 */}
        <div className="inspector-actions">
          <button
            type="button"
            className="btn-vitals-primary"
            onClick={() => onNavigate(targetView)}
          >
            {targetAction} →
          </button>
          <button
            type="button"
            className="btn-vitals-quiet"
            onClick={() => onNavigate("operations")}
          >
            {isZh ? "日对账核验" : "Reconciliation"}
          </button>
        </div>
      </div>
    </aside>
  );
}
