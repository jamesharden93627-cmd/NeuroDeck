import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  DashboardView,
  OllamaProxyStatus,
  OllamaRequestRecord,
  OverviewSnapshot,
  TimeRange,
  TrendPoint,
} from "../../types/dashboard";
import { formatCompact, formatPercent } from "../../utils/format";
import { getRangeUsage } from "../../utils/tokens";

interface OllamaCockpitProps {
  snapshot: OverviewSnapshot;
  history: TrendPoint[];
  requests: OllamaRequestRecord[];
  proxyStatus: OllamaProxyStatus | null;
  range: TimeRange;
  provider?: "ollama" | "llama";
  onNavigate?: (view: DashboardView) => void;
}

interface SpeedSample {
  label: string;
  value: number;
  meta?: string;
}

const ARC_CX = 140;
const ARC_CY = 128;
const ARC_R = 94;
const ARC_START_DEG = 145;
const ARC_SWEEP_DEG = 250;
const ARC_END_DEG = ARC_START_DEG + ARC_SWEEP_DEG;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function formatShortTime(ts: string): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  } catch {
    return ts;
  }
}

export function OllamaCockpit({
  snapshot,
  history,
  requests,
  proxyStatus,
  range,
  provider = "ollama",
  onNavigate,
}: OllamaCockpitProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");
  const isLlama = provider === "llama";
  const defaultPort = isLlama ? "11437" : "11435";
  const engineName = isLlama ? "llama.cpp" : "Ollama";

  const ol = (isLlama ? snapshot.llama : snapshot.ollama) ?? snapshot.ollama;
  const hw = snapshot.hardware;
  const rangeUsage = getRangeUsage(ol, range);
  const isStreaming = ol.inflight_requests > 0 || ol.tokens_per_second > 0;
  const isEstimated = ol.metric_precision === "estimated" && ol.inflight_requests > 0;

  // 实时 1s 速率环形缓冲，捕获短时流式生成脉冲
  const [liveBuffer, setLiveBuffer] = useState<SpeedSample[]>([]);
  const lastSampleTsRef = useRef<string>("");

  useEffect(() => {
    if (!snapshot.timestamp || snapshot.timestamp === lastSampleTsRef.current) return;
    lastSampleTsRef.current = snapshot.timestamp;
    const speed = Number(ol.tokens_per_second ?? 0);
    setLiveBuffer((prev) => {
      const next = [...prev, { label: formatShortTime(snapshot.timestamp), value: speed }];
      return next.length > 60 ? next.slice(-60) : next;
    });
  }, [snapshot.timestamp, ol.tokens_per_second]);

  // 复制代理地址交互
  const [copiedUrl, setCopiedUrl] = useState(false);
  const proxyUrl = useMemo(() => {
    const raw = proxyStatus?.proxy_url || `http://127.0.0.1:${defaultPort}`;
    if (raw.includes("0.0.0.0")) {
      const host = window.location.hostname || "127.0.0.1";
      return raw.replace("0.0.0.0", host);
    }
    return raw;
  }, [proxyStatus?.proxy_url, defaultPort]);

  const handleCopyProxy = async () => {
    try {
      await navigator.clipboard.writeText(proxyUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  // 构建速度曲线序列：优先展示活跃实时脉冲；空闲时自动回退展示近期请求实测速率轨迹，避免整图全零空荡
  const { curveSamples, curveMode } = useMemo<{
    curveSamples: SpeedSample[];
    curveMode: "live" | "requests" | "history";
  }>(() => {
    const liveHasSignal = liveBuffer.some((s) => s.value > 0);
    if (isStreaming || liveHasSignal) {
      const padded =
        liveBuffer.length >= 12
          ? liveBuffer
          : [
              ...history.slice(-(24 - liveBuffer.length)).map((p) => ({
                label: formatShortTime(p.timestamp),
                value: (isLlama ? p.llama_tokens_per_second : p.ollama_tokens_per_second) ?? 0,
              })),
              ...liveBuffer,
            ];
      return { curveSamples: padded.slice(-48), curveMode: "live" as const };
    }

    const reqSpeedSamples: SpeedSample[] = [...requests]
      .reverse()
      .filter((r) => typeof r.tokens_per_second === "number" && r.tokens_per_second > 0 && r.tokens_per_second <= 2000)
      .slice(-24)
      .map((r) => ({
        label: formatShortTime(r.timestamp),
        value: Number(r.tokens_per_second ?? 0),
        meta: r.model,
      }));

    if (reqSpeedSamples.length >= 2) {
      return { curveSamples: reqSpeedSamples, curveMode: "requests" as const };
    }

    const histTail = history.slice(-36).map((p) => ({
      label: formatShortTime(p.timestamp),
      value: (isLlama ? p.llama_tokens_per_second : p.ollama_tokens_per_second) ?? 0,
    }));
    return {
      curveSamples: histTail.length >= 2 ? histTail : [{ label: "--", value: 0 }, { label: "--", value: 0 }],
      curveMode: "history" as const,
    };
  }, [liveBuffer, isStreaming, history, requests]);

  const peakSpeed = useMemo(() => {
    const vals = [
      ol.tokens_per_second,
      ol.last_tokens_per_second,
      ...curveSamples.map((s) => s.value),
      ...requests.map((r) => r.tokens_per_second ?? 0),
    ].filter((v) => Number.isFinite(v) && v >= 0 && v <= 2000);
    return Math.max(0, ...vals);
  }, [ol.tokens_per_second, ol.last_tokens_per_second, curveSamples, requests]);

  const avgSpeed = useMemo(() => {
    const nonZero = curveSamples.filter((s) => s.value > 0 && s.value <= 2000).map((s) => s.value);
    if (nonZero.length === 0) return 0;
    return nonZero.reduce((acc, v) => acc + v, 0) / nonZero.length;
  }, [curveSamples]);

  // 仪表盘动态刻度上限（80 ~ 500 T/s，按 20 取整，避免异常尖峰拉爆表盘）
  const gaugeMax = Math.min(
    500,
    Math.max(80, Math.ceil((Math.max(peakSpeed, ol.tokens_per_second, 60) * 1.2) / 20) * 20),
  );
  const displaySpeed = isStreaming ? ol.tokens_per_second : 0;
  const gaugeRatio = Math.min(1, Math.max(0, displaySpeed / gaugeMax));
  const lastMarkerRatio =
    !isStreaming && ol.last_tokens_per_second > 0
      ? Math.min(1, Math.max(0, ol.last_tokens_per_second / gaugeMax))
      : null;

  const arcPath = describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG, ARC_END_DEG);
  const arcLength = (ARC_SWEEP_DEG / 360) * 2 * Math.PI * ARC_R;
  const arcDashOffset = arcLength * (1 - gaugeRatio);

  // 仪表盘刻度线（21 条，每 5% 一格，每 25% 加长）
  const ticks = useMemo(() => {
    return Array.from({ length: 21 }, (_, idx) => {
      const ratio = idx / 20;
      const deg = ARC_START_DEG + ratio * ARC_SWEEP_DEG;
      const isMajor = idx % 5 === 0;
      const outer = polarToCartesian(ARC_CX, ARC_CY, ARC_R + 13, deg);
      const inner = polarToCartesian(ARC_CX, ARC_CY, ARC_R + (isMajor ? 6 : 9), deg);
      return { x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y, isMajor };
    });
  }, []);

  const lastMarkerPt =
    lastMarkerRatio !== null
      ? polarToCartesian(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG + lastMarkerRatio * ARC_SWEEP_DEG)
      : null;

  const startLabelPt = polarToCartesian(ARC_CX, ARC_CY, ARC_R + 14, ARC_START_DEG + 12);
  const endLabelPt = polarToCartesian(ARC_CX, ARC_CY, ARC_R + 14, ARC_END_DEG - 12);

  // 右侧速度曲线交互
  const curveSvgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const curveWidth = 480;
  const curveHeight = 176;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const plotW = curveWidth - padL - padR;
  const plotH = curveHeight - padT - padB;

  const curveMax = Math.max(
    10,
    Math.ceil((Math.max(...curveSamples.map((s) => s.value), 1) * 1.2) / 10) * 10
  );

  const curvePoints = curveSamples.map((s, idx) => {
    const x = padL + (curveSamples.length > 1 ? (idx / (curveSamples.length - 1)) * plotW : plotW / 2);
    const y = padT + (1 - Math.min(1, s.value / curveMax)) * plotH;
    return { x, y, sample: s };
  });

  const lineD = curvePoints.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const areaD =
    curvePoints.length > 0
      ? `${lineD} L ${curvePoints[curvePoints.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${curvePoints[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : "";

  const avgY = avgSpeed > 0 ? padT + (1 - Math.min(1, avgSpeed / curveMax)) * plotH : null;

  const handleCurveMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!curveSvgRef.current || curvePoints.length < 2) return;
    const rect = curveSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * curveWidth;
    const rel = Math.max(0, Math.min(1, (svgX - padL) / plotW));
    setHoverIdx(Math.round(rel * (curvePoints.length - 1)));
  };

  const activePoint = hoverIdx !== null && curvePoints[hoverIdx] ? curvePoints[hoverIdx] : null;
  const lastPoint = curvePoints[curvePoints.length - 1];

  const contextPct = formatPercent(ol.context_used, ol.context_size);
  const vramPct = formatPercent(hw.vram_used_gb, hw.vram_total_gb);

  return (
    <section className="ollama-cockpit" aria-label={isZh ? `${engineName} 实时推理驾驶舱` : `${engineName} Inference Cockpit`}>
      <div className="ollama-cockpit-grid">
        {/* 左卡：无遮挡弧形速度仪表盘 */}
        <article className="cockpit-card cockpit-gauge-card">
          <div className="cockpit-card-head">
            <span className="cockpit-eyebrow">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9">
                <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" strokeLinejoin="round" />
              </svg>
              {isZh ? "生成速度 · TOKEN SPEED" : "GENERATION SPEED"}
            </span>
            <span className={`cockpit-pill ${isStreaming ? "is-live" : ol.online ? "is-idle" : "is-offline"}`}>
              <span className="cockpit-pill-dot" />
              {isStreaming
                ? isZh
                  ? `生成中 · ${Math.max(1, ol.inflight_requests)} 并发`
                  : `LIVE · ${Math.max(1, ol.inflight_requests)} ACTIVE`
                : ol.online
                  ? isZh
                    ? "空闲待命"
                    : "IDLE READY"
                  : isZh
                    ? "服务离线"
                    : "OFFLINE"}
            </span>
          </div>

          <div className="cockpit-gauge-wrap">
            <svg viewBox="0 0 280 202" className="cockpit-gauge-svg" role="img" aria-label={`${displaySpeed.toFixed(1)} tokens per second`}>
              <defs>
                <linearGradient id={`gauge-grad-${uid}`} x1="0%" y1="100%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#0ea5e9" />
                  <stop offset="55%" stopColor="#06b6d4" />
                  <stop offset="100%" stopColor="#22c55e" />
                </linearGradient>
                <filter id={`gauge-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="3.5" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* 外圈精细刻度 */}
              {ticks.map((tk, i) => (
                <line
                  key={i}
                  x1={tk.x1}
                  y1={tk.y1}
                  x2={tk.x2}
                  y2={tk.y2}
                  stroke={tk.isMajor ? "var(--v-svg-tick)" : "var(--v-svg-tick-minor)"}
                  strokeWidth={tk.isMajor ? "1.4" : "1"}
                  strokeLinecap="round"
                />
              ))}

              {/* 轨道底弧 */}
              <path
                d={arcPath}
                fill="none"
                stroke="var(--v-svg-track)"
                strokeWidth="12"
                strokeLinecap="round"
              />

              {/* 实时速率进度弧 */}
              <path
                d={arcPath}
                fill="none"
                stroke={`url(#gauge-grad-${uid})`}
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={arcLength}
                strokeDashoffset={arcDashOffset}
                filter={isStreaming ? `url(#gauge-glow-${uid})` : undefined}
                style={{ transition: "stroke-dashoffset 0.35s cubic-bezier(0.16, 1, 0.3, 1)" }}
              />

              {/* 空闲时标记上次速率位置 */}
              {lastMarkerPt && (
                <circle
                  cx={lastMarkerPt.x}
                  cy={lastMarkerPt.y}
                  r="4"
                  fill="var(--v-card)"
                  stroke="var(--v-cyan)"
                  strokeWidth="2"
                />
              )}

              {/* 刻度起点与终点文字 */}
              <text x={startLabelPt.x} y={startLabelPt.y + 8} textAnchor="middle" className="gauge-bound-label">
                0
              </text>
              <text x={endLabelPt.x} y={endLabelPt.y + 8} textAnchor="middle" className="gauge-bound-label">
                {gaugeMax}
              </text>
            </svg>

            {/* 无遮挡中心数字区 */}
            <div className="cockpit-gauge-center">
              <div className={`cockpit-gauge-value ${isStreaming ? "is-live" : "is-idle"}`}>
                {isEstimated ? "~" : ""}
                {displaySpeed.toFixed(1)}
              </div>
              <div className="cockpit-gauge-unit">TOKENS / SEC</div>
              <div className="cockpit-gauge-hint">
                {isStreaming
                  ? isZh
                    ? `本次已生成 ~${formatCompact(ol.live_output_tokens)}`
                    : `~${formatCompact(ol.live_output_tokens)} generated`
                  : ol.last_tokens_per_second > 0
                    ? isZh
                      ? `上次实测 ${ol.last_tokens_per_second.toFixed(1)} tok/s`
                      : `Last exact ${ol.last_tokens_per_second.toFixed(1)} tok/s`
                    : isZh
                      ? `等待 ${defaultPort} 代理请求`
                      : "Awaiting proxy traffic"}
              </div>
            </div>
          </div>

          <div className="cockpit-mini-row">
            <div className="cockpit-mini-item">
              <span>{isZh ? "上次速度" : "Last Speed"}</span>
              <strong>{ol.last_tokens_per_second > 0 ? `${ol.last_tokens_per_second.toFixed(1)} tok/s` : "—"}</strong>
            </div>
            <div className="cockpit-mini-item">
              <span>{isZh ? "近期峰值" : "Recent Peak"}</span>
              <strong>{peakSpeed > 0 ? `${peakSpeed.toFixed(1)} tok/s` : "—"}</strong>
            </div>
            <div className="cockpit-mini-item">
              <span>{isZh ? `${range === "24H" ? "今日" : range} 请求` : `${range} Reqs`}</span>
              <strong>{rangeUsage.interactions}</strong>
            </div>
          </div>
        </article>

        {/* 右卡：带刻度与均线的实时/请求速度曲线 */}
        <article className="cockpit-card cockpit-curve-card">
          <div className="cockpit-card-head">
            <span className="cockpit-eyebrow">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9">
                <path d="M3 17 9 11l4 4 8-8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {curveMode === "live"
                ? isZh
                  ? "速度曲线 · 实时流式采样"
                  : "SPEED CURVE · LIVE STREAM"
                : curveMode === "requests"
                  ? isZh
                    ? `速度曲线 · 近 ${curveSamples.length} 次完成请求`
                    : `SPEED CURVE · LAST ${curveSamples.length} REQUESTS`
                  : isZh
                    ? "速度曲线 · 近期采样"
                    : "SPEED CURVE · RECENT"}
            </span>
            <div className="cockpit-curve-meta">
              {avgSpeed > 0 ? (
                <span className="cockpit-meta-chip">
                  {isZh ? "均值" : "AVG"} {avgSpeed.toFixed(1)} T/s
                </span>
              ) : null}
              <span className="cockpit-meta-chip is-accent">
                {activePoint
                  ? `${activePoint.sample.value.toFixed(1)} T/s`
                  : lastPoint
                    ? `${lastPoint.sample.value.toFixed(1)} T/s`
                    : "0.0 T/s"}
              </span>
            </div>
          </div>

          <div className="cockpit-curve-wrap" onMouseLeave={() => setHoverIdx(null)}>
            {activePoint && (
              <div
                className="cockpit-curve-tooltip"
                style={{ left: `${(activePoint.x / curveWidth) * 100}%` }}
              >
                <strong>{activePoint.sample.value.toFixed(1)} tok/s</strong>
                <span>
                  {activePoint.sample.meta ? `${activePoint.sample.meta} · ` : ""}
                  {activePoint.sample.label}
                </span>
              </div>
            )}

            <svg
              ref={curveSvgRef}
              viewBox={`0 0 ${curveWidth} ${curveHeight}`}
              className="cockpit-curve-svg"
              onMouseMove={handleCurveMove}
              role="img"
              aria-label={isZh ? "Ollama 生成速度曲线" : "Ollama generation speed chart"}
            >
              <defs>
                <linearGradient id={`curve-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Y 轴网格与刻度 */}
              {[0, 0.5, 1].map((t) => {
                const y = padT + (1 - t) * plotH;
                const val = Math.round(curveMax * t);
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={curveWidth - padR}
                      y2={y}
                      stroke="var(--v-svg-grid)"
                      strokeDasharray={t === 0 ? undefined : "3 3"}
                    />
                    <text x={padL - 8} y={y + 3.5} textAnchor="end" className="curve-axis-label">
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* 均值参考虚线 */}
              {avgY !== null && (
                <line
                  x1={padL}
                  y1={avgY}
                  x2={curveWidth - padR}
                  y2={avgY}
                  stroke="rgba(34, 197, 94, 0.45)"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
              )}

              {/* 曲线面积与描边 */}
              {areaD && <path d={areaD} fill={`url(#curve-area-${uid})`} />}
              {lineD && (
                <path
                  d={lineD}
                  fill="none"
                  stroke="#06b6d4"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}

              {/* 悬停指示或末端锚点 */}
              {activePoint ? (
                <>
                  <line
                    x1={activePoint.x}
                    y1={padT}
                    x2={activePoint.x}
                    y2={padT + plotH}
                    stroke="var(--v-svg-scrubber)"
                    strokeDasharray="2 2"
                  />
                  <circle cx={activePoint.x} cy={activePoint.y} r="4.5" fill="#06b6d4" stroke="#fff" strokeWidth="1.8" />
                </>
              ) : lastPoint ? (
                <circle cx={lastPoint.x} cy={lastPoint.y} r="3.5" fill="#06b6d4" stroke="#0f172a" strokeWidth="1.5" />
              ) : null}

              {/* X 轴起止时间 */}
              {curvePoints.length > 0 && (
                <>
                  <text x={padL} y={curveHeight - 5} textAnchor="start" className="curve-axis-label">
                    {curvePoints[0].sample.label}
                  </text>
                  <text x={curveWidth - padR} y={curveHeight - 5} textAnchor="end" className="curve-axis-label">
                    {curvePoints[curvePoints.length - 1].sample.label}
                  </text>
                </>
              )}
            </svg>
          </div>
        </article>
      </div>

      {/* 中段统一资源条：代理地址 + 上下文窗口 + 关联显存（无重复大卡片） */}
      <div className="cockpit-resource-bar">
        <div className="cockpit-res-block">
          <span className="cockpit-res-label">{isZh ? `代理接入地址（支持局域网 :${defaultPort}）` : `Proxy Endpoint (LAN :${defaultPort})`}</span>
          <div className="cockpit-proxy-row">
            <code className="cockpit-proxy-code">{proxyUrl}</code>
            <button type="button" className="cockpit-copy-btn" onClick={() => void handleCopyProxy()}>
              {copiedUrl ? (isZh ? "已复制" : "Copied") : isZh ? "复制" : "Copy"}
            </button>
          </div>
        </div>

        <div className="cockpit-res-block">
          <div className="cockpit-res-head">
            <span className="cockpit-res-label">{isZh ? "上下文窗口占用" : "Context Window"}</span>
            <span className="cockpit-res-num">
              {ol.context_size > 0
                ? `${formatCompact(ol.context_used)} / ${formatCompact(ol.context_size)} (${contextPct.toFixed(0)}%)`
                : "—"}
            </span>
          </div>
          <div className="cockpit-progress-track">
            <div className="cockpit-progress-fill is-cyan" style={{ width: `${contextPct}%` }} />
          </div>
        </div>

        <button
          type="button"
          className="cockpit-res-block is-clickable"
          onClick={() => onNavigate?.("hardware")}
          title={isZh ? "点击查看硬件遥测" : "Open Hardware Telemetry"}
        >
          <div className="cockpit-res-head">
            <span className="cockpit-res-label">
              {hw.gpu_available ? `VRAM · ${hw.gpu_name}` : isZh ? "显存占用" : "GPU VRAM"}
            </span>
            <span className="cockpit-res-num">
              {hw.gpu_available
                ? `${hw.vram_used_gb.toFixed(1)} / ${hw.vram_total_gb.toFixed(1)} GB · GPU ${hw.gpu_usage.toFixed(0)}%`
                : "—"}
            </span>
          </div>
          <div className="cockpit-progress-track">
            <div
              className={`cockpit-progress-fill ${vramPct >= 90 ? "is-danger" : vramPct >= 75 ? "is-warn" : "is-emerald"}`}
              style={{ width: `${vramPct}%` }}
            />
          </div>
        </button>
      </div>
    </section>
  );
}
