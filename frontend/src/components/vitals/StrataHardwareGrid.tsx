import { useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type {
  HardwareLiveSample,
  HardwareSnapshot,
  TrendPoint,
} from "../../types/dashboard";
import { formatPercent } from "../../utils/format";
import {
  buildMonotoneAreaPath,
  buildMonotoneSmoothPath,
  niceRateCeilingMb,
  type ChartXY,
} from "../../utils/smoothChart";

interface StrataHardwareGridProps {
  hardware: HardwareSnapshot;
  hardwareLive: HardwareLiveSample[];
  history: TrendPoint[];
  activeLocalModel?: string | null;
  selectedCard: string;
  onSelectCard: (cardKey: "gpu" | "host") => void;
  onOpenHardware: () => void;
  className?: string;
}

type TileTone = "emerald" | "amber" | "blue" | "neutral";

interface StrataTileSpec {
  id: string;
  group: "gpu" | "host";
  label: string;
  icon: React.ReactNode;
  value: string;
  unit?: string;
  subtitle: string;
  tone: TileTone;
  sparkValues?: number[];
  sparkMin?: number;
  sparkMax?: number;
}

const TONE_COLOR: Record<TileTone, string> = {
  emerald: "var(--strata-emerald)",
  amber: "var(--strata-amber)",
  blue: "var(--strata-blue)",
  neutral: "var(--v-ink-3)",
};

function toSparkPoints(
  values: number[],
  width: number,
  height: number,
  minVal: number,
  maxVal: number,
): ChartXY[] {
  const span = Math.max(1e-4, maxVal - minVal);
  const padY = 3;
  const plotH = Math.max(1, height - padY * 2);
  if (values.length === 0) return [];
  if (values.length === 1) {
    const ratio = Math.min(1, Math.max(0, (values[0] - minVal) / span));
    const y = padY + plotH * (1 - ratio);
    return [
      { x: 0, y },
      { x: width, y },
    ];
  }
  const denom = values.length - 1;
  return values.map((val, idx) => {
    const safe = Number.isFinite(val) ? val : minVal;
    const ratio = Math.min(1, Math.max(0, (safe - minVal) / span));
    return {
      x: (idx / denom) * width,
      y: padY + plotH * (1 - ratio),
    };
  });
}

function StrataSparkline({
  values,
  minVal = 0,
  maxVal = 100,
  color,
  uid,
}: {
  values: number[];
  minVal?: number;
  maxVal?: number;
  color: string;
  uid: string;
}) {
  const width = 180;
  const height = 26;
  const pts = useMemo(
    () => toSparkPoints(values, width, height, minVal, maxVal),
    [values, minVal, maxVal],
  );
  const lineD = useMemo(() => buildMonotoneSmoothPath(pts), [pts]);
  const areaD = useMemo(() => buildMonotoneAreaPath(pts, height), [pts]);

  return (
    <div className="strata-tile-spark">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="strata-tile-svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`strata-g-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.18" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <line
          x1={0}
          y1={height - 1}
          x2={width}
          y2={height - 1}
          stroke="var(--v-svg-grid)"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {areaD ? <path d={areaD} fill={`url(#strata-g-${uid})`} /> : null}
        {lineD ? (
          <path
            d={lineD}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
    </div>
  );
}

function formatSourceTag(source?: string | null): string {
  if (!source) return "";
  if (source === "nvml") return "NVML";
  if (source === "adl") return "AMD ADL2";
  if (source === "nvidia-smi") return "nvidia-smi";
  if (source === "windows") return "Win Perf";
  return source;
}

function formatDiskMb(mb: number): { num: string; unit: string } {
  if (!Number.isFinite(mb) || mb < 0.05) return { num: "0.0", unit: "MB/s" };
  if (mb >= 100) return { num: mb.toFixed(0), unit: "MB/s" };
  return { num: mb.toFixed(1), unit: "MB/s" };
}

/* 8 个极简 13px 线性图标，保持 Strata 统一视觉重量 */
const IconGpu = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <rect x="2" y="4" width="12" height="8" rx="1.5" />
    <circle cx="6" cy="8" r="1.6" />
    <circle cx="10.6" cy="8" r="1.6" />
    <path d="M4.5 12v1.6M11.5 12v1.6" strokeLinecap="round" />
  </svg>
);

const IconVram = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
    <path d="M5 6.5h6M5 9.5h4" strokeLinecap="round" />
  </svg>
);

const IconTemp = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <path d="M9.5 9.2V3.5a1.5 1.5 0 0 0-3 0v5.7a2.8 2.8 0 1 0 3 0Z" />
    <circle cx="8" cy="11.4" r="1" fill="currentColor" stroke="none" />
  </svg>
);

