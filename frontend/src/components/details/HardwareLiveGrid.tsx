import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HardwareSnapshot, TimeRange, TrendPoint } from "../../types/dashboard";
import { formatDuration, formatPercent } from "../../utils/format";
import {
  buildGapAwarePaths,
  findNearestTimePoint,
  inferMaxGapMs,
  maxGapMsForRange,
} from "../../utils/historyGaps";

interface HardwareLiveGridProps {
  hardware: HardwareSnapshot;
  history: TrendPoint[];
  range?: TimeRange;
}

interface TelemetryChannel {
  key: "gpu" | "vram" | "cpu" | "ram";
  title: string;
  subtitle: string;
  currentPercent: number;
  currentText: string;
  available: boolean;
  values: number[];
  baseColor: string;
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

function labelThrottleReason(reason: string, isZh: boolean): string {
  const hit = THROTTLE_LABELS[reason];
  if (hit) return isZh ? hit.zh : hit.en;
  return reason;
}

function formatFanReadout(hardware: HardwareSnapshot, isZh: boolean): string | null {
  if (hardware.gpu_fan_state === "no_fan") {
    return isZh ? "无风扇" : "No Fan";
  }
  if (hardware.gpu_fan_percent !== null) {
    if (hardware.gpu_fan_state === "stopped" || hardware.gpu_fan_percent === 0) {
      return isZh
        ? `${hardware.gpu_fan_percent.toFixed(0)}% · 停转`
        : `${hardware.gpu_fan_percent.toFixed(0)}% · Stopped`;
    }
    return `${hardware.gpu_fan_percent.toFixed(0)}%`;
  }
  return null;
}

function formatSourceLabel(source?: string | null): string | null {
  if (!source) return null;
  if (source === "nvml") return "NVML";
  if (source === "adl") return "AMD ADL2";
  if (source === "nvidia-smi") return "nvidia-smi";
  if (source === "windows") return "Win Perf";
  return source;
}

function resolveSemanticColor(percent: number, baseColor: string): { stroke: string; tone: "normal" | "warn" | "danger" } {
  if (percent >= 92) return { stroke: "#ef4444", tone: "danger" };
  if (percent >= 80) return { stroke: "#f59e0b", tone: "warn" };
  return { stroke: baseColor, tone: "normal" };
}

function formatAxisTime(ts?: string): string {
  if (!ts) return "--:--";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return ts;
  }
}

