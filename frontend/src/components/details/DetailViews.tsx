import { useState } from "react";
import type { AccountingSummary, DashboardView, HardwareLiveSample, OverviewSnapshot, TimeRange, TokenActivityPoint, TrendPoint } from "../../types/dashboard";
import { formatCompact, formatDuration, formatPercent } from "../../utils/format";
import { getRangeTokenTotal, getRangeUsage } from "../../utils/tokens";
import { useTranslation } from "react-i18next";
import { useOllamaRequests } from "../../hooks/useOllamaRequests";
import { StatusDot } from "../common/StatusDot";
import { SignalsTable } from "../overview/SignalsTable";
import { TokenChart } from "../overview/TokenChart";
import { AntigravityAnalytics } from "./AntigravityAnalytics";
import { ClaudeCodeAnalytics } from "./ClaudeCodeAnalytics";
import { CodexAnalytics } from "./CodexAnalytics";
import { HardwarePerformanceWorkbench, type HardwareDeviceKey } from "./HardwarePerformanceWorkbench";
import { HistoryEventsPanel } from "./HistoryEventsPanel";
import { LlamaSlotsPanel } from "./LlamaSlotsPanel";
import { OllamaCockpit } from "./OllamaCockpit";
import { OllamaModelsPanel } from "./OllamaModelsPanel";
import { OllamaRequestsTable } from "./OllamaRequestsTable";
import { ProcessInspectorView } from "./ProcessInspectorView";

interface DetailProps {
  snapshot: OverviewSnapshot;
  history: TrendPoint[];
  hardwareLive?: HardwareLiveSample[];
  tokenActivity: TokenActivityPoint[];
  range: TimeRange;
  historyLoading: boolean;
  activityLoading: boolean;
  onNavigate?: (view: DashboardView) => void;
}

interface MetricItem {
  label: string;
  value: string;
  detail: string;
  estimated?: boolean;
  exactValue?: number;
}

function MetricGrid({ items }: { items: MetricItem[] }) {
  const { t } = useTranslation();
  return (
    <section className="detail-metric-grid" aria-label={t("details.metrics")}>
      {items.map((item) => (
        <article className={`detail-metric panel${item.estimated ? " is-estimated" : ""}`} key={item.label}>
          <span>{item.label}</span>
          <strong title={item.exactValue?.toLocaleString()}>{item.value}</strong>
          <small>{item.detail}</small>
        </article>
      ))}
    </section>
  );
}

function DetailHero({
  eyebrow,
  title,
  detail,
  online,
  status,
  onNavigate,
  badge,
  children,
}: {
  eyebrow: string;
  title: string;
  detail: string;
  online: boolean;
  status: string;
  onNavigate?: (view: DashboardView) => void;
  badge?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const statusLabel = t(`common.${status.toLowerCase()}`, { defaultValue: status.toUpperCase() });
  return (
    <section className="detail-hero panel">
      <div className="detail-hero-copy">
        {onNavigate ? (
          <nav className="vitals-breadcrumb" aria-label="Breadcrumb">
            <button type="button" className="breadcrumb-btn" onClick={() => onNavigate("overview")}>
              {t("operations.breadcrumbOverview", { defaultValue: "总览看板" })}
            </button>
            <span className="breadcrumb-sep">›</span>
            <span className="breadcrumb-curr">{eyebrow}</span>
          </nav>
        ) : null}
        <div className="detail-hero-heading">
          <span className="eyeline">{eyebrow}</span>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            {badge}
            <StatusDot online={online} label={statusLabel} />
          </div>
        </div>
        <h1>{title}</h1>
        <p>{detail}</p>
      </div>
      {children}
    </section>
  );
}

/** 功能：紧凑可折叠对账条，默认单行节省首屏空间，点击可展开详细核验数据。 */
function CollapsibleAccountingStrip({
  title,
  balanced,
  accounting,
  note,
  retainedTokens,
}: {
  title: string;
  balanced: boolean;
  accounting?: AccountingSummary;
  note: string;
  retainedTokens: number;
}) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const [expanded, setExpanded] = useState(false);

  return (
    <section className={`accounting-strip panel is-collapsible${expanded ? " is-expanded" : ""}`} aria-label={title}>
      <button
        type="button"
        className="accounting-toggle-bar"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <div className="accounting-toggle-left">
          <span className="accounting-toggle-title">{title}</span>
          <strong className={balanced ? "is-balanced" : "is-pending"}>
            {t(balanced ? "details.codex.balanced" : "details.codex.pending")}
          </strong>
          {accounting ? (
            <span className="accounting-inline-summary">
              {isZh ? "采纳" : "Accepted"} {formatCompact(accounting.accepted_tokens)}
              {" · "}
              {isZh ? "过滤重复" : "Filtered"} {formatCompact(accounting.duplicate_tokens)}
            </span>
          ) : null}
        </div>
        <span className="accounting-toggle-cta">
          {expanded ? (isZh ? "收起明细 ▴" : "Hide ▴") : isZh ? "展开对账明细 ▾" : "Details ▾"}
        </span>
      </button>

      {expanded ? (
        <div className="accounting-expanded-body">
          <dl>
            <div>
              <dt>{t("details.codex.rawTokens")}</dt>
              <dd title={accounting?.raw_tokens.toLocaleString()}>{accounting ? formatCompact(accounting.raw_tokens) : "—"}</dd>
            </div>
            <div>
              <dt>{t("details.codex.acceptedTokens")}</dt>
              <dd title={accounting?.accepted_tokens.toLocaleString()}>{accounting ? formatCompact(accounting.accepted_tokens) : "—"}</dd>
            </div>
            <div>
              <dt>{t("details.codex.filteredDuplicates")}</dt>
              <dd title={accounting?.duplicate_tokens.toLocaleString()}>{accounting ? formatCompact(accounting.duplicate_tokens) : "—"}</dd>
            </div>
            <div>
              <dt>{t("details.codex.duplicateEvents")}</dt>
              <dd>{accounting?.duplicate_events ?? "—"}</dd>
            </div>
          </dl>
          <small>{note}</small>
          {retainedTokens > 0 ? <small>{t("usageAudit.retained", { count: retainedTokens.toLocaleString() })}</small> : null}
        </div>
      ) : null}
    </section>
  );
}