const IconPower = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 1.8 3.8 9h4l-.8 5.2L12.2 7h-4L9 1.8Z" />
  </svg>
);

const IconPcie = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
    <path d="M6.4 9.6 9.6 6.4" />
    <path d="M7.5 4.8 9.2 3.1a2.2 2.2 0 0 1 3.1 3.1l-1.7 1.7" />
    <path d="M8.5 11.2 6.8 12.9a2.2 2.2 0 0 1-3.1-3.1l1.7-1.7" />
  </svg>
);

const IconCpu = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <rect x="4" y="4" width="8" height="8" rx="1.2" />
    <path d="M6.5 1.8V4M9.5 1.8V4M6.5 12v2.2M9.5 12v2.2M1.8 6.5H4M1.8 9.5H4M12 6.5h2.2M12 9.5h2.2" strokeLinecap="round" />
  </svg>
);

const IconDisk = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <rect x="2.2" y="3" width="11.6" height="10" rx="1.8" />
    <path d="M2.2 9.8h11.6" />
    <circle cx="11.2" cy="11.4" r="0.7" fill="currentColor" stroke="none" />
  </svg>
);

const IconRam = (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <rect x="2" y="4.5" width="12" height="6.5" rx="1.3" />
    <path d="M5 7.75h1.5M9.5 7.75H11M4.5 11v1.8M8 11v1.8M11.5 11v1.8" strokeLinecap="round" />
  </svg>
);

/**
 * 功能：参考 Strata Monitor 极简硬件卡片语言打造的 2×4 八卡实时遥测矩阵，
 * 用于总览页替代旧的显存大卡与半圆三联表盘，点击联动右侧检视器，双击/点按钮进入完整硬件工作台。
 */
