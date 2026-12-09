import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  CodexActivityHeatmapCell,
  CodexTimelineUsage,
  ProviderInsightsData,
} from "../../types/codexAnalytics";
import { formatCompact } from "../../utils/format";

export type InsightCacheMode = "included" | "separate";

export interface CodexInsightsProps {
  data: ProviderInsightsData;
  /** Codex 的 input_tokens 已含缓存；Antigravity 与 Claude Code 的 input_tokens 与 cached_tokens 相互独立。 */
  cacheMode?: InsightCacheMode;
  /** 是否在构成图与图例中单独拆出推理（Thinking/Reasoning）分项。 */
  showReasoning?: boolean;
  /** 热力图主色调 RGB（例如 Codex "34, 211, 167"，Antigravity "245, 158, 11"，Claude Code "244, 63, 94"）。 */
  accentRgb?: string;
  /** 面板 DOM ID 前缀，避免不同 Provider 页复用时出现重复 ID。 */
  idPrefix?: string;
}

interface CompositionPart {
  key: "uncached" | "cached" | "visible" | "reasoning";
  label: string;
  color: string;
  value: number;
}

/** 处理：按 Provider 口径拆分非缓存输入、缓存输入、可见输出与推理分项，确保各色块之和等于真实 Token。 */
function compositionParts(
  item: CodexTimelineUsage,
  labels: Record<CompositionPart["key"], string>,
  cacheMode: InsightCacheMode,
  showReasoning: boolean,
): CompositionPart[] {
  const cached = cacheMode === "included"
    ? Math.min(item.cached_tokens, item.input_tokens)
    : Math.max(0, item.cached_tokens);
  const uncached = cacheMode === "included"
    ? Math.max(0, item.input_tokens - cached)
    : Math.max(0, item.input_tokens);
  const reasoning = showReasoning
    ? Math.min(item.reasoning_tokens ?? 0, item.output_tokens)
    : 0;
  const parts: CompositionPart[] = [
    { key: "uncached", label: labels.uncached, color: "#4f8cff", value: uncached },
    { key: "cached", label: labels.cached, color: "#22d3a7", value: cached },
    { key: "visible", label: labels.visible, color: "#f6b84a", value: Math.max(0, item.output_tokens - reasoning) },
  ];
  if (showReasoning) {
    parts.push({ key: "reasoning", label: labels.reasoning, color: "#a78bfa", value: reasoning });
  }
  return parts;
}

function deltaPercent(current: number, baseline: number): number | null {
  return baseline > 0 ? (current - baseline) / baseline * 100 : null;
}