/** 功能：展示 Ollama 实时推理驾驶舱、驻留状态、范围 Token 账本与最近代理请求流。 */
export function OllamaDetail({ snapshot, history, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const [feedTab, setFeedTab] = useState<"requests" | "signals">("requests");
  const ollama = snapshot.ollama;
  const rangeTotal = getRangeTokenTotal(ollama, range);
  const rangeUsage = getRangeUsage(ollama, range);
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const isStreaming = ollama.metric_precision === "estimated" && ollama.inflight_requests > 0;
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "OLLAMA");
  const isChinese = i18n.resolvedLanguage?.startsWith("zh");
  const detail = isChinese
    ? t(ollama.online ? "details.ollama.online" : "details.ollama.unavailable")
    : ollama.detail ?? t("details.ollama.unavailable");

  const refreshKey = `${ollama.completed_requests_today ?? 0}-${ollama.inflight_requests}-${ollama.total_tokens}`;
  const { requests, proxyStatus, loading: reqLoading, error: reqError } = useOllamaRequests(refreshKey, 25);

  return (
    <>
      <DetailHero
        eyebrow={t("details.ollama.provider")}
        title={ollama.model}
        detail={detail}
        online={ollama.online}
        status={ollama.status}
        onNavigate={onNavigate}
        badge={isStreaming ? <span className="badge-inference-active">STREAMING · {ollama.inflight_requests}</span> : null}
      >
        <div className={`proxy-card${isStreaming ? " is-streaming" : ""}`} aria-live="polite">
          <span className="eyeline">{isChinese ? `${rangeLabel} 累计 Token` : `${rangeLabel} Token Volume`}</span>
          <strong title={`${rangeTotal.toLocaleString()} Token`}>
            {formatCompact(rangeTotal)} <small style={{ fontWeight: 500, opacity: 0.75 }}>Tokens</small>
          </strong>
          <small>
            {isChinese
              ? `${rangeLabel} 共 ${rangeUsage.interactions} 次请求 · 精确计量 ${rangeUsage.exact_completions}`
              : `${rangeUsage.interactions} requests · ${rangeUsage.exact_completions} exact`}
          </small>
        </div>
      </DetailHero>

      {/* 核心驾驶舱：速度仪表盘 + 速度曲线 + 代理/上下文/VRAM 联动条 */}
      <OllamaCockpit
        snapshot={snapshot}
        history={history}
        requests={requests}
        proxyStatus={proxyStatus}
        range={range}
        onNavigate={onNavigate}
      />

      {/* 与 Codex / Antigravity 对齐的 Token 指标条 */}
      <MetricGrid items={[
        {
          label: isChinese ? `${rangeLabel} 累计 Token` : `${rangeLabel} Total Tokens`,
          value: formatCompact(rangeTotal),
          exactValue: rangeTotal,
          detail: t("details.ollama.rangeExact", { range: rangeLabel }),
        },
        {
          label: t("details.ollama.inputTokens"),
          value: formatCompact(rangeUsage.input_tokens),
          exactValue: rangeUsage.input_tokens,
          detail: t("details.ollama.rangeExact", { range: rangeLabel }),
        },
        {
          label: `${t("details.ollama.outputTokens")}${isStreaming ? " ~" : ""}`,
          value: `${isStreaming ? "~" : ""}${formatCompact(rangeUsage.output_tokens)}`,
          exactValue: rangeUsage.output_tokens,
          detail: isStreaming ? t("details.ollama.liveCalibrates", { count: ollama.live_output_tokens }) : t("details.ollama.proxyExact"),
          estimated: isStreaming,
        },
        {
          label: t("details.ollama.requestsRange", { range: rangeLabel }),
          value: String(rangeUsage.interactions),
          detail: t("details.ollama.trackedProxyCounts", { count: rangeUsage.exact_completions }),
        },
      ]} />

      <div className="detail-content-grid">
        <TokenChart mode="ollama" activity={tokenActivity} range={range} loading={activityLoading} ollamaSpeed={ollama.tokens_per_second} endTimestamp={snapshot.timestamp} startTimestamp={snapshot.range_starts?.[range]} />
        <div className="ollama-feed-column">
          <div className="ollama-feed-tabs" role="tablist" aria-label={isChinese ? "Ollama 明细视图切换" : "Ollama feed switcher"}>
            <button
              type="button"
              role="tab"
              aria-selected={feedTab === "requests"}
              className={`ollama-feed-tab${feedTab === "requests" ? " is-active" : ""}`}
              onClick={() => setFeedTab("requests")}
            >
              {isChinese ? "代理请求流" : "Proxy Requests"}
              <span>{requests.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feedTab === "signals"}
              className={`ollama-feed-tab${feedTab === "signals" ? " is-active" : ""}`}
              onClick={() => setFeedTab("signals")}
            >
              {isChinese ? "引擎信号" : "Engine Signals"}
              <span>{signals.length}</span>
            </button>
          </div>
          {feedTab === "requests" ? (
            <OllamaRequestsTable requests={requests} loading={reqLoading} error={reqError} onNavigate={onNavigate} />
          ) : (
            <SignalsTable signals={signals} />
          )}
        </div>
      </div>

      {/* 本地模型清单、一键卸载显存与代理端到端探活 */}
      <OllamaModelsPanel provider="ollama" proxyStatus={proxyStatus} refreshSignal={`${ollama.model}-${ollama.status}-${ollama.context_size}`} />
    </>
  );
}

