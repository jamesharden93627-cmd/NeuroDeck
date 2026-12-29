import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TimeRange, TokenActivityPoint } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";
import { maxGapMsForRange, splitSeriesByGaps } from "../../utils/historyGaps";
import { rangeStart } from "../../utils/timeRanges";
import { activityToTokenVolume, niceTokenCeiling } from "../../utils/tokenVolume";
import { formatAccountingBoundary, recordedTokenTotals } from "../../utils/usagePresentation";

interface TokenChartProps {
  activity: TokenActivityPoint[];
  range: TimeRange;
  loading: boolean;
  ollamaSpeed: number;
  endTimestamp: string;
  startTimestamp?: string;
  mode?: "overview" | "ollama" | "llama" | "codex" | "antigravity" | "claude_code" | "opencode";
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "2-digit",
  day: "2-digit",
});

/** 功能：刻度始终覆盖完整选择范围，数据不足时会自然留白而不是被拉伸铺满。 */
function buildAxisLabels(range: TimeRange, startTime: number, endTime: number, nowLabel: string): string[] {
  return Array.from({ length: 6 }, (_, index) => {
    if (index === 5) return nowLabel;
    const timestamp = new Date(startTime + (index / 5) * (endTime - startTime));
    return range === "24H" ? timeFormatter.format(timestamp) : dateFormatter.format(timestamp);
  });
}

function formatBucketLabel(timestamp: string, range: TimeRange): string {
  const dt = new Date(timestamp);
  if (Number.isNaN(dt.getTime())) return timestamp;
  return range === "24H" ? timeFormatter.format(dt) : dateFormatter.format(dt);
}

interface ChartLineProps {
  segments: string[];
  className: string;
  dashArray?: string;
}

function ChartLine({ segments, className, dashArray }: ChartLineProps) {
  return (
    <>
      {segments.map((points, idx) => (
        <polyline
          key={idx}
          className={className}
          points={points}
          strokeDasharray={dashArray}
        />
      ))}
    </>
  );
}

/**
 * 功能：支持「分时段柱状增量」与「范围累计曲线」双视图切换，并提供悬停标尺与精确 Tooltip。
 * 两种视图共享同一份事件账本水位，不会出现跨接口瞬时差额。
 */
