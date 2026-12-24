import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOllamaRequests } from "../../hooks/useOllamaRequests";
import type { ThemeMode } from "../../hooks/useTheme";
import type { ConnectionState, OverviewSnapshot, TimeRange, TrendPoint } from "../../types/dashboard";
import { formatCompact, formatDuration, formatPercent } from "../../utils/format";
import { getRangeTokenTotal } from "../../utils/tokens";

interface HudViewProps {
  snapshot: OverviewSnapshot;
  history: TrendPoint[];
  range: TimeRange;
  connection: ConnectionState;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onRangeChange: (range: TimeRange) => void;
  onExit: () => void;
}

interface SpeedSample {
  label: string;
  value: number;
  meta?: string;
}

const ARC_CX = 130;
const ARC_CY = 118;
const ARC_R = 88;
const ARC_START = 145;
const ARC_SWEEP = 250;
const ARC_END = ARC_START + ARC_SWEEP;

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const s = polar(cx, cy, r, startDeg);
  const e = polar(cx, cy, r, endDeg);
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${endDeg - startDeg > 180 ? 1 : 0} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

function shortTime(ts: string): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  } catch {
    return ts;
  }
}

function semanticColor(percent: number, base: string): string {
  if (percent >= 92) return "#ef4444";
  if (percent >= 80) return "#f59e0b";
  return base;
}