/** 功能：展示 llama.cpp 实时推理驾驶舱、Router 模型管理、范围 Token 账本与代理请求流（与 Ollama 完整对齐）。 */
export function LlamaDetail({ snapshot, history, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const [feedTab, setFeedTab] = useState<"requests" | "signals">("requests");
  const llama = snapshot.llama ?? {
    provider: "llama",
    online: false,
    model: "Unavailable",
    status: "offline",
    total_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    reasoning_tokens: 0,
    tokens_per_second: 0,
    last_tokens_per_second: 0,
    context_used: 0,
    context_size: 0,
    sessions_today: 0,
    completed_requests_today: 0,
    previous_day_tokens: 0,
    live_output_tokens: 0,
    inflight_requests: 0,
    metric_precision: "exact",
    detail: null,
  };
  const rangeTotal = getRangeTokenTotal(llama, range);
  const rangeUsage = getRangeUsage(llama, range);
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const isStreaming = llama.metric_precision === "estimated" && llama.inflight_requests > 0;
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "LLAMA");
  const isChinese = i18n.resolvedLanguage?.startsWith("zh");
  const detail = llama.detail ?? (isChinese ? (llama.online ? "llama.cpp 在线待命" : "无法获取 llama.cpp 状态") : "llama.cpp unavailable");

  const refreshKey = `${llama.completed_requests_today ?? 0}-${llama.inflight_requests}-${llama.total_tokens}`;
  const { requests, proxyStatus, loading: reqLoading, error: reqError } = useOllamaRequests(refreshKey, 25, "llama");

  return (
    <>
      <DetailHero
        eyebrow={isChinese ? "LLAMA.CPP 本地推理引擎" : "LLAMA.CPP LOCAL ENGINE"}
        title={llama.model}
        detail={detail}
        online={llama.online}
        status={llama.status}
        onNavigate={onNavigate}
        badge={isStreaming ? <span className="badge-inference-active">STREAMING · {llama.inflight_requests}</span> : null}
      >
        <div className={`proxy-card${isStreaming ? " is-streaming" : ""}`} aria-live="polite">
          <span className="eyeline">{isChinese ? `${rangeLabel} 累计 Token` : `${rangeLabel} Token Volume`}</span>
          <strong title={`${rangeTotal.toLocaleString()} Token`}>
            {formatCompact(rangeTotal)} <small style={{ fontWeight: 500, opacity: 0.75 }}>Tokens</small>
          </strong>
          <small>
            {isChinese
              ? `${rangeLabel} 共 ${rangeUsage.interactions} 次请求 · 精确计量 ${rangeUsage.exact_completions}`
              : `${rangeUsage.interactions} requests · ${rangeUsage.exact_completions} exact`}
          </small>
        </div>
      </DetailHero>

      <OllamaCockpit
        snapshot={snapshot}
        history={history}
        requests={requests}
        proxyStatus={proxyStatus}
        range={range}
        provider="llama"
        onNavigate={onNavigate}
      />

      <MetricGrid items={[
        {
          label: isChinese ? `${rangeLabel} 累计 Token` : `${rangeLabel} Total Tokens`,
          value: formatCompact(rangeTotal),
          exactValue: rangeTotal,
          detail: t("details.ollama.rangeExact", { range: rangeLabel }),
        },
        {
          label: t("details.ollama.inputTokens"),
          value: formatCompact(rangeUsage.input_tokens),
          exactValue: rangeUsage.input_tokens,
          detail: t("details.ollama.rangeExact", { range: rangeLabel }),
        },
        {
          label: `${t("details.ollama.outputTokens")}${isStreaming ? " ~" : ""}`,
          value: `${isStreaming ? "~" : ""}${formatCompact(rangeUsage.output_tokens)}`,
          exactValue: rangeUsage.output_tokens,
          detail: isStreaming ? t("details.ollama.liveCalibrates", { count: llama.live_output_tokens }) : t("details.ollama.proxyExact"),
          estimated: isStreaming,
        },
        {
          label: t("details.ollama.requestsRange", { range: rangeLabel }),
          value: String(rangeUsage.interactions),
          detail: t("details.ollama.trackedProxyCounts", { count: rangeUsage.exact_completions }),
        },
      ]} />

      <div className="detail-content-grid">
        <TokenChart mode="llama" activity={tokenActivity} range={range} loading={activityLoading} ollamaSpeed={llama.tokens_per_second} endTimestamp={snapshot.timestamp} startTimestamp={snapshot.range_starts?.[range]} />
        <div className="ollama-feed-column">
          <div className="ollama-feed-tabs" role="tablist" aria-label={isChinese ? "llama.cpp 明细视图切换" : "llama.cpp feed switcher"}>
            <button
              type="button"
              role="tab"
              aria-selected={feedTab === "requests"}
              className={`ollama-feed-tab${feedTab === "requests" ? " is-active" : ""}`}
              onClick={() => setFeedTab("requests")}
            >
              {isChinese ? "代理请求流" : "Proxy Requests"}
              <span>{requests.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feedTab === "signals"}
              className={`ollama-feed-tab${feedTab === "signals" ? " is-active" : ""}`}
              onClick={() => setFeedTab("signals")}
            >
              {isChinese ? "引擎信号" : "Engine Signals"}
              <span>{signals.length}</span>
            </button>
          </div>
          {feedTab === "requests" ? (
            <OllamaRequestsTable requests={requests} loading={reqLoading} error={reqError} onNavigate={onNavigate} />
          ) : (
            <SignalsTable signals={signals} />
          )}
        </div>
      </div>

      <LlamaSlotsPanel refreshSignal={`${llama.model}-${llama.status}-${llama.inflight_requests}`} />
      <OllamaModelsPanel provider="llama" proxyStatus={proxyStatus} refreshSignal={`${llama.model}-${llama.status}-${llama.context_size}`} />
    </>
  );
}

