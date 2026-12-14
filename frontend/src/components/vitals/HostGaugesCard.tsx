import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { HardwareSnapshot } from "../../types/dashboard";
import { formatDuration, formatPercent } from "../../utils/format";
import { HardwareIcon } from "../icons/Icons";

interface HostGaugesCardProps {
  hardware: HardwareSnapshot;
  isSelected: boolean;
  onClick: () => void;
  className?: string;
}

interface DialSpec {
  key: "cpu" | "gpu" | "ram";
  label: string;
  percent: number;
  available: boolean;
  subtext: string;
}

const CX = 60;
const CY = 58;
const R = 44;
const SEMI_ARC_PATH = `M ${CX - R} ${CY} A ${R} ${R} 0 0 1 ${CX + R} ${CY}`;
const SEMI_ARC_LEN = Math.PI * R;

function dialToneColor(percent: number): string {
  if (percent >= 88) return "#ef4444";
  if (percent >= 70) return "#f59e0b";
  return "#22c55e";
}

function MiniDial({ spec, uid }: { spec: DialSpec; uid: string }) {
  const clamped = spec.available ? Math.min(100, Math.max(0, spec.percent)) : 0;
  const dashOffset = SEMI_ARC_LEN * (1 - clamped / 100);
  const needleDeg = clamped * 1.8;
  const accent = spec.available ? dialToneColor(clamped) : "#60606c";

  // 5 条刻度线（0%, 25%, 50%, 75%, 100%）
  const ticks = [0, 25, 50, 75, 100].map((pct) => {
    const rad = ((180 + pct * 1.8) * Math.PI) / 180;
    const x1 = CX + (R - 11) * Math.cos(rad);
    const y1 = CY + (R - 11) * Math.sin(rad);
    const x2 = CX + (R - 6) * Math.cos(rad);
    const y2 = CY + (R - 6) * Math.sin(rad);
    return { x1, y1, x2, y2 };
  });

  return (
    <div className="mini-dial-item" title={`${spec.label}: ${spec.available ? `${clamped.toFixed(1)}%` : "N/A"} (${spec.subtext})`}>
      <svg viewBox="0 0 120 68" className="mini-dial-svg" role="img" aria-label={`${spec.label} ${clamped.toFixed(0)}%`}>
        <defs>
          <linearGradient id={`dial-grad-${uid}`} x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#22c55e" />
            <stop offset="52%" stopColor="#eab308" />
            <stop offset="80%" stopColor="#f97316" />
            <stop offset="100%" stopColor="#ef4444" />
          </linearGradient>
        </defs>

        {/* 底轨 + 柔和全色谱弧 */}
        <path
          d={SEMI_ARC_PATH}
          fill="none"
          stroke="var(--v-svg-track)"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d={SEMI_ARC_PATH}
          fill="none"
          stroke={`url(#dial-grad-${uid})`}
          strokeWidth="8"
          strokeLinecap="round"
          opacity="0.26"
        />

        {/* 当前负载高亮弧 */}
        {spec.available && clamped > 0 ? (
          <path
            d={SEMI_ARC_PATH}
            fill="none"
            stroke={`url(#dial-grad-${uid})`}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={SEMI_ARC_LEN}
            strokeDashoffset={dashOffset}
            style={{ transition: "stroke-dashoffset 0.45s cubic-bezier(0.16, 1, 0.3, 1)" }}
          />
        ) : null}

        {/* 内圈刻度线 */}
        {ticks.map((tk, i) => (
          <line
            key={i}
            x1={tk.x1}
            y1={tk.y1}
            x2={tk.x2}
            y2={tk.y2}
            stroke="var(--v-svg-tick)"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        ))}

        {/* 旋转指针（位于表盘内部，数字放在基线下方，绝不遮挡） */}
        <g
          style={{
            transform: `rotate(${needleDeg.toFixed(1)}deg)`,
            transformOrigin: `${CX}px ${CY}px`,
            transition: "transform 0.45s cubic-bezier(0.16, 1, 0.3, 1)",
          }}
        >
          <polygon points={`${CX - 34},${CY} ${CX},${CY - 2.3} ${CX},${CY + 2.3}`} fill={accent} opacity="0.95" />
        </g>

        {/* 指针轴心 */}
        <circle cx={CX} cy={CY} r="4.2" fill="var(--v-card)" stroke={accent} strokeWidth="2.1" />
      </svg>

      <div className="mini-dial-readout">
        <strong className="mini-dial-value" style={{ color: clamped >= 70 ? accent : "var(--v-ink)" }}>
          {spec.available ? `${clamped.toFixed(0)}%` : "—"}
        </strong>
        <span className="mini-dial-label">{spec.label}</span>
        <small className="mini-dial-sub" title={spec.subtext}>
          {spec.subtext}
        </small>
      </div>
    </div>
  );
}