export function HudView({
  snapshot,
  history,
  range,
  connection,
  theme,
  onToggleTheme,
  onRangeChange,
  onExit,
}: HudViewProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // 按 Esc 键快速退出 HUD 副屏模式
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onExit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onExit]);

  const ol = snapshot.ollama;
  const llama = snapshot.llama;
  const codex = snapshot.codex;
  const ag = snapshot.antigravity;
  const cc = snapshot.claude_code;
  const hw = snapshot.hardware;

  // 优先展示正在推理或在线的本地引擎（llama.cpp / Ollama）
  const llamaStreaming = Boolean(llama && (llama.inflight_requests > 0 || llama.tokens_per_second > 0));
  const olStreaming = ol.inflight_requests > 0 || ol.tokens_per_second > 0;
  const useLlamaPrimary = Boolean(
    llama && (llamaStreaming || (!olStreaming && llama.online && !ol.online))
  );
  const activeLocal = useLlamaPrimary && llama ? llama : ol;
  const activeLocalProvider: "ollama" | "llama" = useLlamaPrimary ? "llama" : "ollama";

  const isStreaming = activeLocal.inflight_requests > 0 || activeLocal.tokens_per_second > 0;
  const isEstimated = activeLocal.metric_precision === "estimated" && activeLocal.inflight_requests > 0;

  const refreshKey = `${activeLocal.completed_requests_today ?? 0}-${activeLocal.inflight_requests}`;
  const { requests } = useOllamaRequests(refreshKey, 20, activeLocalProvider);

  // 实时 1s 速率缓冲
  const [liveBuffer, setLiveBuffer] = useState<SpeedSample[]>([]);
  const lastTsRef = useRef("");
  useEffect(() => {
    if (!snapshot.timestamp || snapshot.timestamp === lastTsRef.current) return;
    lastTsRef.current = snapshot.timestamp;
    setLiveBuffer((prev) => {
      const next = [...prev, { label: shortTime(snapshot.timestamp), value: Number(activeLocal.tokens_per_second ?? 0) }];
      return next.length > 60 ? next.slice(-60) : next;
    });
  }, [snapshot.timestamp, activeLocal.tokens_per_second]);

  const { curveSamples, curveMode } = useMemo<{
    curveSamples: SpeedSample[];
    curveMode: "live" | "requests" | "history";
  }>(() => {
    const readSpeed = (p: TrendPoint) =>
      (useLlamaPrimary ? p.llama_tokens_per_second : p.ollama_tokens_per_second) ?? 0;
    if (isStreaming || liveBuffer.some((s) => s.value > 0)) {
      const padded =
        liveBuffer.length >= 12
          ? liveBuffer
          : [
              ...history.slice(-(24 - liveBuffer.length)).map((p) => ({
                label: shortTime(p.timestamp),
                value: readSpeed(p),
              })),
              ...liveBuffer,
            ];
      return { curveSamples: padded.slice(-48), curveMode: "live" };
    }
    const reqSamples: SpeedSample[] = [...requests]
      .reverse()
      .filter((r) => typeof r.tokens_per_second === "number" && r.tokens_per_second > 0 && r.tokens_per_second <= 2000)
      .slice(-20)
      .map((r) => ({
        label: shortTime(r.timestamp),
        value: Number(r.tokens_per_second ?? 0),
        meta: r.model,
      }));
    if (reqSamples.length >= 2) return { curveSamples: reqSamples, curveMode: "requests" };
    const histTail = history.slice(-36).map((p) => ({
      label: shortTime(p.timestamp),
      value: readSpeed(p),
    }));
    return {
      curveSamples: histTail.length >= 2 ? histTail : [{ label: "--", value: 0 }, { label: "--", value: 0 }],
      curveMode: "history",
    };
  }, [isStreaming, liveBuffer, history, requests, useLlamaPrimary]);

  const peakSpeed = Math.max(
    0,
    ...[
      activeLocal.tokens_per_second,
      activeLocal.last_tokens_per_second,
      ...curveSamples.map((s) => s.value),
    ].filter((v) => Number.isFinite(v) && v >= 0 && v <= 2000),
  );
  const nonZeroSpeeds = curveSamples.filter((s) => s.value > 0 && s.value <= 2000).map((s) => s.value);
  const avgSpeed = nonZeroSpeeds.length > 0 ? nonZeroSpeeds.reduce((a, b) => a + b, 0) / nonZeroSpeeds.length : 0;

  const gaugeMax = Math.min(500, Math.max(80, Math.ceil((Math.max(peakSpeed, 60) * 1.2) / 20) * 20));
  const displaySpeed = isStreaming ? activeLocal.tokens_per_second : 0;
  const arcPath = describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START, ARC_END);
  const arcLen = (ARC_SWEEP / 360) * 2 * Math.PI * ARC_R;
  const arcOffset = arcLen * (1 - Math.min(1, Math.max(0, displaySpeed / gaugeMax)));
  const lastMarker =
    !isStreaming && activeLocal.last_tokens_per_second > 0
      ? polar(ARC_CX, ARC_CY, ARC_R, ARC_START + Math.min(1, activeLocal.last_tokens_per_second / gaugeMax) * ARC_SWEEP)
      : null;

  // 曲线计算
  const curveW = 460;
  const curveH = 162;
  const padL = 34;
  const padR = 12;
  const padT = 14;
  const padB = 20;
  const plotW = curveW - padL - padR;
  const plotH = curveH - padT - padB;
  const curveMax = Math.max(10, Math.ceil((Math.max(...curveSamples.map((s) => s.value), 1) * 1.2) / 10) * 10);
  const curvePts = curveSamples.map((s, idx) => ({
    x: padL + (curveSamples.length > 1 ? (idx / (curveSamples.length - 1)) * plotW : plotW / 2),
    y: padT + (1 - Math.min(1, s.value / curveMax)) * plotH,
    sample: s,
  }));
  const curveLineD = curvePts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const curveAreaD = curvePts.length
    ? `${curveLineD} L ${curvePts[curvePts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${curvePts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
    : "";
  const avgY = avgSpeed > 0 ? padT + (1 - Math.min(1, avgSpeed / curveMax)) * plotH : null;

  // 五端 Token（扣减 Ollama 与 Claude Code 本地代理重叠部分）
  const olTotal = getRangeTokenTotal(ol, range);
  const llamaTotal = llama ? getRangeTokenTotal(llama, range) : 0;
  const codexTotal = getRangeTokenTotal(codex, range);
  const agTotal = getRangeTokenTotal(ag, range);
  const ccTotal = cc ? getRangeTokenTotal(cc, range) : 0;
  const overlapTotal = snapshot.token_overlap?.[range] ?? 0;
  const combined = Math.max(0, olTotal + llamaTotal + codexTotal + agTotal + ccTotal - overlapTotal);
  const safeDiv = Math.max(1, olTotal + llamaTotal + codexTotal + agTotal + ccTotal);

  const providers = [
    { key: "ag", name: "Antigravity", model: ag.model || "Gemini", tokens: agTotal, color: "#f59e0b" },
    { key: "codex", name: "Codex", model: codex.model || "Codex", tokens: codexTotal, color: "#a855f7" },
    { key: "cc", name: "Claude Code", model: cc?.model || "Claude", tokens: ccTotal, color: "#fb7185" },
    { key: "llama", name: "llama.cpp", model: llama?.model || "Local", tokens: llamaTotal, color: "#10b981" },
    { key: "ollama", name: "Ollama", model: ol.model || "Local", tokens: olTotal, color: "#06b6d4" },
  ];

  // 四联硬件实时波形（共享悬停游标）
  const [hwHoverIdx, setHwHoverIdx] = useState<number | null>(null);
  const hwTail = history.slice(-48);
  const ramPct = formatPercent(hw.ram_used_gb, hw.ram_total_gb);
  const vramPct = formatPercent(hw.vram_used_gb, hw.vram_total_gb);

  const hwChannels = [
    {
      key: "gpu",
      label: "GPU",
      sub: hw.gpu_available
        ? [
            hw.gpu_temperature_c !== null ? `${hw.gpu_temperature_c.toFixed(0)}°C` : null,
            hw.gpu_power_w !== null ? `${hw.gpu_power_w.toFixed(0)}W` : null,
            hw.gpu_name,
          ]
            .filter(Boolean)
            .join(" · ")
        : "N/A",
      val: hw.gpu_available ? hw.gpu_usage : 0,
      available: hw.gpu_available,
      values: hwTail.map((p) => p.gpu_usage ?? 0),
      baseColor: "#06b6d4",
    },
    {
      key: "vram",
      label: "VRAM",
      sub: hw.gpu_available ? `${hw.vram_used_gb.toFixed(1)} / ${hw.vram_total_gb.toFixed(0)} GB` : "N/A",
      val: hw.gpu_available ? vramPct : 0,
      available: hw.gpu_available,
      values: hwTail.map((p) => p.vram_usage ?? 0),
      baseColor: "#3b82f6",
    },
    {
      key: "cpu",
      label: "CPU",
      sub:
        hw.cpu_cores_physical && hw.cpu_cores_logical
          ? `${hw.cpu_cores_physical}C/${hw.cpu_cores_logical}T · ${(hw.cpu_frequency_mhz / 1000).toFixed(1)} GHz`
          : `${hw.cpu_frequency_mhz.toFixed(0)} MHz`,
      val: hw.cpu_usage,
      available: true,
      values: hwTail.map((p) => p.cpu_usage ?? 0),
      baseColor: "#22c55e",
    },
    {
      key: "ram",
      label: "RAM",
      sub: `${hw.ram_used_gb.toFixed(1)} / ${hw.ram_total_gb.toFixed(0)} GB`,
      val: ramPct,
      available: true,
      values: hwTail.map((p) => p.ram_usage ?? 0),
      baseColor: "#22c55e",
    },
  ];

  const ranges: TimeRange[] = ["24H", "7D", "30D"];

  return (
    <div className="hud-shell" role="region" aria-label={isZh ? "NeuroDeck HUD 副屏模式" : "NeuroDeck HUD Mode"}>
      <header className="hud-topbar">
        <div className="hud-topbar-left">
          <span className="hud-brand">NEURODECK</span>
          <span className="hud-tag">HUD</span>
          <span className={`hud-conn ${connection === "live" ? "is-live" : "is-warn"}`}>
            <i />
            {connection.toUpperCase()}
          </span>
          <span className="hud-model-pill" title={activeLocal.model}>
            {activeLocal.model || (isZh ? "等待模型加载" : "No model loaded")}
          </span>
        </div>

        <div className="hud-topbar-right">
          <span className="hud-uptime">
            {isZh ? "运行" : "UP"} {formatDuration(hw.uptime_seconds, i18n.resolvedLanguage)}
          </span>
          <time className="hud-clock">
            {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
          </time>
          <div className="range-picker">
            {ranges.map((r) => (
              <button
                key={r}
                type="button"
                className={`range-btn${range === r ? " is-active" : ""}`}
                onClick={() => onRangeChange(r)}
              >
                {r === "24H" ? (isZh ? "今日" : "Today") : r}
              </button>
            ))}
          </div>
          <button type="button" className="theme-toggle-btn" onClick={onToggleTheme}>
            {theme === "dark" ? (isZh ? "明亮" : "Light") : isZh ? "暗黑" : "Dark"}
          </button>
          <button type="button" className="hud-exit-btn" onClick={onExit}>
            {isZh ? "退出副屏 (Esc)" : "Exit HUD (Esc)"}
          </button>
        </div>
      </header>

      <div className="hud-grid">
        {/* 上半区：速率表盘 + 速度曲线 + 三端 Token 汇总 */}
        <div className="hud-top-row">
          {/* 1. 速率表盘 */}
          <article className="hud-card hud-gauge-card">
            <div className="hud-card-head">
              <span>{isZh ? "生成速度 · TOKEN SPEED" : "TOKEN SPEED"}</span>
              <span className={`cockpit-pill ${isStreaming ? "is-live" : activeLocal.online ? "is-idle" : "is-offline"}`}>
                <span className="cockpit-pill-dot" />
                {isStreaming ? (isZh ? "生成中" : "LIVE") : activeLocal.online ? (isZh ? "待命" : "IDLE") : (isZh ? "离线" : "OFF")}
              </span>
            </div>

            <div className="hud-gauge-wrap">
              <svg viewBox="0 0 260 186" className="hud-gauge-svg">
                <defs>
                  <linearGradient id={`hud-arc-${uid}`} x1="0%" y1="100%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#0ea5e9" />
                    <stop offset="55%" stopColor="#06b6d4" />
                    <stop offset="100%" stopColor="#22c55e" />
                  </linearGradient>
                </defs>
                <path d={arcPath} fill="none" stroke="var(--v-svg-track)" strokeWidth="12" strokeLinecap="round" />
                <path
                  d={arcPath}
                  fill="none"
                  stroke={`url(#hud-arc-${uid})`}
                  strokeWidth="12"
                  strokeLinecap="round"
                  strokeDasharray={arcLen}
                  strokeDashoffset={arcOffset}
                  style={{ transition: "stroke-dashoffset 0.35s cubic-bezier(0.16, 1, 0.3, 1)" }}
                />
                {lastMarker ? (
                  <circle cx={lastMarker.x} cy={lastMarker.y} r="4" fill="var(--v-card)" stroke="var(--v-cyan)" strokeWidth="2" />
                ) : null}
              </svg>
              <div className="hud-gauge-center">
                <strong className={isStreaming ? "is-live" : "is-idle"}>
                  {isEstimated ? "~" : ""}
                  {displaySpeed.toFixed(1)}
                </strong>
                <span>TOKENS / SEC</span>
                <small>
                  {isStreaming
                    ? `~${formatCompact(activeLocal.live_output_tokens)} tok`
                    : activeLocal.last_tokens_per_second > 0
                      ? `${isZh ? "上次" : "LAST"} ${activeLocal.last_tokens_per_second.toFixed(1)} T/s`
                      : "PROXY :11435"}
                </small>
              </div>
            </div>

            <div className="hud-mini-stats">
              <div>
                <span>{isZh ? "近期峰值" : "Peak"}</span>
                <strong>{peakSpeed > 0 ? `${peakSpeed.toFixed(1)} T/s` : "—"}</strong>
              </div>
              <div>
                <span>{isZh ? "平均速率" : "Avg"}</span>
                <strong>{avgSpeed > 0 ? `${avgSpeed.toFixed(1)} T/s` : "—"}</strong>
              </div>
              <div>
                <span>{isZh ? "并发" : "In-flight"}</span>
                <strong>{activeLocal.inflight_requests}</strong>
              </div>
            </div>
          </article>

          {/* 2. 速度曲线 */}
          <article className="hud-card hud-curve-card">
            <div className="hud-card-head">
              <span>
                {curveMode === "live"
                  ? isZh
                    ? "实时速度曲线"
                    : "LIVE SPEED WAVEFORM"
                  : isZh
                    ? `近期请求速度轨迹 (${curveSamples.length})`
                    : `RECENT REQUEST SPEEDS (${curveSamples.length})`}
              </span>
              <span className="hud-accent-val">
                {curvePts.at(-1) ? `${curvePts.at(-1)!.sample.value.toFixed(1)} T/s` : "0.0 T/s"}
              </span>
            </div>

            <div className="hud-curve-body">
              <svg viewBox={`0 0 ${curveW} ${curveH}`} className="hud-curve-svg">
                <defs>
                  <linearGradient id={`hud-curve-${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.01" />
                  </linearGradient>
                </defs>
                {[0, 0.5, 1].map((t) => {
                  const y = padT + (1 - t) * plotH;
                  return (
                    <g key={t}>
                      <line x1={padL} y1={y} x2={curveW - padR} y2={y} stroke="var(--v-svg-grid)" strokeDasharray={t === 0 ? undefined : "3 3"} />
                      <text x={padL - 8} y={y + 3.5} textAnchor="end" className="curve-axis-label">
                        {Math.round(curveMax * t)}
                      </text>
                    </g>
                  );
                })}
                {avgY !== null ? (
                  <line x1={padL} y1={avgY} x2={curveW - padR} y2={avgY} stroke="rgba(34,197,94,0.45)" strokeDasharray="4 4" />
                ) : null}
                {curveAreaD ? <path d={curveAreaD} fill={`url(#hud-curve-${uid})`} /> : null}
                {curveLineD ? <path d={curveLineD} fill="none" stroke="#06b6d4" strokeWidth="2.2" strokeLinejoin="round" /> : null}
                {curvePts.at(-1) ? (
                  <circle cx={curvePts.at(-1)!.x} cy={curvePts.at(-1)!.y} r="4" fill="#06b6d4" stroke="#ffffff" strokeWidth="1.5" />
                ) : null}
                {curvePts.length > 0 ? (
                  <>
                    <text x={padL} y={curveH - 4} textAnchor="start" className="curve-axis-label">
                      {curvePts[0].sample.label}
                    </text>
                    <text x={curveW - padR} y={curveH - 4} textAnchor="end" className="curve-axis-label">
                      {curvePts[curvePts.length - 1].sample.label}
                    </text>
                  </>
                ) : null}
              </svg>
            </div>
          </article>

          {/* 3. 四端 Token 总览卡 */}
          <article className="hud-card hud-tokens-card">
            <div className="hud-card-head">
              <span>{isZh ? `${range === "24H" ? "今日" : range} 四端 TOKEN` : `${range} TOKEN VOLUME`}</span>
              <span className="hud-accent-val">{formatCompact(combined)}</span>
            </div>

            <div className="hud-tokens-total">
              <strong>{formatCompact(combined)}</strong>
              <span>{isZh ? "Ollama + Codex + Antigravity + Claude Code" : "All 4 Engines Combined"}</span>
            </div>

            <div className="hud-provider-bars">
              {providers.map((p) => {
                const pct = combined > 0 ? Math.round((p.tokens / safeDiv) * 100) : 0;
                return (
                  <div className="hud-provider-row" key={p.key}>
                    <div className="hud-provider-head">
                      <span className="hud-provider-name">
                        <i style={{ backgroundColor: p.color }} />
                        {p.name}
                        <small title={p.model}>{p.model}</small>
                      </span>
                      <strong>
                        {formatCompact(p.tokens)} <em>{pct}%</em>
                      </strong>
                    </div>
                    <div className="hud-bar-track">
                      <div className="hud-bar-fill" style={{ width: `${pct}%`, backgroundColor: p.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </article>
        </div>

        {/* 下半区：四联硬件任务管理器波形（GPU / VRAM / CPU / RAM） */}
        <div className="hud-hw-row" onMouseLeave={() => setHwHoverIdx(null)}>
          {hwChannels.map((ch) => {
            const vals = ch.values.length >= 2 ? ch.values : [ch.val, ch.val];
            const activeVal = hwHoverIdx !== null && vals[hwHoverIdx] !== undefined ? vals[hwHoverIdx] : ch.val;
            const stroke = semanticColor(activeVal, ch.baseColor);
            const w = 260;
            const h = 92;
            const pts = vals.map((v, i) => ({
              x: (i / Math.max(1, vals.length - 1)) * w,
              y: 6 + (1 - Math.min(100, Math.max(0, v)) / 100) * (h - 12),
            }));
            const lD = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
            const aD = `${lD} L ${w} ${h} L 0 ${h} Z`;
            const hPt = hwHoverIdx !== null && pts[hwHoverIdx] ? pts[hwHoverIdx] : null;

            return (
              <article className="hud-card hud-hw-tile" key={ch.key}>
                <div className="hud-hw-head">
                  <div>
                    <span className="hud-hw-label">
                      <i style={{ backgroundColor: stroke }} />
                      {ch.label}
                    </span>
                    <small title={ch.sub}>{ch.sub}</small>
                  </div>
                  <strong style={{ color: activeVal >= 80 ? stroke : "var(--v-ink)" }}>
                    {ch.available ? `${activeVal.toFixed(0)}%` : "—"}
                  </strong>
                </div>

                <svg
                  viewBox={`0 0 ${w} ${h}`}
                  preserveAspectRatio="none"
                  className="hud-hw-svg"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (rect.width <= 0) return;
                    const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    setHwHoverIdx(Math.round(rel * (pts.length - 1)));
                  }}
                >
                  <defs>
                    <linearGradient id={`hud-hw-${uid}-${ch.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={stroke} stopOpacity="0.25" />
                      <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  {[0.25, 0.5, 0.75].map((r) => (
                    <line key={r} x1={0} y1={r * h} x2={w} y2={r * h} stroke="var(--v-svg-grid)" />
                  ))}
                  {[1, 2, 3, 4].map((n) => (
                    <line key={n} x1={(n / 5) * w} y1={0} x2={(n / 5) * w} y2={h} stroke="var(--v-svg-grid-v)" />
                  ))}
                  <path d={aD} fill={`url(#hud-hw-${uid}-${ch.key})`} />
                  <path d={lD} fill="none" stroke={stroke} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
                  {hPt ? (
                    <>
                      <line x1={hPt.x} y1={0} x2={hPt.x} y2={h} stroke="var(--v-svg-scrubber)" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                      <circle cx={hPt.x} cy={hPt.y} r="3.2" fill={stroke} stroke="#ffffff" strokeWidth="1.3" />
                    </>
                  ) : null}
                </svg>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
