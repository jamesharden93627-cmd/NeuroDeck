import type { TimeRange } from "../types/dashboard";

/** 与后端 history.py 保持一致的分桶间隔（毫秒）。 */
export const HISTORY_BUCKET_MS: Record<TimeRange, number> = {
  "24H": 5 * 60_000,
  "7D": 30 * 60_000,
  "30D": 2 * 60 * 60_000,
};

/** 超过 2.5 倍分桶跨度视为采样空档，折线在此处断开而不做虚假插值。 */
export function maxGapMsForRange(range: TimeRange): number {
  return Math.round(HISTORY_BUCKET_MS[range] * 2.5);
}

/** 根据时间戳序列自动推断合理的最大连续间隔（当组件不明确知道 TimeRange 时使用）。 */
export function inferMaxGapMs(timestampsMs: number[], fallbackMs = 15 * 60_000): number {
  if (timestampsMs.length < 3) return fallbackMs;
  const deltas: number[] = [];
  for (let i = 1; i < timestampsMs.length; i += 1) {
    const d = timestampsMs[i] - timestampsMs[i - 1];
    if (d > 0) deltas.push(d);
  }
  if (deltas.length === 0) return fallbackMs;
  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  // 至少保留 30 秒，避免 1 秒实时流被短抖动切碎。
  return Math.max(30_000, Math.round(median * 2.5));
}

export interface TimedValue {
  timeMs: number;
  value: number;
  sourceIndex: number;
}

export interface PlottedPoint extends TimedValue {
  x: number;
  y: number;
}

export interface GapBand {
  x1: number;
  x2: number;
  fromMs: number;
  toMs: number;
}

export interface GapAwareSegment {
  points: PlottedPoint[];
  lineD: string;
  areaD: string;
}

export interface GapAwareChartGeometry {
  segments: GapAwareSegment[];
  flatPoints: PlottedPoint[];
  gaps: GapBand[];
  startMs: number;
  endMs: number;
}

/** 按真实时间间隔把有序时间序列切分为连续段，跨空档不连线。 */
export function splitSeriesByGaps<T>(
  items: T[],
  getTimeMs: (item: T) => number,
  maxGapMs: number,
): T[][] {
  if (items.length === 0) return [];
  const segments: T[][] = [];
  let current: T[] = [];
  let prevTime: number | null = null;

  for (const item of items) {
    const timeMs = getTimeMs(item);
    if (!Number.isFinite(timeMs)) continue;
    if (prevTime !== null && timeMs - prevTime > maxGapMs && current.length > 0) {
      segments.push(current);
      current = [];
    }
    current.push(item);
    prevTime = timeMs;
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export interface BuildGapPathsOptions {
  width: number;
  height: number;
  padX?: number;
  padY?: number;
  minVal: number;
  maxVal: number;
  maxGapMs: number;
  startMs?: number;
  endMs?: number;
}

/**
 * 基于真实时间戳而非数组下标定位 X 坐标，并在相邻点间距超过 maxGapMs 时断开折线与面积填充。
 */
export function buildGapAwarePaths(
  series: TimedValue[],
  options: BuildGapPathsOptions,
): GapAwareChartGeometry {
  const { width, height, padX = 0, padY = 4, minVal, maxVal, maxGapMs } = options;
  const valid = series.filter((pt) => Number.isFinite(pt.timeMs) && Number.isFinite(pt.value));
  if (valid.length === 0) {
    return { segments: [], flatPoints: [], gaps: [], startMs: 0, endMs: 0 };
  }

  const startMs = options.startMs ?? valid[0].timeMs;
  const endMs = options.endMs ?? valid[valid.length - 1].timeMs;
  const timeSpan = Math.max(1, endMs - startMs);
  const valSpan = maxVal - minVal || 1;
  const plotW = Math.max(1, width - padX * 2);
  const plotH = Math.max(1, height - padY * 2);
  const baseY = height - padY;

  const plotted: PlottedPoint[] = valid.map((pt) => {
    const ratioX = valid.length === 1 && options.startMs === undefined && options.endMs === undefined
      ? 0.5
      : Math.min(1, Math.max(0, (pt.timeMs - startMs) / timeSpan));
    const ratioY = Math.min(1, Math.max(0, (pt.value - minVal) / valSpan));
    return {
      ...pt,
      x: padX + ratioX * plotW,
      y: padY + (1 - ratioY) * plotH,
    };
  });

  const rawSegments = splitSeriesByGaps(plotted, (p) => p.timeMs, maxGapMs);
  const gaps: GapBand[] = [];
  for (let i = 1; i < rawSegments.length; i += 1) {
    const prevEnd = rawSegments[i - 1][rawSegments[i - 1].length - 1];
    const nextStart = rawSegments[i][0];
    gaps.push({
      x1: prevEnd.x,
      x2: nextStart.x,
      fromMs: prevEnd.timeMs,
      toMs: nextStart.timeMs,
    });
  }

  const segments: GapAwareSegment[] = rawSegments.map((pts) => {
    const lineD = pts
      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
      .join(" ");
    const first = pts[0];
    const last = pts[pts.length - 1];
    const areaD = pts.length >= 2
      ? `${lineD} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`
      : "";
    return { points: pts, lineD, areaD };
  });

  return { segments, flatPoints: plotted, gaps, startMs, endMs };
}

/** 按真实 X 坐标查找距离指针最近的采样点（适配存在采样空档的时间轴）。 */
export function findNearestTimePoint(
  points: PlottedPoint[],
  targetX: number,
): PlottedPoint | null {
  if (points.length === 0) return null;
  let best = points[0];
  let bestDist = Math.abs(points[0].x - targetX);
  for (let i = 1; i < points.length; i += 1) {
    const dist = Math.abs(points[i].x - targetX);
    if (dist < bestDist) {
      bestDist = dist;
      best = points[i];
    }
  }
  return best;
}
