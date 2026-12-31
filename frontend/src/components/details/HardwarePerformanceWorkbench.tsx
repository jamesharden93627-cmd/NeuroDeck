import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  HardwareLiveSample,
  HardwareSnapshot,
  TimeRange,
  TrendPoint,
} from "../../types/dashboard";
import { formatDuration, formatPercent } from "../../utils/format";
import {
  buildMonotoneAreaPath,
  buildMonotoneSmoothPath,
  formatBitRateFromMb,
  formatByteRateMb,
  niceRateCeilingMb,
  type ChartXY,
} from "../../utils/smoothChart";

export type HardwareDeviceKey = "cpu" | "memory" | "disk" | "network" | "gpu";

interface HardwarePerformanceWorkbenchProps {
  hardware: HardwareSnapshot;
  hardwareLive: HardwareLiveSample[];
  history: TrendPoint[];
  range: TimeRange;
  activeDevice: HardwareDeviceKey;
  onSelectDevice: (device: HardwareDeviceKey) => void;
}

const THROTTLE_LABELS: Record<string, { zh: string; en: string }> = {
  power_cap: { zh: "功耗墙", en: "Power cap" },
  sw_thermal: { zh: "软件温控", en: "SW thermal" },
  hw_thermal: { zh: "硬件温控", en: "HW thermal" },
  hw_slowdown: { zh: "硬件降频", en: "HW slowdown" },
  power_brake: { zh: "外部功率制动", en: "Power brake" },
  sync_boost: { zh: "同步加速", en: "Sync boost" },
  display_clock: { zh: "显示时钟", en: "Display clock" },
};

const DEVICE_ACCENT: Record<HardwareDeviceKey, string> = {
  cpu: "var(--v-cyan)",
  memory: "var(--v-purple)",
  disk: "var(--v-amber)",
  network: "var(--v-green)",
  gpu: "var(--v-pink)",
};

function labelThrottleReason(reason: string, isZh: boolean): string {
  const hit = THROTTLE_LABELS[reason];
  if (hit) return isZh ? hit.zh : hit.en;
  return reason;
}

function formatFanReadout(hardware: HardwareSnapshot, isZh: boolean): string {
  if (hardware.gpu_fan_state === "no_fan") {
    return isZh ? "无风扇" : "No Fan";
  }
  if (hardware.gpu_fan_percent !== null && hardware.gpu_fan_percent !== undefined) {
    if (hardware.gpu_fan_state === "stopped" || hardware.gpu_fan_percent === 0) {
      return isZh
        ? `${hardware.gpu_fan_percent.toFixed(0)}% · 停转`
        : `${hardware.gpu_fan_percent.toFixed(0)}% · Stopped`;
    }
    return `${hardware.gpu_fan_percent.toFixed(0)}%`;
  }
  return "—";
}

function formatSourceLabel(source?: string | null): string | null {
  if (!source) return null;
  if (source === "nvml") return "NVML";
  if (source === "adl") return "AMD ADL2";
  if (source === "nvidia-smi") return "nvidia-smi";
  if (source === "windows") return "Win Perf";
  return source;
}

function formatGhz(mhz: number | undefined): string {
  if (!mhz || mhz <= 0) return "—";
  return `${(mhz / 1000).toFixed(2)} GHz`;
}

function splitRate(formatted: string): { num: string; unit: string } {
  const parts = formatted.split(" ");
  return { num: parts[0] ?? formatted, unit: parts.slice(1).join(" ") };
}

function formatClockTime(ts: string): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return ts;
  }
}

function toPoints(
  values: number[],
  width: number,
  height: number,
  padY: number,
  maxVal: number,
): ChartXY[] {
  const safeMax = Math.max(1e-4, maxVal);
  const plotH = Math.max(1, height - padY * 2);
  if (values.length === 0) return [];
  if (values.length === 1) {
    const clamped = Math.min(safeMax, Math.max(0, values[0]));
    const y = padY + plotH * (1 - clamped / safeMax);
    return [
      { x: 0, y },
      { x: width, y },
    ];
  }
  const denom = values.length - 1;
  return values.map((val, idx) => {
    const clamped = Math.min(safeMax, Math.max(0, Number.isFinite(val) ? val : 0));
    return {
      x: (idx / denom) * width,
      y: padY + plotH * (1 - clamped / safeMax),
    };
  });
}