export function TokenChart({
  activity,
  range,
  loading,
  ollamaSpeed,
  endTimestamp,
  startTimestamp,
  mode = "overview",
}: TokenChartProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const [chartType, setChartType] = useState<"bar" | "line">("bar");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const chart = useMemo(() => {
    const width = 900;
    const height = 250;
    const paddingY = 12;
    const parsedEndTime = new Date(endTimestamp).getTime();
    const activityEnd = new Date(activity.at(-1)?.timestamp ?? "").getTime();
    const endTime = Math.max(Number.isFinite(parsedEndTime) ? parsedEndTime : 0, Number.isFinite(activityEnd) ? activityEnd : 0);
    const startTime = rangeStart(range, endTime, startTimestamp);
    const rangeMs = Math.max(1, endTime - startTime);
    const safe = activity.filter((point) => {
      const timestamp = new Date(point.timestamp).getTime();
      return Number.isFinite(timestamp) && timestamp >= startTime && timestamp <= endTime;
    });

    const maxGapMs = maxGapMsForRange(range);
    const buildSegments = <T extends { x: number; y: number; timestamp: string }>(coords: T[]) => {
      const chunks = splitSeriesByGaps(coords, (pt) => Date.parse(pt.timestamp), maxGapMs);
      const lineSegments = chunks.map((chunk) =>
        chunk.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" "),
      );
      const areas = chunks
        .filter((chunk) => chunk.length >= 2)
        .map((chunk) => {
          const pts = chunk.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
          return `${chunk[0].x.toFixed(2)},${height} ${pts} ${chunk[chunk.length - 1].x.toFixed(2)},${height}`;
        });
      return { lineSegments, areas };
    };

    const toNormalizedSeries = (select: (point: TokenActivityPoint) => number) => {
      const values = safe.map(select);
      const min = values.length ? Math.min(...values) : 0;
      const max = values.length ? Math.max(...values) : 0;
      const span = max - min;
      const coordinates = safe.map((point) => {
        const timestamp = new Date(point.timestamp).getTime();
        const x = Math.min(width, Math.max(0, ((timestamp - startTime) / rangeMs) * width));
        const ratio = span > 0 ? (select(point) - min) / span : 0.5;
        const y = height - paddingY - ratio * (height - paddingY * 2);
        return { x, y, value: select(point), timestamp: point.timestamp };
      });
      const { lineSegments, areas } = buildSegments(coordinates);
      return {
        segments: lineSegments,
        areas,
        coordinates,
      };
    };

    const detailSelect = mode === "ollama"
      ? (point: TokenActivityPoint) => point.ollama_tokens
      : mode === "llama"
        ? (point: TokenActivityPoint) => point.llama_tokens ?? 0
        : mode === "codex"
          ? (point: TokenActivityPoint) => point.codex_tokens
          : mode === "claude_code"
            ? (point: TokenActivityPoint) => point.claude_code_tokens ?? 0
            : mode === "opencode"
              ? (point: TokenActivityPoint) => point.opencode_tokens ?? 0
              : (point: TokenActivityPoint) => point.antigravity_tokens ?? 0;

    const detailValues = mode === "overview" ? [] : safe.map(detailSelect);
    const detailMin = detailValues.length ? Math.min(...detailValues) : 0;
    const detailMax = detailValues.length ? Math.max(...detailValues) : 0;
    const detailSpan = detailMax - detailMin;
    const detailPadding = detailSpan > 0 ? detailSpan * 0.08 : Math.max(detailMax * 0.04, 1);
    const detailDomainMin = Math.max(0, detailMin - detailPadding);
    const detailDomainMax = Math.max(detailDomainMin + 1, detailMax + detailPadding);
    const detailDomainSpan = detailDomainMax - detailDomainMin;

    const detailCoordinates = mode === "overview" ? [] : safe.map((point) => {
      const timestamp = new Date(point.timestamp).getTime();
      const x = Math.min(width, Math.max(0, ((timestamp - startTime) / rangeMs) * width));
      const ratio = (detailSelect(point) - detailDomainMin) / detailDomainSpan;
      const y = height - paddingY - ratio * (height - paddingY * 2);
      return { x, y, value: detailSelect(point), timestamp: point.timestamp };
    });
    const detailSegmented = buildSegments(detailCoordinates);

    // 分时段增量桶（由同一份累计账本反算）
    const buckets = activityToTokenVolume(safe, range);
    const bucketValues = buckets.map((b) =>
      mode === "ollama"
        ? b.ollama_tokens
        : mode === "llama"
          ? (b.llama_tokens ?? 0)
          : mode === "codex"
            ? b.codex_tokens
            : mode === "antigravity"
              ? (b.antigravity_tokens ?? 0)
              : mode === "claude_code"
                ? (b.claude_code_tokens ?? 0)
                : mode === "opencode"
                  ? (b.opencode_tokens ?? 0)
                  : b.ollama_tokens + (b.llama_tokens ?? 0) + b.codex_tokens + (b.antigravity_tokens ?? 0) + (b.claude_code_tokens ?? 0) + (b.opencode_tokens ?? 0),
    );
    const barCeiling = niceTokenCeiling(Math.max(0, ...bucketValues));
    const barSlotW = buckets.length > 0 ? width / buckets.length : width;
    const barWidth = Math.max(6, Math.min(36, barSlotW * 0.62));
    const bars = buckets.map((bucket, idx) => {
      const val = bucketValues[idx] ?? 0;
      const cx = (idx + 0.5) * barSlotW;
      const x = cx - barWidth / 2;
      const h = (val / barCeiling) * (height - paddingY * 2);
      const y = height - paddingY - h;
      return {
        idx,
        x,
        cx,
        y,
        width: barWidth,
        height: Math.max(val > 0 ? 3 : 0, h),
        value: val,
        bucket,
        label: formatBucketLabel(bucket.timestamp, range),
      };
    });

    return {
      safe,
      ollama: toNormalizedSeries((point) => point.ollama_tokens),
      codex: toNormalizedSeries((point) => point.codex_tokens),
      antigravity: toNormalizedSeries((point) => point.antigravity_tokens ?? 0),
      claudeCode: toNormalizedSeries((point) => point.claude_code_tokens ?? 0),
      detail: {
        segments: detailSegmented.lineSegments,
        areas: detailSegmented.areas,
        coordinates: detailCoordinates,
      },
      detailAxis: Array.from({ length: 4 }, (_, index) => detailDomainMax - (index / 3) * detailDomainSpan),
      bars,
      barCeiling,
      barAxis: Array.from({ length: 4 }, (_, index) => barCeiling * (1 - index / 3)),
      endTime,
      startTime,
      pointCount: safe.length,
      recorded: recordedTokenTotals(safe),
      recordedLlama: safe.at(-1)?.llama_tokens,
      recordedClaudeCode: safe.at(-1)?.claude_code_tokens,
      recordedOpenCode: safe.at(-1)?.opencode_tokens,
      recordedAt: safe.at(-1)?.timestamp,
    };
  }, [activity, endTimestamp, mode, range, startTimestamp]);

  const nowLabel = t("common.now");
  const axisLabels = useMemo(
    () => buildAxisLabels(range, chart.startTime, chart.endTime, nowLabel),
    [chart.startTime, chart.endTime, nowLabel, range],
  );

  const ollamaTotal = chart.recorded?.ollama;
  const llamaTotal = chart.recorded ? (chart.recordedLlama ?? 0) : undefined;
  const codexTotal = chart.recorded?.codex;
  const antigravityTotal = chart.recorded?.antigravity;
  const claudeCodeTotal = chart.recorded ? (chart.recordedClaudeCode ?? 0) : undefined;
  const opencodeTotal = chart.recorded ? (chart.recordedOpenCode ?? 0) : undefined;
  const total = chart.recorded
    ? chart.recorded.ollama + (llamaTotal ?? 0) + chart.recorded.codex + (chart.recorded.antigravity ?? 0) + (claudeCodeTotal ?? 0) + (opencodeTotal ?? 0)
    : undefined;
  const displayTotal = (value: number | undefined) => value === undefined ? "—" : formatCompact(value);
  const rangeLabel = range === "24H" ? t("common.today") : range;
  const isOverview = mode === "overview";
  const isOllama = mode === "ollama";
  const isLlama = mode === "llama";
  const isCodex = mode === "codex";
  const isAntigravity = mode === "antigravity";
  const isClaudeCode = mode === "claude_code";
  const isOpenCode = mode === "opencode";
  const providerName = isOllama ? "OLLAMA" : isLlama ? "LLAMA.CPP" : isCodex ? "CODEX" : isClaudeCode ? "CLAUDE CODE" : isOpenCode ? "OPENCODE" : "ANTIGRAVITY";
  const providerTotal = isOllama ? ollamaTotal : isLlama ? llamaTotal : isCodex ? codexTotal : isClaudeCode ? claudeCodeTotal : isOpenCode ? opencodeTotal : antigravityTotal;
  const providerLabel = isOllama ? "Ollama" : isLlama ? "llama.cpp" : isCodex ? "Codex" : isClaudeCode ? "Claude Code" : isOpenCode ? "OpenCode" : "Antigravity";
  const heading = isOverview
    ? t("chart.tokenActivity")
    : t("chart.providerActivity", { provider: providerLabel });

  const hasBars = chart.bars.length > 0;
  const effectiveType: "bar" | "line" = chartType === "bar" && hasBars ? "bar" : "line";

  const yAxisLabels =
    effectiveType === "bar"
      ? chart.barAxis.map(formatCompact)
      : isOverview
        ? ["100%", "66%", "33%", "0%"]
        : chart.detailAxis.map(formatCompact);

  const summary = isOverview
    ? [
        [t("chart.totalTokens"), displayTotal(total)],
        [t("chart.ollamaTotal"), displayTotal(ollamaTotal)],
        [t("chart.codexTotal"), displayTotal(codexTotal)],
        [t("chart.antigravityTotal", { defaultValue: "Antigravity Total" }), displayTotal(antigravityTotal)],
        [t("chart.liveThroughput"), `${ollamaSpeed.toFixed(1)} T/S`],
      ]
    : isOllama || isLlama
      ? [
          [isLlama ? (isZh ? "llama.cpp Token" : "llama.cpp Tokens") : t("chart.ollamaTokens"), displayTotal(providerTotal)],
          [t("chart.timeRange"), rangeLabel],
          [t("chart.dataPoints"), String(chart.pointCount)],
          [t("chart.liveThroughput"), `${ollamaSpeed.toFixed(1)} T/S`],
        ]
      : isCodex
        ? [
            [t("chart.codexTokensRange", { range: rangeLabel }), displayTotal(providerTotal)],
            [t("chart.timeRange"), rangeLabel],
            [t("chart.dataPoints"), String(chart.pointCount)],
            [t("chart.axis"), t("chart.tokenCount")],
          ]
        : [
            [t("chart.antigravityTokensRange", { range: rangeLabel, defaultValue: `Antigravity Tokens (${rangeLabel})` }), displayTotal(providerTotal)],
            [t("chart.timeRange"), rangeLabel],
            [t("chart.dataPoints"), String(chart.pointCount)],
            [t("chart.axis"), t("chart.tokenCount")],
          ];

  const gradientColor =
    mode === "codex"
      ? "#a855f7"
      : mode === "antigravity"
        ? "#f59e0b"
        : mode === "claude_code"
          ? "#fb7185"
          : "#06b6d4";
  const gradientId = `token-area-${mode}`;

  const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const svgX = relX * 900;

    if (effectiveType === "bar" && chart.bars.length > 0) {
      const idx = Math.min(chart.bars.length - 1, Math.max(0, Math.floor(relX * chart.bars.length)));
      setHoverIdx(idx);
      return;
    }

    const coords = isOverview ? chart.ollama.coordinates : chart.detail.coordinates;
    if (coords.length === 0) {
      setHoverIdx(null);
      return;
    }
    let bestIdx = 0;
    let bestDist = Infinity;
    coords.forEach((pt, idx) => {
      const d = Math.abs(pt.x - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    setHoverIdx(bestIdx);
  };

  const activeBar = effectiveType === "bar" && hoverIdx !== null ? chart.bars[hoverIdx] : null;
  const lineCoords = isOverview ? chart.ollama.coordinates : chart.detail.coordinates;
  const activeLinePt = effectiveType === "line" && hoverIdx !== null ? lineCoords[hoverIdx] : null;
  const activeRawPoint = effectiveType === "line" && hoverIdx !== null ? chart.safe[hoverIdx] : null;

  const tooltipLeftPct = activeBar
    ? (activeBar.cx / 900) * 100
    : activeLinePt
      ? (activeLinePt.x / 900) * 100
      : 50;

  return (
    <section className="panel token-panel">
      <div className="panel-heading">
        <div>
          <h2>{heading}</h2>
          <div className="chart-legend">
            {isOverview || isOllama ? <span><i className="legend-line" />OLLAMA · {displayTotal(ollamaTotal)}</span> : null}
            {isOverview || isCodex ? <span><i className="legend-line is-codex" />CODEX · {displayTotal(codexTotal)}</span> : null}
            {isOverview || isAntigravity ? <span><i className="legend-line is-antigravity" />ANTIGRAVITY · {displayTotal(antigravityTotal)}</span> : null}
            {isOverview || isClaudeCode ? <span><i className="legend-line is-claude" />CLAUDE CODE · {displayTotal(claudeCodeTotal)}</span> : null}
          </div>
        </div>
        <div className="token-chart-controls">
          <div className="chart-mode-toggle" role="group" aria-label={isZh ? "图表展示模式" : "Chart display mode"}>
            <button
              type="button"
              className={`chart-mode-btn${effectiveType === "bar" ? " is-active" : ""}`}
              onClick={() => {
                setChartType("bar");
                setHoverIdx(null);
              }}
              disabled={!hasBars}
            >
              {isZh ? "分时段柱状" : "Interval Bars"}
            </button>
            <button
              type="button"
              className={`chart-mode-btn${effectiveType === "line" ? " is-active" : ""}`}
              onClick={() => {
                setChartType("line");
                setHoverIdx(null);
              }}
            >
              {isZh ? "累计曲线" : "Cumulative"}
            </button>
          </div>
          <span className="panel-context" title={t("chart.dailyCounters")}>
            {loading
              ? t("common.syncing")
              : `${rangeLabel} · ${effectiveType === "bar" ? `${chart.bars.length} ${isZh ? "时段" : "buckets"}` : `${chart.pointCount} ${t("chart.points")}`}`}
          </span>
        </div>
      </div>

      <div className="token-chart-wrap" onMouseLeave={() => setHoverIdx(null)}>
        {activeBar ? (
          <div
            className="token-chart-tooltip"
            style={{ left: `${Math.min(86, Math.max(14, tooltipLeftPct))}%` }}
          >
            <div className="tct-head">
              <span>{activeBar.label}</span>
              <strong>+{formatCompact(activeBar.value)}</strong>
            </div>
            {isOverview ? (
              <div className="tct-rows">
                <span>Ollama: {formatCompact(activeBar.bucket.ollama_tokens)}</span>
                <span>Codex: {formatCompact(activeBar.bucket.codex_tokens)}</span>
                <span>AG: {formatCompact(activeBar.bucket.antigravity_tokens ?? 0)}</span>
              </div>
            ) : (
              <div className="tct-rows">
                <span>{providerLabel}: {activeBar.value.toLocaleString()} Tokens</span>
              </div>
            )}
          </div>
        ) : activeLinePt && activeRawPoint ? (
          <div
            className="token-chart-tooltip"
            style={{ left: `${Math.min(86, Math.max(14, tooltipLeftPct))}%` }}
          >
            <div className="tct-head">
              <span>{formatBucketLabel(activeRawPoint.timestamp, range)}</span>
              <strong>
                {isOverview
                  ? formatCompact(
                      activeRawPoint.ollama_tokens +
                        activeRawPoint.codex_tokens +
                        (activeRawPoint.antigravity_tokens ?? 0),
                    )
                  : formatCompact(activeLinePt.value)}
              </strong>
            </div>
            {isOverview ? (
              <div className="tct-rows">
                <span>Ollama: {formatCompact(activeRawPoint.ollama_tokens)}</span>
                <span>Codex: {formatCompact(activeRawPoint.codex_tokens)}</span>
                <span>AG: {formatCompact(activeRawPoint.antigravity_tokens ?? 0)}</span>
              </div>
            ) : (
              <div className="tct-rows">
                <span>{isZh ? "累计" : "Cumulative"}: {activeLinePt.value.toLocaleString()}</span>
              </div>
            )}
          </div>
        ) : null}

        <div className="y-axis" aria-hidden="true">
          {yAxisLabels.map((label, index) => <span key={`${label}-${index}`}>{label}</span>)}
        </div>
        <svg
          ref={svgRef}
          className="token-chart"
          viewBox="0 0 900 250"
          preserveAspectRatio="none"
          role="img"
          aria-label={isOverview ? t("chart.overviewAria") : t("chart.providerAria", { provider: providerName })}
          onMouseMove={handleSvgMove}
          style={{ cursor: "crosshair" }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={gradientColor} stopOpacity="0.18" />
              <stop offset="100%" stopColor={gradientColor} stopOpacity="0" />
            </linearGradient>
          </defs>
          <g className="chart-grid">
            {[0, 1, 2, 3].map((line) => <line key={`h-${line}`} x1="0" y1={line * 83.33} x2="900" y2={line * 83.33} />)}
            {[0, 1, 2, 3, 4, 5, 6].map((line) => <line key={`v-${line}`} x1={line * 150} y1="0" x2={line * 150} y2="250" />)}
          </g>

          {effectiveType === "bar" ? (
            <g>
              {chart.bars.map((bar) => {
                const isHovered = hoverIdx === bar.idx;
                if (isOverview) {
                  const totalH = bar.height;
                  const sum = Math.max(1, bar.value);
                  const olH = (bar.bucket.ollama_tokens / sum) * totalH;
                  const cdH = (bar.bucket.codex_tokens / sum) * totalH;
                  const agH = ((bar.bucket.antigravity_tokens ?? 0) / sum) * totalH;
                  const baseY = 238;
                  return (
                    <g key={bar.bucket.timestamp} opacity={hoverIdx === null || isHovered ? 1 : 0.45}>
                      {isHovered ? (
                        <rect x={bar.x - 4} y={12} width={bar.width + 8} height={226} fill="rgba(255,255,255,0.04)" rx="4" />
                      ) : null}
                      {olH > 0 ? <rect x={bar.x} y={baseY - olH} width={bar.width} height={olH} fill="#06b6d4" rx="2" /> : null}
                      {cdH > 0 ? <rect x={bar.x} y={baseY - olH - cdH} width={bar.width} height={cdH} fill="#a855f7" rx="2" /> : null}
                      {agH > 0 ? <rect x={bar.x} y={baseY - olH - cdH - agH} width={bar.width} height={agH} fill="#f59e0b" rx="2" /> : null}
                    </g>
                  );
                }
                return (
                  <g key={bar.bucket.timestamp} opacity={hoverIdx === null || isHovered ? 1 : 0.45}>
                    {isHovered ? (
                      <rect x={bar.x - 4} y={12} width={bar.width + 8} height={226} fill="rgba(255,255,255,0.04)" rx="4" />
                    ) : null}
                    {bar.height > 0 ? (
                      <rect
                        x={bar.x}
                        y={bar.y}
                        width={bar.width}
                        height={bar.height}
                        fill={gradientColor}
                        fillOpacity={isHovered ? 0.95 : 0.78}
                        rx="3"
                      />
                    ) : null}
                  </g>
                );
              })}
            </g>
          ) : (
            <>
              {(isOverview ? chart.ollama.areas : chart.detail.areas).map((pts, idx) => (
                <polygon key={`area-${idx}`} className="chart-area" style={{ fill: `url(#${gradientId})` }} points={pts} />
              ))}
              {/* 色觉友好：总览多曲线除色相区分外，叠加线型（实线/长虚线/点虚线/点划线）作二次辨识 */}
              {isOverview || isOllama ? (
                <ChartLine className="chart-line ollama-line" segments={isOverview ? chart.ollama.segments : chart.detail.segments} />
              ) : null}
              {isOverview || isCodex ? (
                <ChartLine className="chart-line codex-line" segments={isOverview ? chart.codex.segments : chart.detail.segments} dashArray={isOverview ? "6 3" : undefined} />
              ) : null}
              {isOverview || isAntigravity ? (
                <ChartLine className="chart-line antigravity-line" segments={isOverview ? chart.antigravity.segments : chart.detail.segments} dashArray={isOverview ? "2 3" : undefined} />
              ) : null}
              {isOverview || isClaudeCode ? (
                <ChartLine className="chart-line claude-line" segments={isOverview ? chart.claudeCode.segments : chart.detail.segments} dashArray={isOverview ? "8 3 2 3" : undefined} />
              ) : null}
              {isLlama || isOpenCode ? (
                <ChartLine className="chart-line ollama-line" segments={chart.detail.segments} />
              ) : null}
              {activeLinePt ? (
                <>
                  <line
                    x1={activeLinePt.x}
                    y1={0}
                    x2={activeLinePt.x}
                    y2={250}
                    stroke="var(--v-svg-scrubber)"
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle cx={activeLinePt.x} cy={activeLinePt.y} r="4.5" fill={gradientColor} stroke="#ffffff" strokeWidth="1.8" />
                </>
              ) : null}
            </>
          )}
        </svg>
        <div className="x-axis" aria-hidden="true">
          {effectiveType === "bar" && chart.bars.length > 0
            ? chart.bars
                .filter((_, idx) => {
                  const step = Math.max(1, Math.ceil(chart.bars.length / 6));
                  return idx % step === 0 || idx === chart.bars.length - 1;
                })
                .map((bar) => <span key={bar.bucket.timestamp}>{bar.label}</span>)
            : axisLabels.map((label, index) => <span key={`${label}-${index}`}>{label}</span>)}
        </div>
      </div>
      <div className="chart-summary">
        {summary.map(([label, value]) => (
          <div key={label}><span>{label}</span><strong>{value}</strong></div>
        ))}
      </div>
      <p className="chart-accounting-note">
        {t("chart.recordedNote")}
        {chart.recordedAt ? ` ${t("chart.recordedAt", { time: formatAccountingBoundary(chart.recordedAt) })}` : ""}
      </p>
    </section>
  );
}