export function HardwareLiveGrid({ hardware, history, range }: HardwareLiveGridProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  // 4 张任务管理器波形图共享同一时间悬停游标，方便联动观察 GPU/VRAM/CPU/RAM 相关性
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const tail = history.slice(-80);

  const timestampsMs = useMemo(
    () => tail.map((p) => Date.parse(p.timestamp)),
    [tail],
  );
  const maxGapMs = useMemo(
    () => (range ? maxGapMsForRange(range) : inferMaxGapMs(timestampsMs)),
    [range, timestampsMs],
  );

  const ramPercent = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
  const vramPercent = formatPercent(hardware.vram_used_gb, hardware.vram_total_gb);

  const cpuCoresText =
    hardware.cpu_cores_physical && hardware.cpu_cores_logical
      ? isZh
        ? `${hardware.cpu_cores_physical} 核 ${hardware.cpu_cores_logical} 线程`
        : `${hardware.cpu_cores_physical}C / ${hardware.cpu_cores_logical}T`
      : hardware.cpu_cores_logical
        ? isZh
          ? `${hardware.cpu_cores_logical} 逻辑核心`
          : `${hardware.cpu_cores_logical} Threads`
        : "";

  const cpuClockText = hardware.cpu_frequency_mhz > 0 ? `${hardware.cpu_frequency_mhz.toFixed(0)} MHz` : "";
  const cpuSubtitle =
    [hardware.cpu_name, cpuCoresText, cpuClockText].filter(Boolean).join(" · ") ||
    (isZh ? "主机计算核心" : "Host CPU");

  const gpuSubtitleParts = [
    hardware.gpu_available ? hardware.gpu_name : isZh ? "未检测到独立显卡" : "No GPU detected",
    hardware.gpu_kind === "discrete" ? (isZh ? "独显" : "dGPU") : hardware.gpu_kind === "integrated" ? (isZh ? "核显" : "iGPU") : "",
    formatSourceLabel(hardware.gpu_telemetry_source) ?? "",
    hardware.gpu_low_power ? (isZh ? "低功耗退避" : "Low Power") : "",
  ].filter(Boolean);

  // 色觉友好配色（参考 Argus）：青色 GPU、蓝色 VRAM、翠绿 CPU、紫色 RAM，避免同页相邻绿/红或纯重复色。
  const channels: TelemetryChannel[] = [
    {
      key: "gpu",
      title: isZh ? "GPU 算力" : "GPU COMPUTE",
      subtitle: gpuSubtitleParts.join(" · "),
      currentPercent: hardware.gpu_available ? hardware.gpu_usage : 0,
      currentText: hardware.gpu_available ? `${hardware.gpu_usage.toFixed(0)}%` : "—",
      available: hardware.gpu_available,
      values: tail.map((p) => p.gpu_usage ?? 0),
      baseColor: "#06b6d4",
    },
    {
      key: "vram",
      title: isZh ? "专用显存 · VRAM" : "DEDICATED VRAM",
      subtitle: hardware.gpu_available
        ? `${hardware.vram_used_gb.toFixed(1)} / ${hardware.vram_total_gb.toFixed(1)} GB · ${isZh ? "空闲" : "Free"} ${Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb).toFixed(1)} GB`
        : "—",
      currentPercent: hardware.gpu_available ? vramPercent : 0,
      currentText: hardware.gpu_available ? `${vramPercent.toFixed(0)}%` : "—",
      available: hardware.gpu_available,
      values: tail.map((p) => p.vram_usage ?? 0),
      baseColor: "#3b82f6",
    },
    {
      key: "cpu",
      title: isZh ? "处理器 · CPU" : "PROCESSOR · CPU",
      subtitle: cpuSubtitle,
      currentPercent: hardware.cpu_usage,
      currentText: `${hardware.cpu_usage.toFixed(0)}%`,
      available: true,
      values: tail.map((p) => p.cpu_usage ?? 0),
      baseColor: "#10b981",
    },
    {
      key: "ram",
      title: isZh ? "系统内存 · RAM" : "HOST MEMORY · RAM",
      subtitle: `${hardware.ram_used_gb.toFixed(1)} / ${hardware.ram_total_gb.toFixed(1)} GB · ${isZh ? "可用" : "Free"} ${Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb).toFixed(1)} GB`,
      currentPercent: ramPercent,
      currentText: `${ramPercent.toFixed(0)}%`,
      available: true,
      values: tail.map((p) => p.ram_usage ?? 0),
      baseColor: "#a855f7",
    },
  ];

  const tempVal = hardware.gpu_temperature_c;
  const hotspotVal = hardware.gpu_hotspot_c ?? null;
  const tempTone = tempVal !== null ? (tempVal >= 85 ? "danger" : tempVal >= 75 ? "warn" : "normal") : "normal";
  const freeVramGb = Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb);
  const freeRamGb = Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb);
  const diskRead = hardware.disk_read_mb_s ?? 0;
  const diskWrite = hardware.disk_write_mb_s ?? 0;

  // 智能传感器条：真实展示 NVIDIA NVML / AMD ADL2 传感器与核心主机指标
  const sensorItems: Array<{ label: string; value: string; tone?: "normal" | "warn" | "danger" }> = [];
  if (tempVal !== null) {
    sensorItems.push({
      label: hotspotVal !== null ? (isZh ? `GPU 温度 (热点 ${hotspotVal.toFixed(0)}°C)` : `GPU Temp (Hot ${hotspotVal.toFixed(0)}°C)`) : isZh ? "GPU 温度" : "GPU Temp",
      value: `${tempVal.toFixed(0)}°C`,
      tone: tempTone,
    });
  }
  if (hardware.gpu_power_w !== null) {
    const powerVal =
      hardware.gpu_power_limit_w != null && hardware.gpu_power_limit_w > 0
        ? `${hardware.gpu_power_w.toFixed(0)} / ${hardware.gpu_power_limit_w.toFixed(0)} W`
        : `${hardware.gpu_power_w.toFixed(0)} W`;
    const powerTone =
      hardware.gpu_power_limit_w && hardware.gpu_power_w >= hardware.gpu_power_limit_w * 0.96
        ? "warn"
        : "normal";
    sensorItems.push({ label: isZh ? "实时功耗" : "Board Power", value: powerVal, tone: powerTone });
  }
  const fanReadout = formatFanReadout(hardware, isZh);
  if (fanReadout !== null) {
    sensorItems.push({ label: isZh ? "风扇状态" : "Fan State", value: fanReadout });
  }
  if (hardware.gpu_clock_mhz != null && hardware.gpu_clock_mhz > 0) {
    const clk = `${hardware.gpu_clock_mhz.toFixed(0)} MHz${hardware.gpu_pstate ? ` · ${hardware.gpu_pstate}` : ""}`;
    sensorItems.push({ label: isZh ? "GPU 频率 / P-State" : "GPU Clock / P-State", value: clk });
  } else if (hardware.gpu_pstate) {
    sensorItems.push({ label: "GPU P-State", value: hardware.gpu_pstate });
  }
  if (hardware.gpu_pcie_gen && hardware.gpu_pcie_width) {
    sensorItems.push({
      label: isZh ? "PCIe 链路" : "PCIe Link",
      value: `Gen${hardware.gpu_pcie_gen} ×${hardware.gpu_pcie_width}`,
    });
  }
  if (hardware.cpu_cores_physical || hardware.cpu_cores_logical) {
    sensorItems.push({
      label: isZh ? "CPU 核心" : "CPU Cores",
      value:
        hardware.cpu_cores_physical && hardware.cpu_cores_logical
          ? `${hardware.cpu_cores_physical}C / ${hardware.cpu_cores_logical}T`
          : `${hardware.cpu_cores_logical}T`,
    });
  }
  sensorItems.push({
    label: isZh ? "CPU 主频" : "CPU Clock",
    value: hardware.cpu_frequency_mhz > 0 ? `${hardware.cpu_frequency_mhz.toFixed(0)} MHz` : "—",
  });
  if (sensorItems.length < 5 && hardware.gpu_available) {
    sensorItems.push({
      label: isZh ? "可用显存" : "Free VRAM",
      value: `${freeVramGb.toFixed(1)} GB`,
      tone: vramPercent >= 92 ? "danger" : vramPercent >= 80 ? "warn" : "normal",
    });
  }
  if (sensorItems.length < 5) {
    sensorItems.push({
      label: isZh ? "可用内存" : "Free RAM",
      value: `${freeRamGb.toFixed(1)} GB`,
      tone: ramPercent >= 92 ? "danger" : ramPercent >= 80 ? "warn" : "normal",
    });
  }
  sensorItems.push({
    label: isZh ? "系统运行" : "Uptime",
    value: formatDuration(hardware.uptime_seconds, i18n.resolvedLanguage),
  });

  const activeThrottles = hardware.gpu_throttle_reasons ?? [];
  const cumulativeThrottles = Object.entries(hardware.gpu_throttle_seconds ?? {}).filter(([, sec]) => sec > 0);
  const showThrottleStrip = activeThrottles.length > 0 || cumulativeThrottles.length > 0 || Boolean(hardware.gpu_low_power);

  // 磁盘读/写实时波形数据（按真实时间戳分段，空档处断线不插值）
  const diskW = 840;
  const diskH = 92;
  const diskReadTimed = tail.map((p, idx) => ({
    timeMs: timestampsMs[idx],
    value: p.disk_read_mb_s ?? 0,
    sourceIndex: idx,
  }));
  const diskWriteTimed = tail.map((p, idx) => ({
    timeMs: timestampsMs[idx],
    value: p.disk_write_mb_s ?? 0,
    sourceIndex: idx,
  }));
  const diskPeakRead = Math.max(diskRead, ...diskReadTimed.map((p) => p.value), 0);
  const diskPeakWrite = Math.max(diskWrite, ...diskWriteTimed.map((p) => p.value), 0);
  const diskCeiling = Math.max(20, Math.ceil((Math.max(diskPeakRead, diskPeakWrite, 1) * 1.2) / 10) * 10);

  const readGeom = buildGapAwarePaths(diskReadTimed, {
    width: diskW,
    height: diskH,
    padX: 0,
    padY: 8,
    minVal: 0,
    maxVal: diskCeiling,
    maxGapMs,
  });
  const writeGeom = buildGapAwarePaths(diskWriteTimed, {
    width: diskW,
    height: diskH,
    padX: 0,
    padY: 8,
    minVal: 0,
    maxVal: diskCeiling,
    maxGapMs,
  });

  return (
    <section className="hw-live-shell" aria-label={isZh ? "硬件实时遥测" : "Hardware Live Telemetry"}>
      {/* 顶部紧凑传感器条：只展示真实有读数的传感器 */}
      <div className="hw-sensor-strip">
        {sensorItems.map((item) => (
          <div className="hw-sensor-item" key={item.label}>
            <span>{item.label}</span>
            <strong className={`is-${item.tone ?? "normal"}`}>{item.value}</strong>
          </div>
        ))}
      </div>

      {/* GPU 降频原因与低功耗退避状态条（辅助排查本地推理 tok/s 波动） */}
      {showThrottleStrip ? (
        <div className={`hw-throttle-strip ${activeThrottles.length > 0 ? "is-active" : ""}`} role="status">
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
                  ? "GPU 处于低功耗退避状态（空闲降频轮询，最多复用 20 秒内读数）"
                  : "GPU in low-power backoff (idle polling cached up to 20s)"}
              </span>
            ) : (
              <span className="hw-throttle-title is-ok">
                {isZh ? "当前无降频" : "No active throttling"}
              </span>
            )}
          </div>
          {cumulativeThrottles.length > 0 ? (
            <div className="hw-throttle-totals">
              <span>{isZh ? "本次运行累计降频：" : "Cumulative since start:"}</span>
              {cumulativeThrottles.map(([reason, sec]) => (
                <span key={reason} className="hw-throttle-total-item">
                  {labelThrottleReason(reason, isZh)} <strong>{sec.toFixed(1)}s</strong>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 主体：任务管理器风格 2×2 同步网格实时波形 */}
      <div className="hw-taskmgr-grid" onMouseLeave={() => setHoverIdx(null)}>
        {channels.map((ch) => (
          <TaskMgrChartCard
            key={ch.key}
            channel={ch}
            tail={tail}
            timestampsMs={timestampsMs}
            maxGapMs={maxGapMs}
            uid={`${uid}-${ch.key}`}
            hoverIdx={hoverIdx}
            onHover={setHoverIdx}
          />
        ))}
      </div>

      {/* 磁盘读/写实时吞吐卡：加载 16G~26G 本地大模型权重时一眼看清 NVMe 读取瓶颈 */}
      <article className="hw-disk-card" aria-label={isZh ? "磁盘实时读写吞吐" : "Disk IO Throughput"}>
        <div className="hw-disk-head">
          <div className="hw-taskmgr-title-group">
            <span className="hw-taskmgr-title">
              <span className="hw-taskmgr-dot" style={{ backgroundColor: "#06b6d4" }} />
              {isZh ? "存储磁盘吞吐 · DISK I/O" : "STORAGE THROUGHPUT · DISK I/O"}
            </span>
            <small className="hw-taskmgr-sub">
              {isZh
                ? `近期峰值：读取 ${diskPeakRead.toFixed(1)} MB/s · 写入 ${diskPeakWrite.toFixed(1)} MB/s（加载本地大模型权重时可观察读取速率）`
                : `Recent Peak: Read ${diskPeakRead.toFixed(1)} MB/s · Write ${diskPeakWrite.toFixed(1)} MB/s`}
            </small>
          </div>
          <div className="hw-disk-readouts">
            <span className="hw-disk-pill is-read">
              <i />
              {isZh ? "读取" : "R"} <strong>{diskRead.toFixed(1)}</strong> MB/s
            </span>
            <span className="hw-disk-pill is-write">
              <i />
              {isZh ? "写入" : "W"} <strong>{diskWrite.toFixed(1)}</strong> MB/s
            </span>
          </div>
        </div>

        <div className="hw-taskmgr-canvas">
          <svg viewBox={`0 0 ${diskW} ${diskH}`} preserveAspectRatio="none" className="hw-disk-svg" role="img" aria-label="Disk Read Write MB/s">
            <defs>
              <linearGradient id={`hw-disk-read-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map((r) => (
              <line key={r} x1={0} y1={r * diskH} x2={diskW} y2={r * diskH} stroke="var(--v-svg-grid)" />
            ))}
            {readGeom.gaps.map((gap, i) => (
              <rect
                key={`disk-gap-${i}`}
                x={gap.x1}
                y={0}
                width={Math.max(2, gap.x2 - gap.x1)}
                height={diskH}
                className="chart-gap-band"
              />
            ))}
            {readGeom.segments.map((seg, idx) => (
              <g key={`read-seg-${idx}`}>
                {seg.areaD ? <path d={seg.areaD} fill={`url(#hw-disk-read-${uid})`} /> : null}
                <path d={seg.lineD} fill="none" stroke="#06b6d4" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
              </g>
            ))}
            {writeGeom.segments.map((seg, idx) => (
              <path
                key={`write-seg-${idx}`}
                d={seg.lineD}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.5"
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div className="hw-taskmgr-axis">
            <span>{formatAxisTime(tail[0]?.timestamp)}</span>
            <span>{diskCeiling} MB/s</span>
            <span>{formatAxisTime(tail[tail.length - 1]?.timestamp)}</span>
          </div>
        </div>
      </article>
    </section>
  );
}

function TaskMgrChartCard({
  channel,
  tail,
  timestampsMs,
  maxGapMs,
  uid,
  hoverIdx,
  onHover,
}: {
  channel: TelemetryChannel;
  tail: TrendPoint[];
  timestampsMs: number[];
  maxGapMs: number;
  uid: string;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const activeVal = hoverIdx !== null && channel.values[hoverIdx] !== undefined ? channel.values[hoverIdx] : channel.currentPercent;
  const activeTs = hoverIdx !== null && tail[hoverIdx]?.timestamp ? formatAxisTime(tail[hoverIdx].timestamp) : null;

  const { stroke, tone } = resolveSemanticColor(activeVal, channel.baseColor);

  const width = 420;
  const height = 136;
  const padX = 2;
  const padY = 8;
  const plotH = height - padY * 2;

  const timedSeries = useMemo(
    () =>
      channel.values.map((val, idx) => ({
        timeMs: timestampsMs[idx],
        value: Math.min(100, Math.max(0, val)),
        sourceIndex: idx,
      })),
    [channel.values, timestampsMs],
  );

  const geom = useMemo(
    () =>
      buildGapAwarePaths(timedSeries, {
        width,
        height,
        padX,
        padY,
        minVal: 0,
        maxVal: 100,
        maxGapMs,
      }),
    [timedSeries, maxGapMs],
  );

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || geom.flatPoints.length < 1) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * width;
    const nearest = findNearestTimePoint(geom.flatPoints, relX);
    if (nearest) onHover(nearest.sourceIndex);
  };

  const hoverPt =
    hoverIdx !== null
      ? geom.flatPoints.find((p) => p.sourceIndex === hoverIdx) ?? null
      : null;
  const lastPt = geom.flatPoints[geom.flatPoints.length - 1] ?? null;

  return (
    <article className={`hw-taskmgr-card is-${tone}`}>
      <div className="hw-taskmgr-head">
        <div className="hw-taskmgr-title-group">
          <span className="hw-taskmgr-title">
            <span className="hw-taskmgr-dot" style={{ backgroundColor: stroke }} />
            {channel.title}
          </span>
          <small className="hw-taskmgr-sub" title={channel.subtitle}>
            {channel.subtitle}
          </small>
        </div>
        <div className="hw-taskmgr-readout">
          <strong style={{ color: tone === "normal" ? "var(--v-ink)" : stroke }}>
            {channel.available ? `${activeVal.toFixed(0)}%` : "—"}
          </strong>
          {activeTs ? <span className="hw-taskmgr-ts">{activeTs}</span> : null}
        </div>
      </div>

      {/* 细长百分比进度条（语义与波形同色，绝不割裂） */}
      <div className="hw-taskmgr-bar">
        <div
          className="hw-taskmgr-bar-fill"
          style={{ width: `${Math.min(100, Math.max(0, activeVal))}%`, backgroundColor: stroke }}
        />
      </div>

      {/* 任务管理器风格网格折线图（真实时间戳 X 轴 + 空档断线） */}
      <div className="hw-taskmgr-canvas">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="hw-taskmgr-svg"
          onMouseMove={handleMove}
          role="img"
          aria-label={`${channel.title} ${channel.currentText}`}
        >
          <defs>
            <linearGradient id={`hw-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.24" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* 水平网格线（25% / 50% / 75% / 100%） */}
          {[0.25, 0.5, 0.75].map((r) => {
            const y = padY + r * plotH;
            return (
              <line
                key={`h-${r}`}
                x1={0}
                y1={y}
                x2={width}
                y2={y}
                stroke="var(--v-svg-grid)"
                strokeWidth="1"
              />
            );
          })}

          {/* 垂直网格线（6 等分） */}
          {[1, 2, 3, 4, 5].map((n) => {
            const x = (n / 6) * width;
            return (
              <line
                key={`v-${n}`}
                x1={x}
                y1={0}
                x2={x}
                y2={height}
                stroke="var(--v-svg-grid-v)"
                strokeWidth="1"
              />
            );
          })}

          {/* 未采集空档遮罩 */}
          {geom.gaps.map((gap, i) => (
            <rect
              key={`gap-${i}`}
              x={gap.x1}
              y={0}
              width={Math.max(2, gap.x2 - gap.x1)}
              height={height}
              className="chart-gap-band"
            />
          ))}

          {/* 分段面积与主线（跨空档断开） */}
          {geom.segments.map((seg, idx) => (
            <g key={`seg-${idx}`}>
              {seg.areaD ? <path d={seg.areaD} fill={`url(#hw-area-${uid})`} /> : null}
              <path
                d={seg.lineD}
                fill="none"
                stroke={stroke}
                strokeWidth="1.8"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}

          {/* 同步悬停标尺 */}
          {hoverPt ? (
            <>
              <line
                x1={hoverPt.x}
                y1={0}
                x2={hoverPt.x}
                y2={height}
                stroke="var(--v-svg-scrubber)"
                strokeDasharray="2 2"
                vectorEffect="non-scaling-stroke"
              />
              <circle cx={hoverPt.x} cy={hoverPt.y} r="3.5" fill={stroke} stroke="#ffffff" strokeWidth="1.4" />
            </>
          ) : lastPt ? (
            <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={stroke} />
          ) : null}
        </svg>

        <div className="hw-taskmgr-axis">
          <span>{formatAxisTime(tail[0]?.timestamp)}</span>
          <span>100%</span>
          <span>{formatAxisTime(tail[tail.length - 1]?.timestamp)}</span>
        </div>
      </div>
    </article>
  );
}