function MiniSparkline({
  values,
  maxVal,
  color,
  uid,
  width = 76,
  height = 40,
}: {
  values: number[];
  maxVal: number;
  color: string;
  uid: string;
  width?: number;
  height?: number;
}) {
  const pts = useMemo(() => toPoints(values, width, height, 3, maxVal), [values, width, height, maxVal]);
  const lineD = useMemo(() => buildMonotoneSmoothPath(pts), [pts]);
  const areaD = useMemo(() => buildMonotoneAreaPath(pts, height), [pts, height]);

  return (
    <div className="hw-mini-spark-box" style={{ borderColor: `color-mix(in srgb, ${color} 34%, var(--v-border))` }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="hw-mini-spark-svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`mini-grad-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {areaD ? <path d={areaD} fill={`url(#mini-grad-${uid})`} /> : null}
        {lineD ? (
          <path
            d={lineD}
            fill="none"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
    </div>
  );
}

interface SmoothChartProps {
  uid: string;
  primaryValues: number[];
  secondaryValues?: number[];
  timestamps: string[];
  maxVal: number;
  primaryColor: string;
  secondaryColor?: string;
  unitLabel: string;
  ceilingLabel: string;
  leftAxisLabel: string;
  rightAxisLabel: string;
  primaryLegend: string;
  secondaryLegend?: string;
  formatTooltipValue: (value: number) => string;
  compact?: boolean;
  secondaryDashed?: boolean;
}

function SmoothRollingChart({
  uid,
  primaryValues,
  secondaryValues,
  timestamps,
  maxVal,
  primaryColor,
  secondaryColor,
  unitLabel,
  ceilingLabel,
  leftAxisLabel,
  rightAxisLabel,
  primaryLegend,
  secondaryLegend,
  formatTooltipValue,
  compact = false,
  secondaryDashed = true,
}: SmoothChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 820;
  const height = compact ? 132 : 232;
  const padY = compact ? 8 : 10;

  const primaryPts = useMemo(
    () => toPoints(primaryValues, width, height, padY, maxVal),
    [primaryValues, width, height, padY, maxVal],
  );
  const secondaryPts = useMemo(
    () => (secondaryValues ? toPoints(secondaryValues, width, height, padY, maxVal) : []),
    [secondaryValues, width, height, padY, maxVal],
  );

  const primaryLine = useMemo(() => buildMonotoneSmoothPath(primaryPts), [primaryPts]);
  const primaryArea = useMemo(() => buildMonotoneAreaPath(primaryPts, height), [primaryPts, height]);
  const secondaryLine = useMemo(() => buildMonotoneSmoothPath(secondaryPts), [secondaryPts]);

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || primaryValues.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * Math.max(0, primaryValues.length - 1));
    setHoverIdx(idx);
  };

  const activeIndex =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < primaryValues.length ? hoverIdx : null;
  const hoverPt =
    activeIndex !== null
      ? primaryPts[Math.min(activeIndex, primaryPts.length - 1)] ?? null
      : null;
  const hoverSecPt =
    activeIndex !== null && secondaryPts.length > 0
      ? secondaryPts[Math.min(activeIndex, secondaryPts.length - 1)] ?? null
      : null;
  const hoverLeftPct = hoverPt ? (hoverPt.x / width) * 100 : 0;

  return (
    <div className={`hw-stage-chart-block${compact ? " is-compact" : ""}`}>
      <div className="hw-stage-chart-top">
        <span className="hw-stage-chart-unit">{unitLabel}</span>
        <span className="hw-stage-chart-ceiling">{ceilingLabel}</span>
      </div>

      <div
        className="hw-stage-chart-frame"
        style={{ borderColor: `color-mix(in srgb, ${primaryColor} 32%, var(--v-border))` }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="hw-stage-chart-svg"
          onMouseMove={handleMove}
          role="img"
          aria-label={`${unitLabel} ${ceilingLabel}`}
        >
          <defs>
            <linearGradient id={`stage-grad-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={primaryColor} stopOpacity="0.26" />
              <stop offset="100%" stopColor={primaryColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {[0.25, 0.5, 0.75].map((r) => (
            <line
              key={`h-${r}`}
              x1={0}
              y1={padY + r * (height - padY * 2)}
              x2={width}
              y2={padY + r * (height - padY * 2)}
              stroke="var(--v-svg-grid)"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
            <line
              key={`v-${n}`}
              x1={(n / 10) * width}
              y1={0}
              x2={(n / 10) * width}
              y2={height}
              stroke="var(--v-svg-grid-v)"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {primaryArea ? <path d={primaryArea} fill={`url(#stage-grad-${uid})`} /> : null}
          {secondaryLine ? (
            <path
              d={secondaryLine}
              fill="none"
              stroke={secondaryColor ?? primaryColor}
              strokeOpacity={secondaryColor ? 0.88 : 0.7}
              strokeWidth="1.5"
              strokeDasharray={secondaryDashed ? "5 4" : undefined}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {primaryLine ? (
            <path
              d={primaryLine}
              fill="none"
              stroke={primaryColor}
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}

          {hoverPt ? (
            <>
              <line
                x1={hoverPt.x}
                y1={0}
                x2={hoverPt.x}
                y2={height}
                stroke="var(--v-svg-scrubber)"
                strokeDasharray="3 3"
                vectorEffect="non-scaling-stroke"
              />
              <circle cx={hoverPt.x} cy={hoverPt.y} r="4" fill={primaryColor} stroke="var(--v-card)" strokeWidth="1.6" />
              {hoverSecPt ? (
                <circle
                  cx={hoverSecPt.x}
                  cy={hoverSecPt.y}
                  r="3.2"
                  fill={secondaryColor ?? primaryColor}
                  stroke="var(--v-card)"
                  strokeWidth="1.4"
                />
              ) : null}
            </>
          ) : null}
        </svg>

        {activeIndex !== null && hoverPt ? (
          <div
            className={`hw-stage-tooltip${hoverLeftPct > 72 ? " is-left" : ""}`}
            style={{ left: `${hoverLeftPct}%` }}
          >
            <div className="hw-stage-tooltip-time">
              {timestamps[activeIndex] ? formatClockTime(timestamps[activeIndex]) : `#${activeIndex + 1}`}
            </div>
            <div className="hw-stage-tooltip-row">
              <span className="hw-legend-swatch" style={{ backgroundColor: primaryColor }} />
              <span>{primaryLegend}</span>
              <strong>{formatTooltipValue(primaryValues[activeIndex] ?? 0)}</strong>
            </div>
            {secondaryValues && secondaryLegend ? (
              <div className="hw-stage-tooltip-row">
                <span
                  className="hw-legend-swatch is-dashed"
                  style={{ borderColor: secondaryColor ?? primaryColor }}
                />
                <span>{secondaryLegend}</span>
                <strong>{formatTooltipValue(secondaryValues[activeIndex] ?? 0)}</strong>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="hw-stage-chart-bottom">
        <span>{leftAxisLabel}</span>
        <span>{rightAxisLabel}</span>
      </div>

      <div className="hw-stage-legend">
        <span className="hw-stage-legend-item">
          <i className="hw-legend-line" style={{ backgroundColor: primaryColor }} />
          {primaryLegend}
        </span>
        {secondaryLegend ? (
          <span className="hw-stage-legend-item">
            <i
              className="hw-legend-line is-dashed"
              style={{ borderColor: secondaryColor ?? primaryColor }}
            />
            {secondaryLegend}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function HardwarePerformanceWorkbench({
  hardware,
  hardwareLive,
  history,
  range,
  activeDevice,
  onSelectDevice,
}: HardwarePerformanceWorkbenchProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");
  const [subTab, setSubTab] = useState<"overview" | "details">("overview");
  const [cpuChartMode, setCpuChartMode] = useState<"overall" | "per_core">("overall");

  // 优先使用 useDashboard 连续收集的 1 秒级 60 采样环形缓冲；刚打开页面不足 2 点时用历史平滑兜底
  const { series, isLiveWindow } = useMemo(() => {
    if (hardwareLive.length >= 2) {
      return { series: hardwareLive, isLiveWindow: true };
    }
    const tail = history.slice(-60);
    if (tail.length >= 2) {
      const mapped: HardwareLiveSample[] = tail.map((pt) => ({
        timestamp: pt.timestamp,
        timeMs: Date.parse(pt.timestamp) || 0,
        cpu_usage: pt.cpu_usage ?? 0,
        cpu_kernel_usage: pt.cpu_kernel_usage ?? 0,
        cpu_per_core_usage: [],
        ram_percent: pt.ram_usage ?? 0,
        ram_used_gb: hardware.ram_total_gb > 0 ? ((pt.ram_usage ?? 0) / 100) * hardware.ram_total_gb : 0,
        disk_read_mb_s: pt.disk_read_mb_s ?? 0,
        disk_write_mb_s: pt.disk_write_mb_s ?? 0,
        net_recv_mb_s: pt.net_recv_mb_s ?? 0,
        net_send_mb_s: pt.net_send_mb_s ?? 0,
        gpu_usage: pt.gpu_usage ?? 0,
        vram_percent: pt.vram_usage ?? 0,
        gpu_temperature_c: pt.gpu_temperature_c ?? null,
        gpu_power_w: null,
      }));
      return { series: mapped, isLiveWindow: false };
    }
    const ramPct = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
    const vramPct = formatPercent(hardware.vram_used_gb, hardware.vram_total_gb);
    const fallbackSample: HardwareLiveSample = {
      timestamp: "",
      timeMs: 0,
      cpu_usage: hardware.cpu_usage ?? 0,
      cpu_kernel_usage: hardware.cpu_kernel_usage ?? 0,
      cpu_per_core_usage: hardware.cpu_per_core_usage ?? [],
      ram_percent: ramPct,
      ram_used_gb: hardware.ram_used_gb ?? 0,
      disk_read_mb_s: hardware.disk_read_mb_s ?? 0,
      disk_write_mb_s: hardware.disk_write_mb_s ?? 0,
      net_recv_mb_s: hardware.net_recv_mb_s ?? 0,
      net_send_mb_s: hardware.net_send_mb_s ?? 0,
      gpu_usage: hardware.gpu_available ? hardware.gpu_usage : 0,
      vram_percent: hardware.gpu_available ? vramPct : 0,
      gpu_temperature_c: hardware.gpu_temperature_c,
      gpu_power_w: hardware.gpu_power_w,
    };
    return { series: [fallbackSample, fallbackSample], isLiveWindow: true };
  }, [hardwareLive, history, hardware]);

  const timestamps = useMemo(() => series.map((s) => s.timestamp), [series]);
  const windowSpanSec = useMemo(() => {
    if (!isLiveWindow || series.length < 2) return 0;
    const first = series[0].timeMs;
    const last = series[series.length - 1].timeMs;
    if (!first || !last || last <= first) return series.length;
    return Math.min(60, Math.max(2, Math.round((last - first) / 1000)));
  }, [series, isLiveWindow]);

  const leftAxisLabel = isLiveWindow
    ? isZh
      ? `${windowSpanSec || 60} 秒`
      : `${windowSpanSec || 60}s`
    : series[0]?.timestamp
      ? formatClockTime(series[0].timestamp)
      : range;
  const rightAxisLabel = isLiveWindow ? "0" : isZh ? "当前" : "Now";

  // Series slices
  const cpuSeries = useMemo(() => series.map((s) => s.cpu_usage), [series]);
  const cpuKernelSeries = useMemo(() => series.map((s) => s.cpu_kernel_usage), [series]);
  const ramSeries = useMemo(() => series.map((s) => s.ram_percent), [series]);
  const diskReadSeries = useMemo(() => series.map((s) => s.disk_read_mb_s), [series]);
  const diskWriteSeries = useMemo(() => series.map((s) => s.disk_write_mb_s), [series]);
  const diskCombinedSeries = useMemo(
    () => series.map((s) => s.disk_read_mb_s + s.disk_write_mb_s),
    [series],
  );
  const netRecvSeries = useMemo(() => series.map((s) => s.net_recv_mb_s), [series]);
  const netSendSeries = useMemo(() => series.map((s) => s.net_send_mb_s), [series]);
  const netCombinedSeries = useMemo(
    () => series.map((s) => s.net_recv_mb_s + s.net_send_mb_s),
    [series],
  );
  const gpuSeries = useMemo(() => series.map((s) => s.gpu_usage), [series]);
  const vramSeries = useMemo(() => series.map((s) => s.vram_percent), [series]);

  // Derived metrics
  const ramPct = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
  const vramPct = formatPercent(hardware.vram_used_gb, hardware.vram_total_gb);
  const ramAvailableGb =
    hardware.ram_available_gb !== undefined
      ? hardware.ram_available_gb
      : Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb);
  const ramCachedGb = Math.max(0, hardware.ram_cached_gb ?? 0);
  const ramFreeGb =
    hardware.ram_free_gb !== null && hardware.ram_free_gb !== undefined
      ? Math.max(0, hardware.ram_free_gb)
      : Math.max(0, ramAvailableGb - ramCachedGb);

  const diskRead = hardware.disk_read_mb_s ?? 0;
  const diskWrite = hardware.disk_write_mb_s ?? 0;
  const diskPeakRead = Math.max(diskRead, ...diskReadSeries, 0);
  const diskPeakWrite = Math.max(diskWrite, ...diskWriteSeries, 0);
  const diskCeiling = niceRateCeilingMb(Math.max(diskPeakRead, diskPeakWrite), 10);
  const diskCombinedCeiling = niceRateCeilingMb(Math.max(diskRead + diskWrite, ...diskCombinedSeries), 10);

  const netRecv = hardware.net_recv_mb_s ?? 0;
  const netSend = hardware.net_send_mb_s ?? 0;
  const netPeakRecv = Math.max(netRecv, ...netRecvSeries, 0);
  const netPeakSend = Math.max(netSend, ...netSendSeries, 0);
  const netCeiling = niceRateCeilingMb(Math.max(netPeakRecv, netPeakSend), 1);
  const netCombinedCeiling = niceRateCeilingMb(Math.max(netRecv + netSend, ...netCombinedSeries), 1);

  const perCoreCurrent = hardware.cpu_per_core_usage ?? [];
  const hasPerCore = perCoreCurrent.length > 1;
  const volumes = hardware.disk_volumes ?? [];
  const primaryVolume = volumes[0] ?? null;

  const activeThrottles = hardware.gpu_throttle_reasons ?? [];
  const cumulativeThrottles = Object.entries(hardware.gpu_throttle_seconds ?? {}).filter(
    ([, sec]) => sec > 0,
  );
  const showThrottleStrip =
    hardware.gpu_available &&
    (activeThrottles.length > 0 || cumulativeThrottles.length > 0 || Boolean(hardware.gpu_low_power));

  const cpuPeak = Math.max(hardware.cpu_usage, ...cpuSeries, 0);
  const cpuAvg =
    cpuSeries.length > 0 ? cpuSeries.reduce((acc, v) => acc + v, 0) / cpuSeries.length : hardware.cpu_usage;
  const ramPeak = Math.max(ramPct, ...ramSeries, 0);
  const ramAvg =
    ramSeries.length > 0 ? ramSeries.reduce((acc, v) => acc + v, 0) / ramSeries.length : ramPct;

  const sidebarItems: Array<{
    key: HardwareDeviceKey;
    title: string;
    subtitle: string;
    readout: string;
    sparkValues: number[];
    sparkMax: number;
    color: string;
  }> = [
    {
      key: "cpu",
      title: "CPU",
      subtitle: hardware.cpu_name || (isZh ? "主机处理器" : "Host Processor"),
      readout: `${hardware.cpu_usage.toFixed(0)}%${hardware.cpu_frequency_mhz > 0 ? ` ${formatGhz(hardware.cpu_frequency_mhz)}` : ""}`,
      sparkValues: cpuSeries,
      sparkMax: 100,
      color: DEVICE_ACCENT.cpu,
    },
    {
      key: "memory",
      title: isZh ? "内存" : "Memory",
      subtitle: `${hardware.ram_total_gb.toFixed(1)} GB RAM`,
      readout: `${hardware.ram_used_gb.toFixed(1)} / ${hardware.ram_total_gb.toFixed(1)} GB (${ramPct.toFixed(0)}%)`,
      sparkValues: ramSeries,
      sparkMax: 100,
      color: DEVICE_ACCENT.memory,
    },
    {
      key: "disk",
      title: isZh ? "磁盘" : "Disk",
      subtitle: primaryVolume
        ? `${primaryVolume.mount} · ${primaryVolume.fstype || "Storage"} (${primaryVolume.percent.toFixed(0)}%)`
        : isZh
          ? "磁盘实时吞吐"
          : "Disk Throughput",
      readout: isZh
        ? `读 ${formatByteRateMb(diskRead)} · 写 ${formatByteRateMb(diskWrite)}`
        : `R ${formatByteRateMb(diskRead)} · W ${formatByteRateMb(diskWrite)}`,
      sparkValues: diskCombinedSeries,
      sparkMax: diskCombinedCeiling,
      color: DEVICE_ACCENT.disk,
    },
    {
      key: "network",
      title: isZh ? "网络" : "Network",
      subtitle: hardware.net_interface_name || (isZh ? "活动网络接口" : "Active Adapter"),
      readout: isZh
        ? `收 ${formatByteRateMb(netRecv)} · 发 ${formatByteRateMb(netSend)}`
        : `↓ ${formatByteRateMb(netRecv)} · ↑ ${formatByteRateMb(netSend)}`,
      sparkValues: netCombinedSeries,
      sparkMax: netCombinedCeiling,
      color: DEVICE_ACCENT.network,
    },
    {
      key: "gpu",
      title: "GPU",
      subtitle: hardware.gpu_available
        ? hardware.gpu_name
        : isZh
          ? "未检测到独立显卡"
          : "No dedicated GPU",
      readout: hardware.gpu_available
        ? [
            `${hardware.gpu_usage.toFixed(0)}%`,
            hardware.gpu_temperature_c !== null ? `${hardware.gpu_temperature_c.toFixed(0)}°C` : "",
            hardware.gpu_power_w !== null ? `${hardware.gpu_power_w.toFixed(0)} W` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "—",
      sparkValues: gpuSeries,
      sparkMax: 100,
      color: DEVICE_ACCENT.gpu,
    },
  ];

  // Composition bar percentages for Memory
  const ramTotalSafe = Math.max(0.1, hardware.ram_total_gb);
  const ramInUsePct = Math.min(100, (hardware.ram_used_gb / ramTotalSafe) * 100);
  const ramCachedPct = Math.min(Math.max(0, 100 - ramInUsePct), (ramCachedGb / ramTotalSafe) * 100);
  const ramFreePct = Math.max(0, 100 - ramInUsePct - ramCachedPct);

  const stageTitleMap: Record<HardwareDeviceKey, string> = {
    cpu: "CPU",
    memory: isZh ? "内存" : "Memory",
    disk: isZh ? "磁盘" : "Disk",
    network: isZh ? "网络" : "Network",
    gpu: "GPU",
  };

  const stageRightModel = (() => {
    if (activeDevice === "cpu") return hardware.cpu_name || (isZh ? "主机处理器" : "Host Processor");
    if (activeDevice === "memory") return `${hardware.ram_total_gb.toFixed(1)} GB ${isZh ? "系统内存" : "System RAM"}`;
    if (activeDevice === "disk") {
      return volumes.length > 0
        ? `${volumes.length} ${isZh ? "个挂载卷" : "Volumes"}${primaryVolume ? ` · ${primaryVolume.mount}` : ""}`
        : isZh
          ? "全盘聚合 I/O"
          : "Aggregate Disk I/O";
    }
    if (activeDevice === "network") return hardware.net_interface_name || (isZh ? "活动网卡" : "Active Adapter");
    return hardware.gpu_available ? hardware.gpu_name : isZh ? "未检测到显卡" : "No GPU Detected";
  })();

  const diskReadSplit = splitRate(formatByteRateMb(diskRead));
  const diskWriteSplit = splitRate(formatByteRateMb(diskWrite));
  const diskTotalSplit = splitRate(formatByteRateMb(diskRead + diskWrite));
  const diskPeakRSplit = splitRate(formatByteRateMb(diskPeakRead));
  const diskPeakWSplit = splitRate(formatByteRateMb(diskPeakWrite));

  const netRecvSplit = splitRate(formatByteRateMb(netRecv));
  const netSendSplit = splitRate(formatByteRateMb(netSend));
  const netRecvBitSplit = splitRate(formatBitRateFromMb(netRecv));
  const netSendBitSplit = splitRate(formatBitRateFromMb(netSend));
  const netPeakRSplit = splitRate(formatByteRateMb(netPeakRecv));
  const netPeakSSplit = splitRate(formatByteRateMb(netPeakSend));

  const gpuSourceLabel = formatSourceLabel(hardware.gpu_telemetry_source);
  const gpuKindLabel =
    hardware.gpu_kind === "discrete"
      ? isZh
        ? "独显 dGPU"
        : "Discrete GPU"
      : hardware.gpu_kind === "integrated"
        ? isZh
          ? "核显 iGPU"
          : "Integrated GPU"
        : null;

  return (
    <section className="hw-workbench" aria-label={isZh ? "硬件性能工作台" : "Hardware Performance Workbench"}>
      {/* 左侧 Argus 风格设备侧栏：选中态 3px 色条 + 右侧迷你平滑波形 */}
      <aside className="hw-device-sidebar" aria-label={isZh ? "硬件设备切换" : "Hardware Devices"}>
        {sidebarItems.map((item) => {
          const isSelected = activeDevice === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`hw-device-item${isSelected ? " is-selected" : ""}`}
              style={{ "--device-accent": item.color } as React.CSSProperties}
              onClick={() => onSelectDevice(item.key)}
              aria-pressed={isSelected}
            >
              <div className="hw-device-copy">
                <strong className="hw-device-name">{item.title}</strong>
                <span className="hw-device-sub" title={item.subtitle}>
                  {item.subtitle}
                </span>
                <span className="hw-device-readout">{item.readout}</span>
              </div>
              <MiniSparkline
                values={item.sparkValues}
                maxVal={item.sparkMax}
                color={item.color}
                uid={`${uid}-${item.key}`}
              />
            </button>
          );
        })}
      </aside>

      {/* 右侧主舞台：顶部标题 + 概览/详情切换 + 单调三次平滑曲线 + 底部指标与规格双栏 */}
      <div className="hw-stage panel">
        <header className="hw-stage-header">
          <div className="hw-stage-title-group">
            <h2>{stageTitleMap[activeDevice]}</h2>
            <div className="hw-pill-toggle" role="tablist" aria-label={isZh ? "视图模式" : "View mode"}>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "overview"}
                className={subTab === "overview" ? "is-active" : ""}
                onClick={() => setSubTab("overview")}
              >
                {isZh ? "概览" : "Overview"}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "details"}
                className={subTab === "details" ? "is-active" : ""}
                onClick={() => setSubTab("details")}
              >
                {isZh ? "详情" : "Details"}
              </button>
            </div>

            {activeDevice === "cpu" && subTab === "overview" && hasPerCore ? (
              <div className="hw-pill-toggle is-subtle" role="tablist" aria-label={isZh ? "CPU 曲线模式" : "CPU chart mode"}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={cpuChartMode === "overall"}
                  className={cpuChartMode === "overall" ? "is-active" : ""}
                  onClick={() => setCpuChartMode("overall")}
                >
                  {isZh ? "整体" : "Overall"}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={cpuChartMode === "per_core"}
                  className={cpuChartMode === "per_core" ? "is-active" : ""}
                  onClick={() => setCpuChartMode("per_core")}
                >
                  {isZh ? `多核 (${perCoreCurrent.length})` : `Cores (${perCoreCurrent.length})`}
                </button>
              </div>
            ) : null}
          </div>

          <div className="hw-stage-model-meta">
            {activeDevice === "gpu" && hardware.gpu_available ? (
              <div className="hw-stage-badges">
                {gpuKindLabel ? <span className="hw-meta-pill">{gpuKindLabel}</span> : null}
                {gpuSourceLabel ? <span className="hw-meta-pill is-accent">{gpuSourceLabel}</span> : null}
                {hardware.gpu_low_power ? (
                  <span className="hw-meta-pill is-muted">{isZh ? "低功耗退避" : "Low Power"}</span>
                ) : null}
              </div>
            ) : null}
            <span className="hw-stage-model-name" title={stageRightModel}>
              {stageRightModel}
            </span>
          </div>
        </header>

        {/* ======================== CPU ======================== */}
        {activeDevice === "cpu" ? (
          subTab === "overview" ? (
            <>
              {cpuChartMode === "per_core" && hasPerCore ? (
                <div className="hw-multicore-wrap">
                  <div className="hw-stage-chart-top">
                    <span className="hw-stage-chart-unit">
                      {isZh
                        ? `逻辑处理器实时负载 (${perCoreCurrent.length} 核心)`
                        : `Logical Processor Utilization (${perCoreCurrent.length} cores)`}
                    </span>
                    <span className="hw-stage-chart-ceiling">100%</span>
                  </div>
                  <div className="hw-multicore-grid">
                    {perCoreCurrent.map((corePct, idx) => {
                      const coreValues = series.map((s) =>
                        idx < s.cpu_per_core_usage.length ? s.cpu_per_core_usage[idx] : corePct,
                      );
                      const coreColor =
                        corePct >= 90 ? "var(--v-red)" : corePct >= 75 ? "var(--v-amber)" : DEVICE_ACCENT.cpu;
                      return (
                        <div key={`core-${idx}`} className="hw-core-tile">
                          <div className="hw-core-tile-head">
                            <span>CPU {idx}</span>
                            <strong style={{ color: corePct >= 75 ? coreColor : "var(--v-ink)" }}>
                              {corePct.toFixed(0)}%
                            </strong>
                          </div>
                          <MiniSparkline
                            values={coreValues}
                            maxVal={100}
                            color={coreColor}
                            uid={`${uid}-core-${idx}`}
                            width={120}
                            height={44}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <SmoothRollingChart
                  uid={`${uid}-cpu-main`}
                  primaryValues={cpuSeries}
                  secondaryValues={cpuKernelSeries}
                  timestamps={timestamps}
                  maxVal={100}
                  primaryColor={DEVICE_ACCENT.cpu}
                  unitLabel={isZh ? "利用率 %" : "Utilization %"}
                  ceilingLabel="100%"
                  leftAxisLabel={leftAxisLabel}
                  rightAxisLabel={rightAxisLabel}
                  primaryLegend={isZh ? "总计" : "Total"}
                  secondaryLegend={isZh ? "内核时间" : "Kernel time"}
                  formatTooltipValue={(v) => `${v.toFixed(1)}%`}
                />
              )}

              <div className="hw-stage-footer">
                <div className="hw-big-metrics">
                  <div className="hw-big-metric">
                    <span>{isZh ? "利用率" : "Utilization"}</span>
                    <strong>
                      {hardware.cpu_usage.toFixed(0)}
                      <small>%</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "当前速度" : "Speed"}</span>
                    <strong>
                      {hardware.cpu_frequency_mhz > 0 ? (hardware.cpu_frequency_mhz / 1000).toFixed(2) : "—"}
                      {hardware.cpu_frequency_mhz > 0 ? <small>GHz</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "内核时间" : "Kernel Time"}</span>
                    <strong>
                      {(hardware.cpu_kernel_usage ?? 0).toFixed(1)}
                      <small>%</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "进程" : "Processes"}</span>
                    <strong>{hardware.process_count ? hardware.process_count.toLocaleString() : "—"}</strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "线程" : "Threads"}</span>
                    <strong>{hardware.thread_count ? hardware.thread_count.toLocaleString() : "—"}</strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{hardware.handle_count != null ? (isZh ? "句柄" : "Handles") : isZh ? "运行时间" : "Uptime"}</span>
                    <strong>
                      {hardware.handle_count != null
                        ? hardware.handle_count.toLocaleString()
                        : formatDuration(hardware.uptime_seconds, i18n.resolvedLanguage)}
                    </strong>
                  </div>
                </div>

                <dl className="hw-specs-table">
                  <div>
                    <dt>{isZh ? "基准速度" : "Base speed"}</dt>
                    <dd>{formatGhz(hardware.cpu_base_frequency_mhz)}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "物理核心" : "Physical cores"}</dt>
                    <dd>{hardware.cpu_cores_physical || "—"}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "逻辑处理器" : "Logical processors"}</dt>
                    <dd>{hardware.cpu_cores_logical || "—"}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "窗口峰值 / 均值" : "Window peak / avg"}</dt>
                    <dd>
                      {cpuPeak.toFixed(0)}% / {cpuAvg.toFixed(0)}%
                    </dd>
                  </div>
                  <div>
                    <dt>{isZh ? "正常运行时间" : "System uptime"}</dt>
                    <dd>{formatDuration(hardware.uptime_seconds, i18n.resolvedLanguage)}</dd>
                  </div>
                </dl>
              </div>
            </>
          ) : (
            <div className="hw-details-body">
              <div className="hw-detail-cards">
                <article className="hw-detail-card">
                  <span>{isZh ? "实时频率 / 基准频率" : "Current / Base Clock"}</span>
                  <strong>
                    {formatGhz(hardware.cpu_frequency_mhz)}
                    {hardware.cpu_base_frequency_mhz ? ` / ${formatGhz(hardware.cpu_base_frequency_mhz)}` : ""}
                  </strong>
                  <small>
                    {hardware.cpu_cores_physical && hardware.cpu_cores_logical
                      ? isZh
                        ? `${hardware.cpu_cores_physical} 物理核心 · ${hardware.cpu_cores_logical} 逻辑处理器`
                        : `${hardware.cpu_cores_physical} Physical · ${hardware.cpu_cores_logical} Logical`
                      : hardware.cpu_name || "—"}
                  </small>
                </article>
                <article className="hw-detail-card">
                  <span>{isZh ? "用户态 vs 内核态" : "User vs Kernel Time"}</span>
                  <strong>
                    {Math.max(0, hardware.cpu_usage - (hardware.cpu_kernel_usage ?? 0)).toFixed(1)}% /{" "}
                    {(hardware.cpu_kernel_usage ?? 0).toFixed(1)}%
                  </strong>
                  <small>{isZh ? "总计 CPU 占比拆分" : "Split of total CPU utilization"}</small>
                </article>
                <article className="hw-detail-card">
                  <span>{isZh ? "操作系统调度负载" : "OS Scheduler Load"}</span>
                  <strong>
                    {hardware.process_count ? `${hardware.process_count.toLocaleString()} ${isZh ? "进程" : "procs"}` : "—"}
                  </strong>
                  <small>
                    {[
                      hardware.thread_count ? `${hardware.thread_count.toLocaleString()} ${isZh ? "线程" : "threads"}` : "",
                      hardware.handle_count != null ? `${hardware.handle_count.toLocaleString()} ${isZh ? "句柄" : "handles"}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </small>
                </article>
              </div>

              {perCoreCurrent.length > 0 ? (
                <div className="hw-detail-section">
                  <div className="hw-detail-section-head">
                    <h3>{isZh ? "每核心实时利用率" : "Per-Core Utilization"}</h3>
                    <span>{perCoreCurrent.length} {isZh ? "个逻辑核心" : "logical cores"}</span>
                  </div>
                  <div className="hw-core-bars-grid">
                    {perCoreCurrent.map((pct, idx) => {
                      const barColor =
                        pct >= 90 ? "var(--v-red)" : pct >= 75 ? "var(--v-amber)" : DEVICE_ACCENT.cpu;
                      return (
                        <div key={`bar-${idx}`} className="hw-core-bar-row">
                          <span className="hw-core-bar-label">CPU {idx}</span>
                          <div className="hw-progress-track">
                            <div
                              className="hw-progress-fill"
                              style={{ width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: barColor }}
                            />
                          </div>
                          <strong className="hw-core-bar-val">{pct.toFixed(0)}%</strong>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          )
        ) : null}

        {/* ======================== MEMORY ======================== */}
        {activeDevice === "memory" ? (
          subTab === "overview" ? (
            <>
              <SmoothRollingChart
                uid={`${uid}-ram-main`}
                primaryValues={ramSeries}
                timestamps={timestamps}
                maxVal={100}
                primaryColor={DEVICE_ACCENT.memory}
                unitLabel={isZh ? "内存使用率 %" : "Memory Usage %"}
                ceilingLabel={`${hardware.ram_total_gb.toFixed(1)} GB (100%)`}
                leftAxisLabel={leftAxisLabel}
                rightAxisLabel={rightAxisLabel}
                primaryLegend={isZh ? "已用物理内存" : "Physical memory in use"}
                formatTooltipValue={(v) =>
                  `${v.toFixed(1)}% (${((v / 100) * hardware.ram_total_gb).toFixed(1)} GB)`
                }
              />

              {/* Argus 风格内存组成条 */}
              <div className="hw-mem-comp-block">
                <div className="hw-mem-comp-head">
                  <span>{isZh ? "内存组成" : "Memory Composition"}</span>
                  <span>
                    {hardware.ram_used_gb.toFixed(1)} / {hardware.ram_total_gb.toFixed(1)} GB
                  </span>
                </div>
                <div className="hw-mem-comp-bar" role="img" aria-label={isZh ? "内存组成条" : "Memory composition bar"}>
                  <div
                    className="hw-mem-seg is-used"
                    style={{ width: `${ramInUsePct}%` }}
                    title={`${isZh ? "使用中" : "In use"}: ${hardware.ram_used_gb.toFixed(1)} GB`}
                  />
                  {ramCachedPct > 0.4 ? (
                    <div
                      className="hw-mem-seg is-cached"
                      style={{ width: `${ramCachedPct}%` }}
                      title={`${isZh ? "缓存备用" : "Cached"}: ${ramCachedGb.toFixed(1)} GB`}
                    />
                  ) : null}
                  <div
                    className="hw-mem-seg is-free"
                    style={{ width: `${ramFreePct}%` }}
                    title={`${isZh ? "空闲" : "Free"}: ${ramFreeGb.toFixed(1)} GB`}
                  />
                </div>
                <div className="hw-mem-comp-legend">
                  <span>
                    <i className="hw-dot is-used" />
                    {isZh ? "使用中" : "In use"} <strong>{hardware.ram_used_gb.toFixed(1)} GB</strong>
                  </span>
                  {hardware.ram_cached_gb != null ? (
                    <span>
                      <i className="hw-dot is-cached" />
                      {isZh ? "缓存备用" : "Cached"} <strong>{ramCachedGb.toFixed(1)} GB</strong>
                    </span>
                  ) : null}
                  <span>
                    <i className="hw-dot is-free" />
                    {isZh ? "空闲可用" : "Free"} <strong>{ramFreeGb.toFixed(1)} GB</strong>
                  </span>
                </div>
              </div>

              <div className="hw-stage-footer">
                <div className="hw-big-metrics">
                  <div className="hw-big-metric">
                    <span>{isZh ? "使用中" : "In Use"}</span>
                    <strong>
                      {hardware.ram_used_gb.toFixed(1)}
                      <small>GB</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "可用内存" : "Available"}</span>
                    <strong>
                      {ramAvailableGb.toFixed(1)}
                      <small>GB</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "占用率" : "Usage"}</span>
                    <strong>
                      {ramPct.toFixed(1)}
                      <small>%</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "已提交" : "Committed"}</span>
                    <strong>
                      {hardware.ram_committed_gb != null ? hardware.ram_committed_gb.toFixed(1) : "—"}
                      {hardware.ram_committed_gb != null ? <small>GB</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "已缓存" : "Cached"}</span>
                    <strong>
                      {hardware.ram_cached_gb != null ? ramCachedGb.toFixed(1) : "—"}
                      {hardware.ram_cached_gb != null ? <small>GB</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "完全空闲" : "Free"}</span>
                    <strong>
                      {ramFreeGb.toFixed(1)}
                      <small>GB</small>
                    </strong>
                  </div>
                </div>

                <dl className="hw-specs-table">
                  <div>
                    <dt>{isZh ? "总物理内存" : "Total physical"}</dt>
                    <dd>{hardware.ram_total_gb.toFixed(1)} GB</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "提交上限" : "Commit limit"}</dt>
                    <dd>
                      {hardware.ram_commit_limit_gb != null
                        ? `${hardware.ram_commit_limit_gb.toFixed(1)} GB`
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>{isZh ? "窗口峰值 / 均值" : "Window peak / avg"}</dt>
                    <dd>
                      {ramPeak.toFixed(1)}% / {ramAvg.toFixed(1)}%
                    </dd>
                  </div>
                  <div>
                    <dt>{isZh ? "进程总数" : "Total processes"}</dt>
                    <dd>{hardware.process_count ? hardware.process_count.toLocaleString() : "—"}</dd>
                  </div>
                </dl>
              </div>
            </>
          ) : (
            <div className="hw-details-body">
              <div className="hw-detail-cards">
                <article className="hw-detail-card">
                  <span>{isZh ? "物理内存已用" : "Physical Used"}</span>
                  <strong>
                    {hardware.ram_used_gb.toFixed(2)} / {hardware.ram_total_gb.toFixed(1)} GB
                  </strong>
                  <div className="hw-progress-track">
                    <div
                      className="hw-progress-fill"
                      style={{
                        width: `${ramPct}%`,
                        backgroundColor:
                          ramPct >= 92 ? "var(--v-red)" : ramPct >= 80 ? "var(--v-amber)" : DEVICE_ACCENT.memory,
                      }}
                    />
                  </div>
                  <small>{ramPct.toFixed(1)}% {isZh ? "已分配工作集" : "allocated working set"}</small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "可用与系统缓存" : "Available & System Cache"}</span>
                  <strong>{ramAvailableGb.toFixed(2)} GB</strong>
                  <small>
                    {hardware.ram_cached_gb != null
                      ? isZh
                        ? `含文件缓存 / 备用页 ${ramCachedGb.toFixed(2)} GB · 纯空闲 ${ramFreeGb.toFixed(2)} GB`
                        : `Includes ${ramCachedGb.toFixed(2)} GB cache · ${ramFreeGb.toFixed(2)} GB free`
                      : isZh
                        ? "可立即供新进程或大模型加载使用"
                        : "Immediately available for processes or LLM loading"}
                  </small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "虚拟提交内存 (Commit Charge)" : "Virtual Commit Charge"}</span>
                  <strong>
                    {hardware.ram_committed_gb != null && hardware.ram_commit_limit_gb != null
                      ? `${hardware.ram_committed_gb.toFixed(1)} / ${hardware.ram_commit_limit_gb.toFixed(1)} GB`
                      : "—"}
                  </strong>
                  {hardware.ram_committed_gb != null && hardware.ram_commit_limit_gb ? (
                    <div className="hw-progress-track">
                      <div
                        className="hw-progress-fill"
                        style={{
                          width: `${formatPercent(hardware.ram_committed_gb, hardware.ram_commit_limit_gb)}%`,
                          backgroundColor: DEVICE_ACCENT.memory,
                        }}
                      />
                    </div>
                  ) : null}
                  <small>
                    {isZh
                      ? "物理内存 + 页面文件 / Swap 承诺总量，接近上限时易触发 OOM"
                      : "Physical RAM + Pagefile/Swap commit limit"}
                  </small>
                </article>
              </div>
            </div>
          )
        ) : null}

        {/* ======================== DISK ======================== */}
        {activeDevice === "disk" ? (
          subTab === "overview" ? (
            <>
              <SmoothRollingChart
                uid={`${uid}-disk-main`}
                primaryValues={diskReadSeries}
                secondaryValues={diskWriteSeries}
                timestamps={timestamps}
                maxVal={diskCeiling}
                primaryColor={DEVICE_ACCENT.disk}
                secondaryColor="var(--v-cyan)"
                unitLabel={isZh ? "读写吞吐 MB/s" : "Disk Throughput MB/s"}
                ceilingLabel={`${diskCeiling} MB/s`}
                leftAxisLabel={leftAxisLabel}
                rightAxisLabel={rightAxisLabel}
                primaryLegend={isZh ? "读取速度" : "Read speed"}
                secondaryLegend={isZh ? "写入速度" : "Write speed"}
                formatTooltipValue={(v) => formatByteRateMb(v)}
              />

              <div className="hw-stage-footer">
                <div className="hw-big-metrics">
                  <div className="hw-big-metric">
                    <span>{isZh ? "读取速度" : "Read Speed"}</span>
                    <strong>
                      {diskReadSplit.num}
                      <small>{diskReadSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "写入速度" : "Write Speed"}</span>
                    <strong>
                      {diskWriteSplit.num}
                      <small>{diskWriteSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "合计吞吐" : "Total I/O"}</span>
                    <strong>
                      {diskTotalSplit.num}
                      <small>{diskTotalSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "窗口峰值读" : "Peak Read"}</span>
                    <strong>
                      {diskPeakRSplit.num}
                      <small>{diskPeakRSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "窗口峰值写" : "Peak Write"}</span>
                    <strong>
                      {diskPeakWSplit.num}
                      <small>{diskPeakWSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "挂载卷" : "Volumes"}</span>
                    <strong>{volumes.length || "—"}</strong>
                  </div>
                </div>

                <dl className="hw-specs-table">
                  {volumes.length > 0 ? (
                    volumes.slice(0, 5).map((vol) => (
                      <div key={vol.mount}>
                        <dt title={vol.device}>
                          {vol.mount} {vol.fstype ? `(${vol.fstype})` : ""}
                        </dt>
                        <dd>
                          {vol.used_gb.toFixed(0)} / {vol.total_gb.toFixed(0)} GB ({vol.percent.toFixed(0)}%)
                        </dd>
                      </div>
                    ))
                  ) : (
                    <div>
                      <dt>{isZh ? "吞吐说明" : "Throughput"}</dt>
                      <dd>{isZh ? "实时跟踪全盘读写速率" : "Live aggregate read/write rate"}</dd>
                    </div>
                  )}
                </dl>
              </div>
            </>
          ) : (
            <div className="hw-details-body">
              <div className="hw-detail-section">
                <div className="hw-detail-section-head">
                  <h3>{isZh ? "已挂载存储卷容量" : "Mounted Storage Volumes"}</h3>
                  <span>
                    {isZh
                      ? "加载 16G~26G 本地大模型权重时，可对比观察读取速率与目标卷剩余空间"
                      : "Compare free capacity and read speed during local LLM weight loading"}
                  </span>
                </div>
                {volumes.length > 0 ? (
                  <div className="hw-volumes-grid">
                    {volumes.map((vol) => {
                      const freeGb = Math.max(0, vol.total_gb - vol.used_gb);
                      const barColor =
                        vol.percent >= 92
                          ? "var(--v-red)"
                          : vol.percent >= 80
                            ? "var(--v-amber)"
                            : DEVICE_ACCENT.disk;
                      return (
                        <article key={vol.mount} className="hw-detail-card">
                          <div className="hw-vol-head">
                            <strong>{vol.mount}</strong>
                            <span className="hw-meta-pill">{vol.fstype || "DISK"}</span>
                          </div>
                          <div className="hw-vol-nums">
                            <span>
                              {vol.used_gb.toFixed(1)} / {vol.total_gb.toFixed(1)} GB
                            </span>
                            <strong>{vol.percent.toFixed(1)}%</strong>
                          </div>
                          <div className="hw-progress-track">
                            <div
                              className="hw-progress-fill"
                              style={{ width: `${Math.min(100, vol.percent)}%`, backgroundColor: barColor }}
                            />
                          </div>
                          <small title={vol.device}>
                            {isZh ? `可用 ${freeGb.toFixed(1)} GB` : `${freeGb.toFixed(1)} GB free`}
                            {vol.device && vol.device !== vol.mount ? ` · ${vol.device}` : ""}
                          </small>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <div className="history-events-empty">
                    {isZh ? "暂未采集到挂载卷容量明细" : "No mounted volume details collected"}
                  </div>
                )}
              </div>
            </div>
          )
        ) : null}

        {/* ======================== NETWORK ======================== */}
        {activeDevice === "network" ? (
          subTab === "overview" ? (
            <>
              <SmoothRollingChart
                uid={`${uid}-net-main`}
                primaryValues={netRecvSeries}
                secondaryValues={netSendSeries}
                timestamps={timestamps}
                maxVal={netCeiling}
                primaryColor={DEVICE_ACCENT.network}
                secondaryColor="var(--v-cyan)"
                unitLabel={isZh ? "网络吞吐 MB/s" : "Network Throughput MB/s"}
                ceilingLabel={`${netCeiling} MB/s`}
                leftAxisLabel={leftAxisLabel}
                rightAxisLabel={rightAxisLabel}
                primaryLegend={isZh ? "接收 (下行)" : "Receive (Download)"}
                secondaryLegend={isZh ? "发送 (上行)" : "Send (Upload)"}
                formatTooltipValue={(v) => `${formatByteRateMb(v)} (${formatBitRateFromMb(v)})`}
              />

              <div className="hw-stage-footer">
                <div className="hw-big-metrics">
                  <div className="hw-big-metric">
                    <span>{isZh ? "接收速率" : "Receive"}</span>
                    <strong>
                      {netRecvSplit.num}
                      <small>{netRecvSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "发送速率" : "Send"}</span>
                    <strong>
                      {netSendSplit.num}
                      <small>{netSendSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "下行带宽" : "Downlink"}</span>
                    <strong>
                      {netRecvBitSplit.num}
                      <small>{netRecvBitSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "上行带宽" : "Uplink"}</span>
                    <strong>
                      {netSendBitSplit.num}
                      <small>{netSendBitSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "峰值接收" : "Peak Recv"}</span>
                    <strong>
                      {netPeakRSplit.num}
                      <small>{netPeakRSplit.unit}</small>
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "峰值发送" : "Peak Send"}</span>
                    <strong>
                      {netPeakSSplit.num}
                      <small>{netPeakSSplit.unit}</small>
                    </strong>
                  </div>
                </div>

                <dl className="hw-specs-table">
                  <div>
                    <dt>{isZh ? "活跃网卡" : "Active interface"}</dt>
                    <dd>{hardware.net_interface_name || (isZh ? "自动检测" : "Auto")}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "当前总吞吐" : "Combined byte rate"}</dt>
                    <dd>{formatByteRateMb(netRecv + netSend)}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "等效总带宽" : "Combined bit rate"}</dt>
                    <dd>{formatBitRateFromMb(netRecv + netSend)}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "量程天花板" : "Chart ceiling"}</dt>
                    <dd>
                      {netCeiling} MB/s ({formatBitRateFromMb(netCeiling)})
                    </dd>
                  </div>
                </dl>
              </div>
            </>
          ) : (
            <div className="hw-details-body">
              <div className="hw-detail-cards">
                <article className="hw-detail-card">
                  <span>{isZh ? "下行接收 · Receive" : "Downlink · Receive"}</span>
                  <strong>{formatByteRateMb(netRecv)}</strong>
                  <small>
                    {formatBitRateFromMb(netRecv)} · {isZh ? "窗口峰值" : "Peak"} {formatByteRateMb(netPeakRecv)}
                  </small>
                </article>
                <article className="hw-detail-card">
                  <span>{isZh ? "上行发送 · Send" : "Uplink · Send"}</span>
                  <strong>{formatByteRateMb(netSend)}</strong>
                  <small>
                    {formatBitRateFromMb(netSend)} · {isZh ? "窗口峰值" : "Peak"} {formatByteRateMb(netPeakSend)}
                  </small>
                </article>
                <article className="hw-detail-card">
                  <span>{isZh ? "网络接口" : "Network Adapter"}</span>
                  <strong>{hardware.net_interface_name || (isZh ? "默认活动网卡" : "Default Adapter")}</strong>
                  <small>
                    {isZh
                      ? "按全机非回环流量 delta 实时统计，可前往「进程检查」查看单进程 TCP/UDP 连接"
                      : "Live non-loopback throughput delta; inspect per-process TCP/UDP sockets in Processes"}
                  </small>
                </article>
              </div>
            </div>
          )
        ) : null}

        {/* ======================== GPU ======================== */}
        {activeDevice === "gpu" ? (
          subTab === "overview" ? (
            <>
              {showThrottleStrip ? (
                <div
                  className={`hw-throttle-strip ${activeThrottles.length > 0 ? "is-active" : ""}`}
                  role="status"
                >
                  <div className="hw-throttle-left">
                    {activeThrottles.length > 0 ? (
                      <>
                        <span className="hw-throttle-title">
                          {isZh ? "GPU 正在降频：" : "GPU Throttling:"}
                        </span>
                        {activeThrottles.map((reason) => (
                          <span key={reason} className="hw-throttle-chip is-warn">
                            {labelThrottleReason(reason, isZh)}
                          </span>
                        ))}
                      </>
                    ) : hardware.gpu_low_power ? (
                      <span className="hw-throttle-chip is-muted">
                        {isZh
                          ? "GPU 处于低功耗退避状态（空闲降频轮询，避免唤醒闲置显卡）"
                          : "GPU in low-power backoff (idle polling cached to avoid waking dGPU)"}
                      </span>
                    ) : (
                      <span className="hw-throttle-title is-ok">
                        {isZh ? "当前无降频" : "No active throttling"}
                      </span>
                    )}
                  </div>
                  {cumulativeThrottles.length > 0 ? (
                    <div className="hw-throttle-totals">
                      <span>{isZh ? "本次运行累计：" : "Cumulative:"}</span>
                      {cumulativeThrottles.map(([reason, sec]) => (
                        <span key={reason} className="hw-throttle-total-item">
                          {labelThrottleReason(reason, isZh)} <strong>{sec.toFixed(1)}s</strong>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="hw-gpu-dual-charts">
                <SmoothRollingChart
                  uid={`${uid}-gpu-compute`}
                  primaryValues={gpuSeries}
                  timestamps={timestamps}
                  maxVal={100}
                  primaryColor={DEVICE_ACCENT.gpu}
                  unitLabel={isZh ? "GPU 算力利用率 %" : "GPU Compute %"}
                  ceilingLabel="100%"
                  leftAxisLabel={leftAxisLabel}
                  rightAxisLabel={rightAxisLabel}
                  primaryLegend={isZh ? "3D / 推理算力" : "Compute / 3D Engine"}
                  formatTooltipValue={(v) => `${v.toFixed(1)}%`}
                  compact
                />
                <SmoothRollingChart
                  uid={`${uid}-gpu-vram`}
                  primaryValues={vramSeries}
                  timestamps={timestamps}
                  maxVal={100}
                  primaryColor="var(--v-blue)"
                  unitLabel={isZh ? "专用显存 VRAM %" : "Dedicated VRAM %"}
                  ceilingLabel={
                    hardware.gpu_available
                      ? `${hardware.vram_used_gb.toFixed(1)} / ${hardware.vram_total_gb.toFixed(1)} GB`
                      : "—"
                  }
                  leftAxisLabel={leftAxisLabel}
                  rightAxisLabel={rightAxisLabel}
                  primaryLegend={
                    hardware.gpu_available
                      ? `${isZh ? "专用显存占用" : "Dedicated VRAM"} (${vramPct.toFixed(0)}%)`
                      : isZh
                        ? "专用显存"
                        : "Dedicated VRAM"
                  }
                  formatTooltipValue={(v) =>
                    `${v.toFixed(1)}% (${((v / 100) * hardware.vram_total_gb).toFixed(1)} GB)`
                  }
                  compact
                />
              </div>

              <div className="hw-stage-footer">
                <div className="hw-big-metrics">
                  <div className="hw-big-metric">
                    <span>{isZh ? "GPU 利用率" : "GPU Usage"}</span>
                    <strong>
                      {hardware.gpu_available ? hardware.gpu_usage.toFixed(0) : "—"}
                      {hardware.gpu_available ? <small>%</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "专用显存" : "Dedicated VRAM"}</span>
                    <strong>
                      {hardware.gpu_available ? hardware.vram_used_gb.toFixed(1) : "—"}
                      {hardware.gpu_available ? (
                        <small>/ {hardware.vram_total_gb.toFixed(1)} GB</small>
                      ) : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "GPU 温度" : "Temperature"}</span>
                    <strong
                      className={
                        hardware.gpu_temperature_c !== null
                          ? hardware.gpu_temperature_c >= 85
                            ? "is-danger"
                            : hardware.gpu_temperature_c >= 75
                              ? "is-warn"
                              : ""
                          : ""
                      }
                    >
                      {hardware.gpu_temperature_c !== null ? hardware.gpu_temperature_c.toFixed(0) : "—"}
                      {hardware.gpu_temperature_c !== null ? <small>°C</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "实时功耗" : "Board Power"}</span>
                    <strong>
                      {hardware.gpu_power_w !== null ? hardware.gpu_power_w.toFixed(0) : "—"}
                      {hardware.gpu_power_w !== null ? <small>W</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "核心频率" : "Core Clock"}</span>
                    <strong>
                      {hardware.gpu_clock_mhz ? hardware.gpu_clock_mhz.toFixed(0) : "—"}
                      {hardware.gpu_clock_mhz ? <small>MHz</small> : null}
                    </strong>
                  </div>
                  <div className="hw-big-metric">
                    <span>{isZh ? "风扇状态" : "Fan"}</span>
                    <strong>{formatFanReadout(hardware, isZh)}</strong>
                  </div>
                </div>

                <dl className="hw-specs-table">
                  <div>
                    <dt>{isZh ? "遥测接口" : "Telemetry source"}</dt>
                    <dd>{gpuSourceLabel || "—"}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "热点温度" : "Hotspot temp"}</dt>
                    <dd>{hardware.gpu_hotspot_c != null ? `${hardware.gpu_hotspot_c.toFixed(0)}°C` : "—"}</dd>
                  </div>
                  <div>
                    <dt>{isZh ? "功耗上限" : "Power limit"}</dt>
                    <dd>{hardware.gpu_power_limit_w != null ? `${hardware.gpu_power_limit_w.toFixed(0)} W` : "—"}</dd>
                  </div>
                  <div>
                    <dt>P-State / PCIe</dt>
                    <dd>
                      {[
                        hardware.gpu_pstate || "",
                        hardware.gpu_pcie_gen && hardware.gpu_pcie_width
                          ? `Gen${hardware.gpu_pcie_gen} ×${hardware.gpu_pcie_width}`
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>{isZh ? "剩余可用显存" : "Free VRAM"}</dt>
                    <dd>
                      {hardware.gpu_available
                        ? `${Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb).toFixed(1)} GB`
                        : "—"}
                    </dd>
                  </div>
                </dl>
              </div>
            </>
          ) : (
            <div className="hw-details-body">
              <div className="hw-detail-cards">
                <article className="hw-detail-card">
                  <span>{isZh ? "温度与热点 · Thermal" : "Core & Hotspot Thermal"}</span>
                  <strong>
                    {hardware.gpu_temperature_c !== null ? `${hardware.gpu_temperature_c.toFixed(0)}°C` : "—"}
                    {hardware.gpu_hotspot_c != null ? ` / ${hardware.gpu_hotspot_c.toFixed(0)}°C` : ""}
                  </strong>
                  <small>
                    {hardware.gpu_hotspot_c != null
                      ? isZh
                        ? "核心温度 / 热点温度 (Hotspot)"
                        : "Core temperature / Hotspot"
                      : isZh
                        ? "核心传感器实时温度"
                        : "Core thermal sensor"}
                  </small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "功耗与功耗墙 · Power" : "Power Draw & Limit"}</span>
                  <strong>
                    {hardware.gpu_power_w !== null ? `${hardware.gpu_power_w.toFixed(1)} W` : "—"}
                    {hardware.gpu_power_limit_w ? ` / ${hardware.gpu_power_limit_w.toFixed(0)} W` : ""}
                  </strong>
                  {hardware.gpu_power_w !== null && hardware.gpu_power_limit_w ? (
                    <div className="hw-progress-track">
                      <div
                        className="hw-progress-fill"
                        style={{
                          width: `${formatPercent(hardware.gpu_power_w, hardware.gpu_power_limit_w)}%`,
                          backgroundColor:
                            hardware.gpu_power_w >= hardware.gpu_power_limit_w * 0.96
                              ? "var(--v-amber)"
                              : DEVICE_ACCENT.gpu,
                        }}
                      />
                    </div>
                  ) : null}
                  <small>{isZh ? "实时板卡功耗与 TDP 上限" : "Board power draw vs TDP cap"}</small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "频率、P-State 与 PCIe" : "Clock, P-State & PCIe"}</span>
                  <strong>
                    {hardware.gpu_clock_mhz ? `${hardware.gpu_clock_mhz.toFixed(0)} MHz` : "—"}
                    {hardware.gpu_pstate ? ` · ${hardware.gpu_pstate}` : ""}
                  </strong>
                  <small>
                    {hardware.gpu_pcie_gen && hardware.gpu_pcie_width
                      ? `PCIe Gen${hardware.gpu_pcie_gen} ×${hardware.gpu_pcie_width}`
                      : isZh
                        ? "实时图形核心频率与链路状态"
                        : "Core clock and bus state"}
                  </small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "散热与风扇 · Cooling" : "Cooling & Fan State"}</span>
                  <strong>{formatFanReadout(hardware, isZh)}</strong>
                  <small>
                    {hardware.gpu_fan_state === "stopped"
                      ? isZh
                        ? "零转速静音停转策略生效中"
                        : "Zero-RPM fan stop active"
                      : hardware.gpu_fan_state === "no_fan"
                        ? isZh
                          ? "无独立风扇（被动散热或核显）"
                          : "Passive cooling or integrated GPU"
                        : isZh
                          ? "风扇实时转速占空比"
                          : "Live fan duty cycle"}
                  </small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "专用显存分配 · VRAM" : "Dedicated VRAM Allocation"}</span>
                  <strong>
                    {hardware.gpu_available
                      ? `${hardware.vram_used_gb.toFixed(2)} / ${hardware.vram_total_gb.toFixed(1)} GB`
                      : "—"}
                  </strong>
                  {hardware.gpu_available ? (
                    <div className="hw-progress-track">
                      <div
                        className="hw-progress-fill"
                        style={{
                          width: `${vramPct}%`,
                          backgroundColor:
                            vramPct >= 92 ? "var(--v-red)" : vramPct >= 80 ? "var(--v-amber)" : "var(--v-blue)",
                        }}
                      />
                    </div>
                  ) : null}
                  <small>
                    {hardware.gpu_available
                      ? isZh
                        ? `可用 ${Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb).toFixed(2)} GB`
                        : `${Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb).toFixed(2)} GB free`
                      : "—"}
                  </small>
                </article>

                <article className="hw-detail-card">
                  <span>{isZh ? "降频与退避状态" : "Throttling & Backoff"}</span>
                  <strong>
                    {activeThrottles.length > 0
                      ? activeThrottles.map((r) => labelThrottleReason(r, isZh)).join(" · ")
                      : isZh
                        ? "正常运行"
                        : "Healthy"}
                  </strong>
                  <small>
                    {cumulativeThrottles.length > 0
                      ? cumulativeThrottles
                          .map(([r, sec]) => `${labelThrottleReason(r, isZh)} ${sec.toFixed(1)}s`)
                          .join(" · ")
                      : isZh
                        ? `遥测源 ${gpuSourceLabel || "自动"} · 无累计降频`
                        : `Source ${gpuSourceLabel || "auto"} · No throttle recorded`}
                  </small>
                </article>
              </div>
            </div>
          )
        ) : null}
      </div>
    </section>
  );
}