export function HostGaugesCard({ hardware, isSelected, onClick, className }: HostGaugesCardProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  const ramPercent = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
  const peakLoad = Math.max(
    hardware.cpu_usage,
    hardware.gpu_available ? hardware.gpu_usage : 0,
    ramPercent,
  );

  const cpuClockText =
    hardware.cpu_frequency_mhz >= 1000
      ? `${(hardware.cpu_frequency_mhz / 1000).toFixed(1)} GHz`
      : hardware.cpu_frequency_mhz > 0
        ? `${hardware.cpu_frequency_mhz.toFixed(0)} MHz`
        : "—";

  const coresText =
    hardware.cpu_cores_physical && hardware.cpu_cores_logical
      ? `${hardware.cpu_cores_physical}C/${hardware.cpu_cores_logical}T`
      : "";

  const subtitleParts = [
    coresText ? `CPU ${coresText}` : null,
    cpuClockText !== "—" ? cpuClockText : null,
    `Uptime ${formatDuration(hardware.uptime_seconds, isZh ? "zh" : "en")}`,
  ].filter(Boolean);

  const dials: DialSpec[] = [
    {
      key: "cpu",
      label: "CPU",
      percent: hardware.cpu_usage,
      available: true,
      subtext: cpuClockText,
    },
    {
      key: "gpu",
      label: "GPU",
      percent: hardware.gpu_usage,
      available: hardware.gpu_available,
      subtext: hardware.gpu_available ? `${hardware.vram_used_gb.toFixed(1)}G VRAM` : isZh ? "无独显" : "N/A",
    },
    {
      key: "ram",
      label: "RAM",
      percent: ramPercent,
      available: true,
      subtext: `${hardware.ram_used_gb.toFixed(0)}/${hardware.ram_total_gb.toFixed(0)}G`,
    },
  ];

  return (
    <div
      className={`vitals-card host-gauges-card${isSelected ? " is-selected" : ""}${className ? ` ${className}` : ""}`}
      style={{ "--card-tint": "var(--v-green)" } as React.CSSProperties}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      aria-pressed={isSelected}
    >
      <div className="vitals-card-top">
        <div className="vitals-card-badge" style={{ color: "var(--v-green)" }}>
          <span className="card-pulse-dot is-active" title="Status: active" aria-hidden="true" />
          <HardwareIcon />
          <span>{isZh ? "CPU · GPU · RAM" : "HOST VITALS"}</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span className={`card-delta-badge ${peakLoad < 80 ? "is-positive" : "is-neutral"}`}>
            {isZh ? `峰值 ${peakLoad.toFixed(0)}%` : `PEAK ${peakLoad.toFixed(0)}%`}
          </span>
          <svg
            className="vitals-card-chevron"
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
        </div>
      </div>

      <div className="vitals-card-sub" title={subtitleParts.join(" · ")}>
        {subtitleParts.join(" · ")}
      </div>

      <div className="host-gauges-row">
        {dials.map((spec) => (
          <MiniDial key={spec.key} spec={spec} uid={`${uid}-${spec.key}`} />
        ))}
      </div>
    </div>
  );
}