/** 功能：拆分 Codex 输入、输出、缓存与推理 token，便于判断上下文效率。 */
export function CodexDetail({ snapshot, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const codex = snapshot.codex;
  const codexRangeTotal = getRangeTokenTotal(codex, range);
  const rangeUsage = getRangeUsage(codex, range);
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const accounting = snapshot.codex_accounting?.[range];
  const balanced = accounting
    ? accounting.raw_tokens === accounting.accepted_tokens + accounting.duplicate_tokens
      && accounting.accepted_tokens === codexRangeTotal
    : false;
  // 口径：源日志清理后持久账本仍保留用量，不能把缺少扫描证据误报为去重计算错误。
  const retainedTokens = accounting ? Math.max(0, codexRangeTotal - accounting.accepted_tokens) : 0;
  const cacheRatio = formatPercent(rangeUsage.cached_tokens, rangeUsage.input_tokens);
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "CODEX");
  const isChinese = i18n.resolvedLanguage?.startsWith("zh");
  const detail = isChinese
    ? t("details.codex.sessionDetail", { count: codex.sessions_today })
    : codex.detail ?? t("details.codex.collector");
  return (
    <>
      <DetailHero eyebrow={t("details.codex.provider")} title={codex.model} detail={detail} online={codex.online} status={codex.status} onNavigate={onNavigate}>
        <div className="proxy-card">
          <span className="eyeline">{t("details.codex.usageRange", { range: rangeLabel })}</span>
          <strong title={`${codexRangeTotal.toLocaleString()} Token`}>{t("details.codex.tokensRange", { value: formatCompact(codexRangeTotal), range: rangeLabel })}</strong>
          <small>{t("details.codex.privacy")}</small>
        </div>
      </DetailHero>
      <CollapsibleAccountingStrip
        title={t("details.codex.accountingTitle")}
        balanced={balanced}
        accounting={accounting}
        note={t("details.codex.accountingNote", { range: range === "24H" ? t("common.today") : range })}
        retainedTokens={retainedTokens}
      />
      <MetricGrid items={[
        { label: t("details.codex.inputTokens"), value: formatCompact(rangeUsage.input_tokens), detail: t("details.codex.rangeSessions", { range: rangeLabel, count: rangeUsage.interactions }) },
        { label: t("details.codex.outputTokens"), value: formatCompact(rangeUsage.output_tokens), detail: t("details.codex.rangeSessions", { range: rangeLabel, count: rangeUsage.interactions }) },
        { label: t("details.codex.cachedInput"), value: formatCompact(rangeUsage.cached_tokens), detail: t("details.codex.cachedRatioRange", { ratio: cacheRatio.toFixed(0), range: rangeLabel }) },
        { label: t("details.codex.reasoning"), value: formatCompact(rangeUsage.reasoning_tokens), detail: t("details.codex.reportedRange", { range: rangeLabel }) },
        { label: t("details.codex.yesterdayTokens"), value: formatCompact(codex.previous_day_tokens), detail: t("details.codex.localDay") },
        { label: t("details.codex.sessionsRange", { range: rangeLabel }), value: String(rangeUsage.interactions), detail: t("details.codex.localJsonl") },
      ]} />
      <CodexAnalytics range={range} />
      <div className="detail-content-grid">
        <TokenChart mode="codex" activity={tokenActivity} range={range} loading={activityLoading} ollamaSpeed={snapshot.ollama.tokens_per_second} endTimestamp={snapshot.timestamp} startTimestamp={snapshot.range_starts?.[range]} />
        <SignalsTable signals={signals} />
      </div>
    </>
  );
}

