import { useId, useMemo, useRef, useState } from "react";
import type { TimeRange } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";
import {
  buildGapAwarePaths,
  findNearestTimePoint,
  inferMaxGapMs,
  maxGapMsForRange,
} from "../../utils/historyGaps";

interface VitalsSparklineProps {
  values: number[];
  timestamps?: string[];
  range?: TimeRange;
  tintColor: string;
  height?: number;
  showArea?: boolean;
  unit?: string;
  formatValue?: (val: number) => string;
}

export function VitalsSparkline({
  values,
  timestamps,
  range,
  tintColor,
  height = 38,
  showArea = true,
  unit = "",
  formatValue,
}: VitalsSparklineProps) {
  const gradientId = useId().replace(/:/g, "_");
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const hasData = values && values.length > 0;
  const safeValues = useMemo(() => (hasData ? values : [0, 0]), [hasData, values]);
  const min = Math.min(...safeValues);
  const max = Math.max(...safeValues);

  const paddingTop = 4;
  const paddingBottom = 4;

  const useTimed = Boolean(timestamps && timestamps.length === values.length && values.length >= 2);

  const geometry = useMemo(() => {
    if (useTimed && timestamps) {
      const parsedMs = timestamps.map((t) => Date.parse(t));
      if (parsedMs.every((t) => Number.isFinite(t))) {
        const maxGapMs = range ? maxGapMsForRange(range) : inferMaxGapMs(parsedMs);
        const series = values.map((val, idx) => ({
          timeMs: parsedMs[idx],
          value: val,
          sourceIndex: idx,
        }));
        return buildGapAwarePaths(series, {
          width: 100,
          height,
          padX: 0,
          padY: paddingTop,
          minVal: min,
          maxVal: max === min ? min + (max > 0 ? max : 1) : max,
          maxGapMs,
        });
      }
    }

    // 兼容未传入 timestamps 的调用：按等距横坐标绘制
    const span = max - min || (max > 0 ? max : 1);
    const drawHeight = Math.max(10, height - paddingTop - paddingBottom);
    const pts = safeValues.map((val, idx) => {
      const x = safeValues.length > 1 ? (idx / (safeValues.length - 1)) * 100 : 50;
      const normalized = (val - min) / span;
      const y = paddingTop + (1 - normalized) * drawHeight;
      return { x, y, value: val, timeMs: idx, sourceIndex: idx };
    });
    const lineD = pts.length > 0
      ? `M ${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L ")}`
      : "";
    const areaD = pts.length >= 2
      ? `${lineD} L 100,${height} L 0,${height} Z`
      : "";
    return {
      segments: pts.length > 0 ? [{ points: pts, lineD, areaD }] : [],
      flatPoints: pts,
      gaps: [],
      startMs: 0,
      endMs: Math.max(1, pts.length - 1),
    };
  }, [useTimed, timestamps, values, safeValues, range, height, min, max]);

  const lastPoint = geometry.flatPoints[geometry.flatPoints.length - 1];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || geometry.flatPoints.length <= 1) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const targetX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * 100;
    const nearest = findNearestTimePoint(geometry.flatPoints, targetX);
    if (nearest) setHoverIndex(nearest.sourceIndex);
  };

  const handleMouseLeave = () => {
    setHoverIndex(null);
  };

  const activePoint =
    hoverIndex !== null
      ? geometry.flatPoints.find((p) => p.sourceIndex === hoverIndex) ?? null
      : null;
  const activeValue = hoverIndex !== null && safeValues[hoverIndex] !== undefined ? safeValues[hoverIndex] : null;

  const displayFormatter = (val: number) => {
    if (formatValue) return formatValue(val);
    return `${formatCompact(val)}${unit ? ` ${unit}` : ""}`;
  };

  return (
    <div
      style={{ position: "relative", width: "100%", height: `${height}px` }}
      onMouseLeave={handleMouseLeave}
    >
      {/* 悬停微提示 Tooltip */}
      {activePoint && activeValue !== null && (
        <div
          className="sparkline-tooltip"
          style={{
            left: `${activePoint.x}%`,
          }}
        >
          {displayFormatter(activeValue)}
        </div>
      )}

      <svg
        ref={svgRef}
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        className="vitals-sparkline-svg"
        style={{ width: "100%", height: "100%", overflow: "visible", cursor: "crosshair" }}
        onMouseMove={handleMouseMove}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`spark-grad-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={tintColor} stopOpacity="0.32" />
            <stop offset="80%" stopColor={tintColor} stopOpacity="0.04" />
            <stop offset="100%" stopColor={tintColor} stopOpacity="0" />
          </linearGradient>
        </defs>

        {geometry.segments.map((seg, idx) => (
          <g key={`sp-${idx}`}>
            {showArea && seg.areaD && (
              <path d={seg.areaD} fill={`url(#spark-grad-${gradientId})`} />
            )}
            {seg.lineD && (
              <path
                d={seg.lineD}
                fill="none"
                stroke={tintColor}
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
        ))}

        {/* 鼠标悬停标尺虚线 */}
        {activePoint && (
          <line
            x1={activePoint.x}
            y1={0}
            x2={activePoint.x}
            y2={height}
            className="sparkline-scrubber-line"
          />
        )}

        {/* 鼠标悬停高亮点 */}
        {activePoint ? (
          <circle
            cx={activePoint.x}
            cy={activePoint.y}
            r="3.5"
            fill={tintColor}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
        ) : (
          lastPoint && hasData && max > 0 && (
            <circle
              cx={lastPoint.x}
              cy={lastPoint.y}
              r="2.5"
              fill={tintColor}
              stroke="#18191c"
              strokeWidth="1"
            />
          )
        )}
      </svg>
    </div>
  );
}