/** 功能：显示今日值及其相对昨日、7 日均值和 30 日均值的变化。 */
function BaselineComparison({ data, idPrefix = "codex" }: CodexInsightsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage?.startsWith("zh") ? "zh-CN" : "en-US";
  const baseline = data.baseline_comparison;
  if (!baseline) return null;
  const headingId = `${idPrefix}-comparison-title`;
  const cards = [
    { key: "today", label: t("codexInsights.today"), value: baseline.today_tokens, delta: null },
    { key: "yesterday", label: t("codexInsights.yesterday"), value: baseline.yesterday_tokens, delta: deltaPercent(baseline.today_tokens, baseline.yesterday_tokens) },
    { key: "average7d", label: t("codexInsights.average7d"), value: baseline.average_7d_tokens, delta: deltaPercent(baseline.today_tokens, baseline.average_7d_tokens) },
    { key: "average30d", label: t("codexInsights.average30d"), value: baseline.average_30d_tokens, delta: deltaPercent(baseline.today_tokens, baseline.average_30d_tokens) },
  ];
  return (
    <section className="codex-insight-section" aria-labelledby={headingId}>
      <header className="codex-insight-heading">
        <div><span className="eyeline">COMPARE / 01</span><h3 id={headingId}>{t("codexInsights.comparisonTitle")}</h3></div>
        <p>{t("codexInsights.comparisonDescription")}</p>
      </header>
      <div className="codex-baseline-grid">
        {cards.map((card) => (
          <article className={`codex-baseline-card${card.key === "today" ? " is-current" : ""}`} key={card.key}>
            <span>{card.label}</span>
            <strong title={card.value.toLocaleString(locale)}>{formatCompact(card.value)}</strong>
            {card.key === "today" ? <small>{t("codexInsights.localCalendarDay")}</small> : card.delta === null ? (
              <small>{t("codexInsights.noBaseline")}</small>
            ) : (
              <small className={card.delta >= 0 ? "is-up" : "is-down"}>
                {card.delta >= 0 ? "↑" : "↓"} {Math.abs(card.delta).toFixed(0)}% · {t("codexInsights.todayVsBaseline")}
              </small>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

/** 功能：绘制按小时/自然日分桶的 Token 构成堆叠图，并在图例、柱顶和悬停卡展示精确数量。 */
function CompositionChart({
  data,
  cacheMode = "included",
  showReasoning = true,
  idPrefix = "codex",
}: CodexInsightsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage?.startsWith("zh") ? "zh-CN" : "en-US";
  const headingId = `${idPrefix}-composition-title`;
  const timeline = useMemo(() => data.timeline ?? [], [data.timeline]);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const labels = useMemo(() => ({
    uncached: t("codexInsights.uncachedInput"),
    cached: t("codexInsights.cachedInput"),
    visible: t("codexInsights.visibleOutput"),
    reasoning: t("codexInsights.reasoning"),
  }), [t]);

  const chart = useMemo(() => {
    const plot = { left: 64, top: 24, width: 912, height: 196 };
    const max = Math.max(1, ...timeline.map(item => item.total_tokens));
    const slot = plot.width / Math.max(1, timeline.length);
    const barWidth = Math.max(4, Math.min(30, slot * 0.72));
    return { plot, max, slot, barWidth };
  }, [timeline]);

  const hasData = timeline.some(item => item.total_tokens > 0);
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(locale, data.range === "24H"
    ? { hour: "2-digit", minute: "2-digit", hour12: false }
    : { month: "2-digit", day: "2-digit" }), [data.range, locale]);

  const tickIndexes = useMemo(() => new Set(timeline.map((_, index) => index).filter(index => (
    index === 0 || index === timeline.length - 1 || index % Math.max(1, Math.ceil(timeline.length / 6)) === 0
  ))), [timeline]);

  // 汇总当前范围各构成项的总 Token 与占比，直接展示在图例中
  const legendTotals = useMemo(() => {
    const sums: Record<CompositionPart["key"], number> = {
      uncached: 0,
      cached: 0,
      visible: 0,
      reasoning: 0,
    };
    let grandTotal = 0;
    for (const item of timeline) {
      const parts = compositionParts(item, labels, cacheMode, showReasoning);
      for (const part of parts) {
        sums[part.key] += part.value;
        grandTotal += part.value;
      }
    }
    const baseParts = compositionParts(
      { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, total_tokens: 0, completions: 0, sessions: 0, timestamp: "" },
      labels,
      cacheMode,
      showReasoning,
    );
    return baseParts.map(part => {
      const total = sums[part.key];
      const share = grandTotal > 0 ? (total / grandTotal) * 100 : 0;
      return { ...part, total, share };
    });
  }, [timeline, labels, cacheMode, showReasoning]);

  const peakIndex = useMemo(() => {
    let bestIdx = -1;
    let bestVal = 0;
    timeline.forEach((item, idx) => {
      if (item.total_tokens > bestVal) {
        bestVal = item.total_tokens;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [timeline]);

  const activeItem = hoveredIndex !== null && hoveredIndex < timeline.length ? timeline[hoveredIndex] : null;
  const activeParts = activeItem ? compositionParts(activeItem, labels, cacheMode, showReasoning) : [];
  const activePercentX = hoveredIndex !== null && timeline.length > 0
    ? ((chart.plot.left + chart.slot * (hoveredIndex + 0.5)) / 1000) * 100
    : 50;

  // 当柱子较少（≤ 14，例如 7D 或当日前半天）时给每根非零柱子标顶值；较密时只标峰值柱与当前悬停柱
  const showAllBarLabels = timeline.length <= 14;

  return (
    <section className="codex-insight-section" aria-labelledby={headingId}>
      <header className="codex-insight-heading">
        <div><span className="eyeline">COMPOSITION / 02</span><h3 id={headingId}>{t("codexInsights.compositionTitle")}</h3></div>
        <p>{cacheMode === "separate" ? t("codexInsights.compositionDescriptionSeparate") : t("codexInsights.compositionDescription")}</p>
      </header>
      <div className="codex-chart-legend" aria-label={t("codexInsights.compositionTitle")}>
        {legendTotals.map(part => (
          <span key={part.key} title={`${part.label}: ${part.total.toLocaleString(locale)} Token (${part.share.toFixed(1)}%)`}>
            <i style={{ background: part.color }} />
            {part.label}
            <strong className="codex-legend-val">{formatCompact(part.total)}</strong>
            <em className="codex-legend-pct">({part.share.toFixed(1)}%)</em>
          </span>
        ))}
      </div>
      {!hasData ? <div className="codex-insight-empty">{t("codexInsights.noTimeline")}</div> : (
        <div
          className="codex-svg-scroll codex-insight-chart-wrap"
          onMouseLeave={() => setHoveredIndex(null)}
        >
          {activeItem ? (
            <div
              className="codex-insight-tooltip"
              style={{
                left: `${Math.min(82, Math.max(18, activePercentX))}%`,
              }}
              role="status"
            >
              <div className="codex-tooltip-head">
                <strong>{timeFormatter.format(new Date(activeItem.timestamp))}</strong>
                <span>
                  {t("codexInsights.bucketTotal")} <b>{formatCompact(activeItem.total_tokens)}</b>
                  {" · "}{activeItem.completions} {t("codexInsights.responses")}
                </span>
              </div>
              <div className="codex-tooltip-rows">
                {activeParts.map(part => {
                  const pct = activeItem.total_tokens > 0 ? (part.value / activeItem.total_tokens) * 100 : 0;
                  return (
                    <div className="codex-tooltip-row" key={part.key}>
                      <span><i style={{ background: part.color }} />{part.label}</span>
                      <b>{formatCompact(part.value)} <em>({pct.toFixed(0)}%)</em></b>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
          <svg className="codex-composition-chart" viewBox="0 0 1000 270" role="img" aria-label={t("codexInsights.compositionTitle")}>
            {[0, 0.33, 0.66, 1].map(ratio => {
              const y = chart.plot.top + chart.plot.height * (1 - ratio);
              return <g key={ratio}><line x1={chart.plot.left} x2={chart.plot.left + chart.plot.width} y1={y} y2={y} /><text x={chart.plot.left - 10} y={y + 4}>{formatCompact(chart.max * ratio)}</text></g>;
            })}
            {timeline.map((item, index) => {
              const slotX = chart.plot.left + chart.slot * index;
              const x = slotX + (chart.slot - chart.barWidth) / 2;
              const isHovered = hoveredIndex === index;
              let cumulative = 0;
              const parts = compositionParts(item, labels, cacheMode, showReasoning);
              const detail = `${timeFormatter.format(new Date(item.timestamp))} · ${t("codexInsights.bucketTotal")} ${item.total_tokens.toLocaleString(locale)} Token · ${parts.map(part => `${part.label} ${part.value.toLocaleString(locale)}`).join(" · ")}`;
              const barTopY = chart.plot.top + chart.plot.height - (item.total_tokens / chart.max) * chart.plot.height;
              const shouldShowTopValue = item.total_tokens > 0 && (showAllBarLabels || index === peakIndex || isHovered);

              return (
                <g
                  key={item.timestamp}
                  tabIndex={0}
                  aria-label={detail}
                  className={isHovered ? "is-hovered" : undefined}
                  onMouseEnter={() => setHoveredIndex(index)}
                  onFocus={() => setHoveredIndex(index)}
                  onBlur={() => setHoveredIndex(prev => (prev === index ? null : prev))}
                >
                  <title>{detail}</title>
                  {/* 全高度透明热区 + 悬停高亮槽 */}
                  <rect
                    className="codex-bar-hit"
                    x={slotX}
                    y={chart.plot.top}
                    width={chart.slot}
                    height={chart.plot.height}
                    rx="3"
                  />
                  {parts.map(part => {
                    cumulative += part.value;
                    const height = part.value / chart.max * chart.plot.height;
                    const y = chart.plot.top + chart.plot.height - cumulative / chart.max * chart.plot.height;
                    return <rect key={part.key} x={x} y={y} width={chart.barWidth} height={height} rx="1.5" style={{ fill: part.color }} />;
                  })}
                  {shouldShowTopValue ? (
                    <text
                      className={`codex-bar-value${isHovered ? " is-active" : ""}`}
                      x={x + chart.barWidth / 2}
                      y={Math.max(13, barTopY - 5)}
                    >
                      {formatCompact(item.total_tokens)}
                    </text>
                  ) : null}
                  {tickIndexes.has(index) ? <text className="x-label" x={x + chart.barWidth / 2} y="248">{timeFormatter.format(new Date(item.timestamp))}</text> : null}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </section>
  );
}

/** 功能：将近 30 日活动汇总为固定 7×24 热力矩阵，提供定量色阶、峰值摘要与悬停实时读数。 */
function ActivityHeatmap({
  data,
  accentRgb = "34, 211, 167",
  idPrefix = "codex",
}: CodexInsightsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage?.startsWith("zh") ? "zh-CN" : "en-US";
  const headingId = `${idPrefix}-heatmap-title`;
  const cells = useMemo(() => data.activity_heatmap ?? [], [data.activity_heatmap]);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const weekdays = useMemo(
    () => Array.from({ length: 7 }, (_, index) => t(`codexInsights.weekdays.${index}`)),
    [t],
  );

  const { byPosition, max, totalTokens, activeCount, peakCell } = useMemo(() => {
    const map = new Map<string, CodexActivityHeatmapCell>();
    let maxTokens = 0;
    let sumTokens = 0;
    let active = 0;
    let peak: CodexActivityHeatmapCell | null = null;
    for (const cell of cells) {
      map.set(`${cell.weekday}-${cell.hour}`, cell);
      sumTokens += cell.total_tokens;
      if (cell.total_tokens > 0) active += 1;
      if (cell.total_tokens > maxTokens) {
        maxTokens = cell.total_tokens;
        peak = cell;
      }
    }
    return {
      byPosition: map,
      max: maxTokens,
      totalTokens: sumTokens,
      activeCount: active,
      peakCell: peak,
    };
  }, [cells]);

  const cellWidth = 34;
  const cellHeight = 23;
  const left = 74;
  const top = 20;

  const labelFor = (cell: CodexActivityHeatmapCell) => t("codexInsights.heatmapCell", {
    day: weekdays[cell.weekday],
    hour: String(cell.hour).padStart(2, "0"),
    tokens: cell.total_tokens.toLocaleString(locale),
    events: cell.events,
  });

  // 4 档非零色阶对应的反推阈值（intensity = (v/max)^0.55 => v = max * intensity^(1/0.55)）
  const scaleSteps = useMemo(() => {
    const levels = [
      { alpha: 0.34, intensity: 0.15 },
      { alpha: 0.56, intensity: 0.44 },
      { alpha: 0.78, intensity: 0.72 },
      { alpha: 1.0, intensity: 1.0 },
    ];
    return levels.map(step => ({
      alpha: step.alpha,
      value: max > 0 ? Math.round(max * Math.pow(step.intensity, 1 / 0.55)) : 0,
    }));
  }, [max]);

  const hoveredCell = useMemo(() => {
    if (!hoveredKey) return null;
    const [wStr, hStr] = hoveredKey.split("-");
    const weekday = Number(wStr);
    const hour = Number(hStr);
    return byPosition.get(hoveredKey) ?? { weekday, hour, total_tokens: 0, events: 0 };
  }, [hoveredKey, byPosition]);

  const hoveredPercentX = hoveredCell
    ? ((left + hoveredCell.hour * cellWidth + 14.5) / 1000) * 100
    : 50;

  return (
    <section className="codex-insight-section" aria-labelledby={headingId}>
      <header className="codex-insight-heading">
        <div><span className="eyeline">ACTIVITY / 03</span><h3 id={headingId}>{t("codexInsights.heatmapTitle")}</h3></div>
        <p>{t("codexInsights.heatmapDescription")}</p>
      </header>
      <div
        className="codex-svg-scroll codex-insight-chart-wrap"
        onMouseLeave={() => setHoveredKey(null)}
      >
        {hoveredCell ? (
          <div
            className="codex-insight-tooltip is-heatmap"
            style={{ left: `${Math.min(82, Math.max(18, hoveredPercentX))}%` }}
            role="status"
          >
            <div className="codex-tooltip-head">
              <strong>
                {weekdays[hoveredCell.weekday]} {String(hoveredCell.hour).padStart(2, "0")}:00–{String((hoveredCell.hour + 1) % 24).padStart(2, "0")}:00
              </strong>
              <span>
                {hoveredCell.total_tokens > 0 ? (
                  <>
                    <b>{formatCompact(hoveredCell.total_tokens)}</b> Token ({hoveredCell.total_tokens.toLocaleString(locale)})
                  </>
                ) : (
                  t("codexInsights.noActivity")
                )}
              </span>
            </div>
            <div className="codex-tooltip-meta">
              <span>{hoveredCell.events} {t("codexInsights.responses")}</span>
              {max > 0 && hoveredCell.total_tokens > 0 ? (
                <span>{t("codexInsights.shareOfPeak")} {((hoveredCell.total_tokens / max) * 100).toFixed(0)}%</span>
              ) : null}
            </div>
          </div>
        ) : null}
        <svg className="codex-heatmap" viewBox="0 0 1000 230" role="img" aria-label={t("codexInsights.heatmapTitle")}>
          {weekdays.map((day, weekday) => <text key={day} x={left - 12} y={top + weekday * cellHeight + 15}>{day}</text>)}
          {Array.from({ length: 24 }, (_, hour) => hour).map(hour => hour % 3 === 0 ? (
            <text className="x-label" key={hour} x={left + hour * cellWidth + 14} y="205">{String(hour).padStart(2, "0")}</text>
          ) : null)}
          {Array.from({ length: 7 }, (_, weekday) => Array.from({ length: 24 }, (_, hour) => {
            const key = `${weekday}-${hour}`;
            const cell = byPosition.get(key) ?? { weekday, hour, total_tokens: 0, events: 0 };
            const intensity = max > 0 ? Math.pow(cell.total_tokens / max, 0.55) : 0;
            const fill = cell.total_tokens > 0
              ? `rgba(${accentRgb}, ${0.22 + intensity * 0.78})`
              : "var(--heatmap-empty, rgba(255, 255, 255, 0.05))";
            const label = labelFor(cell);
            const isHovered = hoveredKey === key;
            return <rect
              key={key}
              className={isHovered ? "codex-heat-cell is-hovered" : "codex-heat-cell"}
              x={left + hour * cellWidth}
              y={top + weekday * cellHeight}
              width="29"
              height="18"
              rx="3"
              tabIndex={0}
              aria-label={label}
              style={{ fill }}
              onMouseEnter={() => setHoveredKey(key)}
              onFocus={() => setHoveredKey(key)}
              onBlur={() => setHoveredKey(prev => (prev === key ? null : prev))}
            ><title>{label}</title></rect>;
          }))}
        </svg>
      </div>
      <div className="codex-heat-footer">
        <div className="codex-heat-summary">
          <span>
            {t("codexInsights.thirtyDayTotal")}: <strong title={totalTokens.toLocaleString(locale)}>{formatCompact(totalTokens)}</strong>
          </span>
          <span>
            {t("codexInsights.activeSlots")}: <strong>{activeCount}/168</strong>
          </span>
          {peakCell ? (
            <span>
              {t("codexInsights.peakSlot")}: <strong>{weekdays[peakCell.weekday]} {String(peakCell.hour).padStart(2, "0")}:00</strong> ({formatCompact(peakCell.total_tokens)} · {peakCell.events} {t("codexInsights.responses")})
            </span>
          ) : null}
        </div>
        <div className="codex-heat-legend">
          <span className="codex-heat-step">
            <i style={{ background: "var(--heatmap-empty, rgba(255, 255, 255, 0.05))" }} />
            <em>{t("codexInsights.less")}</em>
          </span>
          {scaleSteps.map((step, idx) => (
            <span className="codex-heat-step" key={step.alpha} title={step.value > 0 ? `≈ ${step.value.toLocaleString(locale)} Token` : "0 Token"}>
              <i style={{ background: `rgba(${accentRgb}, ${step.alpha})` }} />
              {max > 0 ? (
                <em>{idx === scaleSteps.length - 1 ? `${t("codexInsights.more")} ${formatCompact(step.value)}` : formatCompact(step.value)}</em>
              ) : null}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

/** 功能：组合个人监测优先级最高的环比、Token 构成和活动热力图（供 Codex / Antigravity / Claude Code 共用）。 */
export function CodexInsights(props: CodexInsightsProps) {
  return (
    <div className="codex-insights">
      <BaselineComparison {...props} />
      <CompositionChart {...props} />
      <ActivityHeatmap {...props} />
    </div>
  );
}