/** 功能：Argus 风格硬件工作台，集成「性能监控」「纯只读进程检查」「历史事件」三标签一体化体验。 */
export function HardwareDetail({ snapshot, history, hardwareLive, range, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const hardware = snapshot.hardware;
  const [hwTab, setHwTab] = useState<"performance" | "processes" | "history">("performance");
  const [activeDevice, setActiveDevice] = useState<HardwareDeviceKey>(
    hardware.gpu_available ? "gpu" : "cpu",
  );

  const isInferenceActive =
    snapshot.ollama.tokens_per_second > 0 ||
    (snapshot.llama?.tokens_per_second ?? 0) > 0 ||
    (snapshot.antigravity.online && snapshot.antigravity.status === "active");

  const hardwareSignals = snapshot.recent_signals.filter((signal) =>
    ["GPU", "HARDWARE", "SYSTEM"].includes(signal.source),
  );

  const handleJumpToDevice = (device: HardwareDeviceKey) => {
    setActiveDevice(device);
    setHwTab("performance");
  };

  return (
    <div className="hw-page-shell">
      <header className="hw-topbar panel">
        <div className="hw-topbar-left">
          {onNavigate ? (
            <nav className="vitals-breadcrumb hw-compact-crumb" aria-label="Breadcrumb">
              <button type="button" className="breadcrumb-btn" onClick={() => onNavigate("overview")}>
                {t("operations.breadcrumbOverview", { defaultValue: "总览看板" })}
              </button>
              <span className="breadcrumb-sep">›</span>
              <span className="breadcrumb-curr">{isZh ? "硬件工作台" : "Hardware"}</span>
            </nav>
          ) : null}

          <div className="hw-nav-tabs" role="tablist" aria-label={isZh ? "硬件视图切换" : "Hardware section tabs"}>
            <button
              type="button"
              role="tab"
              aria-selected={hwTab === "performance"}
              className={hwTab === "performance" ? "is-active" : ""}
              onClick={() => setHwTab("performance")}
            >
              {isZh ? "性能监控" : "Performance"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={hwTab === "processes"}
              className={hwTab === "processes" ? "is-active" : ""}
              onClick={() => setHwTab("processes")}
            >
              {isZh ? "进程检查" : "Processes"}
              {hardware.process_count ? (
                <span className="hw-tab-count">{hardware.process_count}</span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={hwTab === "history"}
              className={hwTab === "history" ? "is-active" : ""}
              onClick={() => setHwTab("history")}
            >
              {isZh ? "历史事件" : "History"}
              {hardwareSignals.length > 0 ? (
                <span className="hw-tab-count">{hardwareSignals.length}</span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="hw-topbar-right">
          {isInferenceActive ? (
            <span className="badge-inference-active">INFERENCE ACTIVE</span>
          ) : null}
          <span className="hw-topbar-uptime" title={isZh ? "系统已运行时长" : "System uptime"}>
            {isZh ? "已运行" : "Up"} {formatDuration(hardware.uptime_seconds, i18n.resolvedLanguage)}
          </span>
          <StatusDot
            online={hardware.gpu_available}
            label={
              hardware.gpu_available
                ? isZh
                  ? "GPU 在线"
                  : "GPU ONLINE"
                : isZh
                  ? "仅主机"
                  : "HOST ONLY"
            }
          />
        </div>
      </header>

      {hwTab === "performance" ? (
        <HardwarePerformanceWorkbench
          hardware={hardware}
          hardwareLive={hardwareLive ?? []}
          history={history}
          range={range}
          activeDevice={activeDevice}
          onSelectDevice={setActiveDevice}
        />
      ) : null}

      {hwTab === "processes" ? (
        <ProcessInspectorView
          hardware={hardware}
          hardwareLive={hardwareLive ?? []}
          active={hwTab === "processes"}
          onJumpToDevice={handleJumpToDevice}
        />
      ) : null}

      {hwTab === "history" ? (
        <div className="hw-history-tab-stack">
          <HistoryEventsPanel range={range} />
          <SignalsTable signals={hardwareSignals} />
        </div>
      ) : null}
    </div>
  );
}

/** 功能：拆分 Antigravity 输入、输出、缓存 token，便于分析 IDE 内部模型消耗。 */
export function AntigravityDetail({ snapshot, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const antigravity = snapshot.antigravity;
  const antigravityRangeTotal = getRangeTokenTotal(antigravity, range);
  const rangeUsage = getRangeUsage(antigravity, range);
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const accounting = snapshot.antigravity_accounting?.[range];
  const balanced = accounting
    ? accounting.raw_tokens === accounting.accepted_tokens + accounting.duplicate_tokens
      && accounting.accepted_tokens === antigravityRangeTotal
    : false;
  const retainedTokens = accounting ? Math.max(0, antigravityRangeTotal - accounting.accepted_tokens) : 0;
  const cacheRatio = formatPercent(rangeUsage.cached_tokens, rangeUsage.cached_tokens + rangeUsage.input_tokens);
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "ANTIGRAVITY");
  const isChinese = i18n.resolvedLanguage?.startsWith("zh");
  const detail = isChinese
    ? t("details.antigravity.sessionDetail", { count: antigravity.sessions_today, defaultValue: `今日有 ${antigravity.sessions_today} 个活跃会话` })
    : antigravity.detail ?? t("details.antigravity.collector", { defaultValue: "Local Antigravity transcript metadata" });

  return (
    <>
      <DetailHero
        eyebrow={t("details.antigravity.provider", { defaultValue: "Antigravity IDE Provider" })}
        title={antigravity.model}
        detail={detail}
        online={antigravity.online}
        status={antigravity.status}
        onNavigate={onNavigate}
      >
        <div className="proxy-card">
          <span className="eyeline">{t("details.antigravity.usageRange", { range: rangeLabel, defaultValue: `${rangeLabel} 用量` })}</span>
          <strong title={`${antigravityRangeTotal.toLocaleString()} Token`}>
            {t("details.antigravity.tokensRange", {
              value: formatCompact(antigravityRangeTotal),
              range: rangeLabel,
              defaultValue: `${formatCompact(antigravityRangeTotal)} (${rangeLabel})`,
            })}
          </strong>
          <small>{t("details.antigravity.privacy", { defaultValue: "全量模型上下文吞吐（含 Prompt Caching 缓存）" })}</small>
        </div>
      </DetailHero>
      <CollapsibleAccountingStrip
        title={t("details.antigravity.accountingTitle", { defaultValue: "Antigravity 日对账" })}
        balanced={balanced}
        accounting={accounting}
        note={t("details.antigravity.accountingNote", { range: range === "24H" ? t("common.today") : range, defaultValue: `与本地 transcript 逐行对账 (${range === "24H" ? t("common.today") : range})` })}
        retainedTokens={retainedTokens}
      />
      <MetricGrid items={[
        { label: t("details.antigravity.totalTokens", { defaultValue: `${rangeLabel} 全量吞吐` }), value: formatCompact(antigravityRangeTotal), detail: t("details.antigravity.totalTokensDetail", { defaultValue: "含上下文缓存吞吐规模" }) },
        { label: t("details.antigravity.inputTokens", { defaultValue: "新输入 Token" }), value: formatCompact(rangeUsage.input_tokens), detail: t("details.antigravity.rangeSessions", { range: rangeLabel, count: rangeUsage.interactions, defaultValue: `${rangeLabel} 共 ${rangeUsage.interactions} 次交互` }) },
        { label: t("details.antigravity.outputTokens", { defaultValue: "生成输出 Token" }), value: formatCompact(rangeUsage.output_tokens), detail: t("details.antigravity.rangeSessions", { range: rangeLabel, count: rangeUsage.interactions, defaultValue: `${rangeLabel} 共 ${rangeUsage.interactions} 次交互` }) },
        { label: t("details.antigravity.cachedInput", { defaultValue: "缓存读取" }), value: formatCompact(rangeUsage.cached_tokens), detail: `缓存命中率 ${cacheRatio.toFixed(1)}%` },
        { label: t("details.antigravity.yesterdayTokens", { defaultValue: "昨日 Token" }), value: formatCompact(antigravity.previous_day_tokens), detail: t("details.antigravity.localDay", { defaultValue: "本地自然日" }) },
        { label: t("details.antigravity.sessionsRange", { range: rangeLabel, defaultValue: `${rangeLabel} 会话数` }), value: String(rangeUsage.interactions), detail: t("details.antigravity.localJsonl", { defaultValue: "本地 transcript 会话" }) },
      ]} />
      <AntigravityAnalytics range={range} />
      <div className="detail-content-grid">
        <TokenChart mode="antigravity" activity={tokenActivity} range={range} loading={activityLoading} ollamaSpeed={snapshot.ollama.tokens_per_second} endTimestamp={snapshot.timestamp} startTimestamp={snapshot.range_starts?.[range]} />
        <SignalsTable signals={signals} />
      </div>
    </>
  );
}

/** 功能：统一展示 Claude Code 云端与本地模型的 Token 用量、对账核验与模型/项目下钻。 */
export function ClaudeCodeDetail({ snapshot, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const cc = snapshot.claude_code;
  const rangeTotal = cc ? getRangeTokenTotal(cc, range) : 0;
  const rangeUsage = cc
    ? getRangeUsage(cc, range)
    : { total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, interactions: 0, exact_completions: 0 };
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const accounting = snapshot.claude_code_accounting?.[range];
  const balanced = accounting
    ? accounting.raw_tokens === accounting.accepted_tokens + accounting.duplicate_tokens &&
      accounting.accepted_tokens === rangeTotal
    : false;
  const retainedTokens = accounting ? Math.max(0, rangeTotal - accounting.accepted_tokens) : 0;
  const cacheRatio = formatPercent(rangeUsage.cached_tokens, rangeUsage.cached_tokens + rangeUsage.input_tokens);
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "CLAUDE_CODE");
  const isLocal = Boolean(cc?.detail?.toLowerCase().includes("local") || (cc?.model && cc.model.includes(":")));

  return (
    <>
      <DetailHero
        eyebrow="Claude Code Provider"
        title={cc?.model || "Claude Code"}
        detail={
          isZh
            ? `只读解析 ~/.claude/projects/**/*.jsonl（同时支持云端 Claude 与本地 Ollama 模型），今日 ${cc?.sessions_today ?? 0} 个活跃会话`
            : cc?.detail ?? "Read-only ~/.claude/projects JSONL telemetry (cloud + local models)"
        }
        online={Boolean(cc?.online)}
        status={cc?.status || "offline"}
        onNavigate={onNavigate}
        badge={
          cc?.online ? (
            <span className={`cc-inline-tag is-${isLocal ? "local" : "cloud"}`}>
              {isLocal ? (isZh ? "本地模型" : "LOCAL MODEL") : isZh ? "云端模型" : "CLOUD MODEL"}
            </span>
          ) : null
        }
      >
        <div className="proxy-card">
          <span className="eyeline">{isZh ? `${rangeLabel} 累计 Token` : `${rangeLabel} Usage`}</span>
          <strong title={`${rangeTotal.toLocaleString()} Token`}>
            {formatCompact(rangeTotal)} ({rangeLabel})
          </strong>
          <small>{isZh ? "按 message.id 自动去重多块流式记录" : "Deduplicated by message.id across content blocks"}</small>
        </div>
      </DetailHero>

      <CollapsibleAccountingStrip
        title={isZh ? "Claude Code 日对账" : "Claude Code Reconciliation"}
        balanced={balanced}
        accounting={accounting}
        note={isZh ? `与本地 ~/.claude JSONL 逐条去重核验 (${rangeLabel})` : `Verified against local ~/.claude JSONL (${rangeLabel})`}
        retainedTokens={retainedTokens}
      />

      <MetricGrid
        items={[
          {
            label: isZh ? `${rangeLabel} 累计 Token` : `${rangeLabel} Total Tokens`,
            value: formatCompact(rangeTotal),
            exactValue: rangeTotal,
            detail: isZh ? "云端 + 本地全量汇总" : "Cloud + local combined",
          },
          {
            label: isZh ? "输入 Token" : "Input Tokens",
            value: formatCompact(rangeUsage.input_tokens),
            exactValue: rangeUsage.input_tokens,
            detail: isZh ? `${rangeLabel} 共 ${rangeUsage.exact_completions} 次回复` : `${rangeUsage.exact_completions} turns`,
          },
          {
            label: isZh ? "输出 Token" : "Output Tokens",
            value: formatCompact(rangeUsage.output_tokens),
            exactValue: rangeUsage.output_tokens,
            detail: isZh ? `${rangeLabel} 共 ${rangeUsage.interactions} 个会话` : `${rangeUsage.interactions} sessions`,
          },
          {
            label: isZh ? "缓存 Token" : "Cached Tokens",
            value: formatCompact(rangeUsage.cached_tokens),
            exactValue: rangeUsage.cached_tokens,
            detail: isZh ? `缓存占比 ${cacheRatio.toFixed(1)}%` : `${cacheRatio.toFixed(1)}% cache ratio`,
          },
          {
            label: isZh ? "推理思考" : "Thinking Tokens",
            value: formatCompact(rangeUsage.reasoning_tokens),
            exactValue: rangeUsage.reasoning_tokens,
            detail: isZh ? "Extended Thinking 输出" : "Thinking output",
          },
          {
            label: isZh ? "昨日 Token" : "Yesterday",
            value: formatCompact(cc?.previous_day_tokens ?? 0),
            exactValue: cc?.previous_day_tokens ?? 0,
            detail: isZh ? "本地自然日" : "Local calendar day",
          },
        ]}
      />

      <ClaudeCodeAnalytics range={range} provider="claude_code" />
      <div className="detail-content-grid">
        <TokenChart
          mode="claude_code"
          activity={tokenActivity}
          range={range}
          loading={activityLoading}
          ollamaSpeed={snapshot.ollama.tokens_per_second}
          endTimestamp={snapshot.timestamp}
          startTimestamp={snapshot.range_starts?.[range]}
        />
        <SignalsTable signals={signals} />
      </div>
    </>
  );
}

/** 功能：只读解析 OpenCode 本地 SQLite，展示云端/本地模型拆分、缓存命中与项目/会话下钻。 */
export function OpenCodeDetail({ snapshot, tokenActivity, range, activityLoading, onNavigate }: DetailProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const oc = snapshot.opencode;
  const rangeTotal = oc ? getRangeTokenTotal(oc, range) : 0;
  const rangeUsage = oc
    ? getRangeUsage(oc, range)
    : { total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, interactions: 0, exact_completions: 0 };
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const cacheRatio = formatPercent(rangeUsage.cached_tokens, rangeUsage.cached_tokens + rangeUsage.input_tokens);
  const signals = snapshot.recent_signals.filter((signal) => signal.source === "OPENCODE");
  const isLocal = Boolean(oc?.detail?.toLowerCase().includes("local"));

  return (
    <>
      <DetailHero
        eyebrow="OpenCode Provider"
        title={oc?.model || "OpenCode"}
        detail={
          isZh
            ? `只读解析 ~/.local/share/opencode/opencode.db（云端 API + 本地 llama.cpp/Ollama 统一追踪），今日 ${oc?.sessions_today ?? 0} 个活跃会话`
            : oc?.detail ?? "Read-only ~/.local/share/opencode/opencode.db telemetry (cloud + local)"
        }
        online={Boolean(oc?.online)}
        status={oc?.status || "offline"}
        onNavigate={onNavigate}
        badge={
          oc?.online ? (
            <span className={`cc-inline-tag is-${isLocal ? "local" : "cloud"}`}>
              {isLocal ? (isZh ? "本地模型" : "LOCAL MODEL") : isZh ? "云端模型" : "CLOUD MODEL"}
            </span>
          ) : null
        }
      >
        <div className="proxy-card">
          <span className="eyeline">{isZh ? `${rangeLabel} 累计 Token` : `${rangeLabel} Usage`}</span>
          <strong title={`${rangeTotal.toLocaleString()} Token`}>
            {formatCompact(rangeTotal)} ({rangeLabel})
          </strong>
          <small>
            {oc && oc.last_tokens_per_second > 0
              ? isZh
                ? `最近生成速率 ${oc.last_tokens_per_second.toFixed(1)} tok/s · 零侵入只读 SQLite`
                : `Last speed ${oc.last_tokens_per_second.toFixed(1)} tok/s · Read-only SQLite`
              : isZh
                ? "零侵入只读 SQLite（不存储正文）"
                : "Read-only SQLite metadata (content never stored)"}
          </small>
        </div>
      </DetailHero>

      <MetricGrid
        items={[
          {
            label: isZh ? `${rangeLabel} 累计 Token` : `${rangeLabel} Total Tokens`,
            value: formatCompact(rangeTotal),
            exactValue: rangeTotal,
            detail: isZh ? "云端 + 本地全量汇总" : "Cloud + local combined",
          },
          {
            label: isZh ? "输入 Token" : "Input Tokens",
            value: formatCompact(rangeUsage.input_tokens),
            exactValue: rangeUsage.input_tokens,
            detail: isZh ? `${rangeLabel} 共 ${rangeUsage.exact_completions} 次回复` : `${rangeUsage.exact_completions} turns`,
          },
          {
            label: isZh ? "输出 Token" : "Output Tokens",
            value: formatCompact(rangeUsage.output_tokens),
            exactValue: rangeUsage.output_tokens,
            detail: isZh ? `${rangeLabel} 共 ${rangeUsage.interactions} 个会话` : `${rangeUsage.interactions} sessions`,
          },
          {
            label: isZh ? "缓存 Token" : "Cached Tokens",
            value: formatCompact(rangeUsage.cached_tokens),
            exactValue: rangeUsage.cached_tokens,
            detail: isZh ? `缓存占比 ${cacheRatio.toFixed(1)}%` : `${cacheRatio.toFixed(1)}% cache ratio`,
          },
          {
            label: isZh ? "推理思考" : "Reasoning Tokens",
            value: formatCompact(rangeUsage.reasoning_tokens),
            exactValue: rangeUsage.reasoning_tokens,
            detail: isZh ? "思考过程输出" : "Reasoning output",
          },
          {
            label: isZh ? "昨日 Token" : "Yesterday",
            value: formatCompact(oc?.previous_day_tokens ?? 0),
            exactValue: oc?.previous_day_tokens ?? 0,
            detail: isZh ? "本地自然日" : "Local calendar day",
          },
        ]}
      />

      <ClaudeCodeAnalytics range={range} provider="opencode" />
      <div className="detail-content-grid">
        <TokenChart
          mode="opencode"
          activity={tokenActivity}
          range={range}
          loading={activityLoading}
          ollamaSpeed={oc?.last_tokens_per_second ?? 0}
          endTimestamp={snapshot.timestamp}
          startTimestamp={snapshot.range_starts?.[range]}
        />
        <SignalsTable signals={signals} />
      </div>
    </>
  );
}
