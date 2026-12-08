import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HardwareSnapshot, TrendPoint } from "../../types/dashboard";
import { formatDuration, formatPercent } from "../../utils/format";

interface HardwareLiveGridProps {
  hardware: HardwareSnapshot;
  history: TrendPoint[];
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

export function HardwareLiveGrid({ hardware, history }: HardwareLiveGridProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  // 4 张任务管理器波形图共享同一时间悬停游标，方便联动观察 GPU/VRAM/CPU/RAM 相关性
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const tail = history.slice(-60);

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

  const channels: TelemetryChannel[] = [
    {
      key: "gpu",
      title: isZh ? "GPU 算力" : "GPU COMPUTE",
      subtitle: hardware.gpu_available
        ? hardware.gpu_name
        : isZh
          ? "未检测到独立显卡"
          : "No GPU detected",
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
      baseColor: "#22c55e",
    },
    {
      key: "ram",
      title: isZh ? "系统内存 · RAM" : "HOST MEMORY · RAM",
      subtitle: `${hardware.ram_used_gb.toFixed(1)} / ${hardware.ram_total_gb.toFixed(1)} GB · ${isZh ? "可用" : "Free"} ${Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb).toFixed(1)} GB`,
      currentPercent: ramPercent,
      currentText: `${ramPercent.toFixed(0)}%`,
      available: true,
      values: tail.map((p) => p.ram_usage ?? 0),
      baseColor: "#22c55e",
    },
  ];

  const tempVal = hardware.gpu_temperature_c;
  const hotspotVal = hardware.gpu_hotspot_c ?? null;
  const tempTone = tempVal !== null ? (tempVal >= 85 ? "danger" : tempVal >= 75 ? "warn" : "normal") : "normal";
  const freeVramGb = Math.max(0, hardware.vram_total_gb - hardware.vram_used_gb);
  const freeRamGb = Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb);
  const diskRead = hardware.disk_read_mb_s ?? 0;
  const diskWrite = hardware.disk_write_mb_s ?? 0;

  // 智能传感器条：真实展示 NVIDIA / AMD ADL2 传感器与核心主机指标
  const sensorItems: Array<{ label: string; value: string; tone?: "normal" | "warn" | "danger" }> = [];
  if (tempVal !== null) {
    sensorItems.push({
      label: hotspotVal !== null ? (isZh ? `GPU 温度 (热点 ${hotspotVal.toFixed(0)}°C)` : `GPU Temp (Hot ${hotspotVal.toFixed(0)}°C)`) : isZh ? "GPU 温度" : "GPU Temp",
      value: `${tempVal.toFixed(0)}°C`,
      tone: tempTone,
    });
  }
  if (hardware.gpu_power_w !== null) {
    sensorItems.push({ label: isZh ? "实时功耗" : "Board Power", value: `${hardware.gpu_power_w.toFixed(0)} W` });
  }
  if (hardware.gpu_fan_percent !== null) {
    sensorItems.push({ label: isZh ? "风扇转速" : "Fan Speed", value: `${hardware.gpu_fan_percent.toFixed(0)}%` });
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

  // 磁盘读/写实时波形数据
  const diskReadSeries = tail.map((p) => p.disk_read_mb_s ?? 0);
  const diskWriteSeries = tail.map((p) => p.disk_write_mb_s ?? 0);
  const safeRead = diskReadSeries.length >= 2 ? diskReadSeries : [diskRead, diskRead];
  const safeWrite = diskWriteSeries.length >= 2 ? diskWriteSeries : [diskWrite, diskWrite];
  const diskCeiling = Math.max(20, Math.ceil((Math.max(diskRead, diskWrite, ...safeRead, ...safeWrite, 1) * 1.2) / 10) * 10);
  const diskW = 840;
  const diskH = 92;
  const buildDiskPath = (series: number[]) =>
    series
      .map((v, i) => {
        const x = (i / Math.max(1, series.length - 1)) * diskW;
        const y = 8 + (1 - Math.min(1, v / diskCeiling)) * (diskH - 16);
        return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  const readLineD = buildDiskPath(safeRead);
  const writeLineD = buildDiskPath(safeWrite);
  const readAreaD = `${readLineD} L ${diskW} ${diskH} L 0 ${diskH} Z`;
  const diskPeakRead = Math.max(diskRead, ...safeRead);
  const diskPeakWrite = Math.max(diskWrite, ...safeWrite);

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

      {/* 主体：任务管理器风格 2×2 同步网格实时波形 */}
      <div className="hw-taskmgr-grid" onMouseLeave={() => setHoverIdx(null)}>
        {channels.map((ch) => (
          <TaskMgrChartCard
            key={ch.key}
            channel={ch}
            tail={tail}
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
              <line key={r} x1={0} y1={r * diskH} x2={diskW} y2={r * diskH} stroke="rgba(255,255,255,0.05)" />
            ))}
            <path d={readAreaD} fill={`url(#hw-disk-read-${uid})`} />
            <path d={readLineD} fill="none" stroke="#06b6d4" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
            <path d={writeLineD} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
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
  uid,
  hoverIdx,
  onHover,
}: {
  channel: TelemetryChannel;
  tail: TrendPoint[];
  uid: string;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const safeValues = channel.values.length >= 2 ? channel.values : [channel.currentPercent, channel.currentPercent];
  const activeVal = hoverIdx !== null && safeValues[hoverIdx] !== undefined ? safeValues[hoverIdx] : channel.currentPercent;
  const activeTs = hoverIdx !== null && tail[hoverIdx]?.timestamp ? formatAxisTime(tail[hoverIdx].timestamp) : null;

  const { stroke, tone } = resolveSemanticColor(activeVal, channel.baseColor);

  const width = 420;
  const height = 136;
  const padX = 2;
  const padY = 8;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const points = safeValues.map((val, idx) => {
    const x = padX + (safeValues.length > 1 ? (idx / (safeValues.length - 1)) * plotW : plotW / 2);
    const clamped = Math.min(100, Math.max(0, val));
    const y = padY + (1 - clamped / 100) * plotH;
    return { x, y, val: clamped };
  });

  const lineD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${(height - padY).toFixed(1)} L ${points[0].x.toFixed(1)} ${(height - padY).toFixed(1)} Z`;

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || points.length < 2) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onHover(Math.round(rel * (points.length - 1)));
  };

  const hoverPt = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const lastPt = points[points.length - 1];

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

      {/* 任务管理器风格网格折线图 */}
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
                stroke="rgba(255,255,255,0.055)"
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
                stroke="rgba(255,255,255,0.04)"
                strokeWidth="1"
              />
            );
          })}

          {/* 面积与主线 */}
          <path d={areaD} fill={`url(#hw-area-${uid})`} />
          <path
            d={lineD}
            fill="none"
            stroke={stroke}
            strokeWidth="1.8"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />

          {/* 同步悬停标尺 */}
          {hoverPt ? (
            <>
              <line
                x1={hoverPt.x}
                y1={0}
                x2={hoverPt.x}
                y2={height}
                stroke="rgba(255,255,255,0.35)"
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