export function StrataHardwareGrid({
  hardware,
  hardwareLive,
  history,
  activeLocalModel,
  selectedCard,
  onSelectCard,
  onOpenHardware,
  className,
}: StrataHardwareGridProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  const useLive = hardwareLive.length >= 2;
  const histTail = useMemo(() => history.slice(-40), [history]);

  const gpuLoadSeries = useMemo(
    () =>
      useLive
        ? hardwareLive.map((s) => s.gpu_usage)
        : histTail.length > 0
          ? histTail.map((p) => p.gpu_usage ?? 0)
          : [hardware.gpu_available ? hardware.gpu_usage : 0],
    [useLive, hardwareLive, histTail, hardware.gpu_available, hardware.gpu_usage],
  );

  const vramSeries = useMemo(() => {
    const fallbackPct = formatPercent(hardware.vram_used_gb, hardware.vram_total_gb);
    if (useLive) return hardwareLive.map((s) => s.vram_percent);
    if (histTail.length > 0) return histTail.map((p) => p.vram_usage ?? 0);
    return [hardware.gpu_available ? fallbackPct : 0];
  }, [useLive, hardwareLive, histTail, hardware.gpu_available, hardware.vram_used_gb, hardware.vram_total_gb]);

  const tempSeries = useMemo(() => {
    if (useLive) {
      const vals = hardwareLive
        .map((s) => s.gpu_temperature_c)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (vals.length > 0) return vals;
    }
    const histVals = histTail
      .map((p) => p.gpu_temperature_c)
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
    if (histVals.length > 0) return histVals;
    return hardware.gpu_temperature_c !== null ? [hardware.gpu_temperature_c] : [];
  }, [useLive, hardwareLive, histTail, hardware.gpu_temperature_c]);

  const powerSeries = useMemo(() => {
    if (useLive) {
      const vals = hardwareLive
        .map((s) => s.gpu_power_w)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (vals.length > 0) return vals;
    }
    return hardware.gpu_power_w !== null ? [hardware.gpu_power_w] : [];
  }, [useLive, hardwareLive, hardware.gpu_power_w]);

  const cpuSeries = useMemo(
    () =>
      useLive
        ? hardwareLive.map((s) => s.cpu_usage)
        : histTail.length > 0
          ? histTail.map((p) => p.cpu_usage ?? 0)
          : [hardware.cpu_usage],
    [useLive, hardwareLive, histTail, hardware.cpu_usage],
  );

  const diskReadSeries = useMemo(
    () =>
      useLive
        ? hardwareLive.map((s) => s.disk_read_mb_s)
        : histTail.length > 0
          ? histTail.map((p) => p.disk_read_mb_s ?? 0)
          : [hardware.disk_read_mb_s ?? 0],
    [useLive, hardwareLive, histTail, hardware.disk_read_mb_s],
  );

  const ramSeries = useMemo(() => {
    const fallbackPct = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
    if (useLive) return hardwareLive.map((s) => s.ram_percent);
    if (histTail.length > 0) return histTail.map((p) => p.ram_usage ?? 0);
    return [fallbackPct];
  }, [useLive, hardwareLive, histTail, hardware.ram_used_gb, hardware.ram_total_gb]);

  const ramPct = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
  const vramPct = formatPercent(hardware.vram_used_gb, hardware.vram_total_gb);
  const freeVramGb = Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb);
  const diskRead = hardware.disk_read_mb_s ?? 0;
  const diskWrite = hardware.disk_write_mb_s ?? 0;
  const diskReadFmt = formatDiskMb(diskRead);
  const diskWriteFmt = formatDiskMb(diskWrite);

  const powerPeak = Math.max(hardware.gpu_power_w ?? 0, ...powerSeries, 10);
  const powerMax = Math.max(
    hardware.gpu_power_limit_w && hardware.gpu_power_limit_w > 0
      ? Math.min(hardware.gpu_power_limit_w, Math.max(powerPeak * 2.2, 40))
      : Math.max(powerPeak * 1.6, 30),
    20,
  );
  const diskCeiling = niceRateCeilingMb(Math.max(diskRead, ...diskReadSeries), 5);

  const fanBrief =
    hardware.gpu_fan_state === "no_fan"
      ? isZh
        ? "无风扇"
        : "No fan"
      : hardware.gpu_fan_state === "stopped" || hardware.gpu_fan_percent === 0
        ? isZh
          ? "风扇停转"
          : "Fan stopped"
        : hardware.gpu_fan_percent !== null
          ? `${isZh ? "风扇" : "Fan"} ${hardware.gpu_fan_percent.toFixed(0)}%`
          : "";

  const sourceTag = formatSourceTag(hardware.gpu_telemetry_source);
  const hasPcie = Boolean(hardware.gpu_pcie_gen && hardware.gpu_pcie_width);

  const cleanLocalModel =
    activeLocalModel &&
    activeLocalModel !== "No model loaded" &&
    activeLocalModel !== "Unavailable" &&
    !activeLocalModel.startsWith("Router ready")
      ? activeLocalModel
      : null;

  const cpuCoresSub =
    hardware.cpu_cores_physical && hardware.cpu_cores_logical
      ? isZh
        ? `${hardware.cpu_cores_physical} 核 · ${hardware.cpu_cores_logical} 线程`
        : `${hardware.cpu_cores_physical} cores · ${hardware.cpu_cores_logical} threads`
      : hardware.cpu_cores_logical
        ? isZh
          ? `${hardware.cpu_cores_logical} 逻辑核心`
          : `${hardware.cpu_cores_logical} threads`
        : hardware.cpu_name || "—";

  const tiles: StrataTileSpec[] = [
    {
      id: "gpu_load",
      group: "gpu",
      label: isZh ? "GPU 负载" : "GPU load",
      icon: IconGpu,
      value: hardware.gpu_available ? hardware.gpu_usage.toFixed(0) : "—",
      unit: hardware.gpu_available ? "%" : undefined,
      subtitle: hardware.gpu_available
        ? hardware.gpu_name
        : isZh
          ? "未检测到独立显卡"
          : "No dedicated GPU",
      tone: "emerald",
      sparkValues: gpuLoadSeries,
      sparkMin: 0,
      sparkMax: 100,
    },
    {
      id: "vram",
      group: "gpu",
      label: "VRAM",
      icon: IconVram,
      value: hardware.gpu_available ? hardware.vram_used_gb.toFixed(1) : "—",
      unit: hardware.gpu_available ? `/ ${hardware.vram_total_gb.toFixed(0)} GB` : undefined,
      subtitle: hardware.gpu_available
        ? cleanLocalModel
          ? cleanLocalModel
          : isZh
            ? `${vramPct.toFixed(0)}% 已用 · 空闲 ${freeVramGb.toFixed(1)} GB`
            : `${vramPct.toFixed(0)}% used · ${freeVramGb.toFixed(1)} GB free`
        : "—",
      tone: "emerald",
      sparkValues: vramSeries,
      sparkMin: 0,
      sparkMax: 100,
    },
    {
      id: "gpu_temp",
      group: "gpu",
      label: isZh ? "GPU 温度" : "GPU temp",
      icon: IconTemp,
      value: hardware.gpu_temperature_c !== null ? hardware.gpu_temperature_c.toFixed(0) : "—",
      unit: hardware.gpu_temperature_c !== null ? "°C" : undefined,
      subtitle:
        hardware.gpu_hotspot_c != null
          ? isZh
            ? `热点 ${hardware.gpu_hotspot_c.toFixed(0)} °C`
            : `Hotspot ${hardware.gpu_hotspot_c.toFixed(0)} °C`
          : fanBrief || (isZh ? "核心温度传感器" : "Core sensor"),
      tone: "amber",
      sparkValues: tempSeries,
      sparkMin: 15,
      sparkMax: 95,
    },
    {
      id: "power",
      group: "gpu",
      label: isZh ? "显卡功耗" : "Power",
      icon: IconPower,
      value: hardware.gpu_power_w !== null ? hardware.gpu_power_w.toFixed(0) : "—",
      unit: hardware.gpu_power_w !== null ? "W" : undefined,
      subtitle:
        [
          hardware.gpu_power_limit_w ? `/ ${hardware.gpu_power_limit_w.toFixed(0)} W` : "",
          hardware.gpu_clock_mhz && hardware.gpu_clock_mhz > 0 ? `${hardware.gpu_clock_mhz.toFixed(0)} MHz` : "",
          fanBrief,
        ]
          .filter(Boolean)
          .join(" · ") || (isZh ? "板卡实时功耗" : "Board power draw"),
      tone: "emerald",
      sparkValues: powerSeries,
      sparkMin: 0,
      sparkMax: powerMax,
    },
    {
      id: "pcie",
      group: "gpu",
      label: hasPcie ? "PCIe" : isZh ? "GPU 频率" : "GPU clock",
      icon: IconPcie,
      value: hasPcie
        ? `Gen${hardware.gpu_pcie_gen}`
        : hardware.gpu_clock_mhz && hardware.gpu_clock_mhz > 0
          ? hardware.gpu_clock_mhz.toFixed(0)
          : "—",
      unit: hasPcie
        ? `×${hardware.gpu_pcie_width}`
        : hardware.gpu_clock_mhz && hardware.gpu_clock_mhz > 0
          ? "MHz"
          : undefined,
      subtitle:
        [
          hasPcie && hardware.gpu_clock_mhz && hardware.gpu_clock_mhz > 0
            ? `${hardware.gpu_clock_mhz.toFixed(0)} MHz`
            : "",
          hardware.gpu_pstate || "",
          sourceTag,
        ]
          .filter(Boolean)
          .join(" · ") || (hardware.gpu_available ? "PCI Express" : "—"),
      tone: "neutral",
    },
    {
      id: "cpu",
      group: "host",
      label: "CPU",
      icon: IconCpu,
      value: hardware.cpu_usage.toFixed(0),
      unit: "%",
      subtitle: cpuCoresSub,
      tone: "emerald",
      sparkValues: cpuSeries,
      sparkMin: 0,
      sparkMax: 100,
    },
    {
      id: "disk_read",
      group: "host",
      label: isZh ? "磁盘读取" : "Disk read",
      icon: IconDisk,
      value: diskReadFmt.num,
      unit: diskReadFmt.unit,
      subtitle: isZh
        ? `写入 ${diskWriteFmt.num} ${diskWriteFmt.unit}`
        : `write ${diskWriteFmt.num} ${diskWriteFmt.unit}`,
      tone: "blue",
      sparkValues: diskReadSeries,
      sparkMin: 0,
      sparkMax: diskCeiling,
    },
    {
      id: "system_ram",
      group: "host",
      label: isZh ? "系统内存" : "System RAM",
      icon: IconRam,
      value: hardware.ram_used_gb.toFixed(1),
      unit: `/ ${hardware.ram_total_gb.toFixed(0)} GB`,
      subtitle: isZh ? `已用 ${ramPct.toFixed(0)}%` : `${ramPct.toFixed(0)}% used`,
      tone: "emerald",
      sparkValues: ramSeries,
      sparkMin: 0,
      sparkMax: 100,
    },
  ];

  return (
    <section
      className={`strata-hw-section${className ? ` ${className}` : ""}`}
      aria-label={isZh ? "硬件实时遥测" : "Hardware Telemetry"}
    >
      <div className="strata-hw-bar">
        <div className="strata-hw-bar-left">
          <span className="strata-hw-eyebrow">
            {isZh ? "硬件遥测 · HARDWARE" : "HARDWARE TELEMETRY"}
          </span>
          {cleanLocalModel ? (
            <span className="strata-hw-model-pill" title={cleanLocalModel}>
              {cleanLocalModel}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="strata-hw-open-btn"
          onClick={onOpenHardware}
        >
          {isZh ? "硬件工作台" : "Hardware Workbench"} ›
        </button>
      </div>

      <div className="strata-hw-grid">
        {tiles.map((tile) => {
          const isGroupSelected = selectedCard === tile.group;
          return (
            <button
              key={tile.id}
              type="button"
              className={`strata-tile${isGroupSelected ? " is-selected" : ""}`}
              onClick={() => onSelectCard(tile.group)}
              onDoubleClick={onOpenHardware}
              aria-pressed={isGroupSelected}
              title={
                isZh
                  ? `${tile.label} · 点击在右侧检视，双击进入硬件工作台`
                  : `${tile.label} · Click to inspect, double-click for Hardware Workbench`
              }
            >
              <div className="strata-tile-head">
                <span className="strata-tile-icon">{tile.icon}</span>
                <span className="strata-tile-label">{tile.label}</span>
              </div>

              <div className="strata-tile-figure">
                <strong>{tile.value}</strong>
                {tile.unit ? <small>{tile.unit}</small> : null}
              </div>

              <div className="strata-tile-sub" title={tile.subtitle}>
                {tile.subtitle}
              </div>

              {tile.sparkValues && tile.sparkValues.length > 0 ? (
                <StrataSparkline
                  values={tile.sparkValues}
                  minVal={tile.sparkMin}
                  maxVal={tile.sparkMax}
                  color={TONE_COLOR[tile.tone]}
                  uid={`${uid}-${tile.id}`}
                />
              ) : (
                <div className="strata-tile-spark is-quiet" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
