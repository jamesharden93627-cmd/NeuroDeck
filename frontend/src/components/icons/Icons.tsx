import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

const common = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  viewBox: "0 0 24 24",
  "aria-hidden": true,
};

export function OverviewIcon(props: IconProps) {
  return (
    <svg {...common} {...props}>
      <path d="M3.5 10.5 12 3l8.5 7.5" />
      <path d="M5.5 9v11h13V9M9.5 20v-6h5v6" />
    </svg>
  );
}

/** 功能：Ollama 专属羊驼头像图标（高辨识度极简线性轮廓）。 */
export function ModelIcon(props: IconProps) {
  return (
    <svg {...common} strokeWidth={1.65} {...props}>
      {/* 双耳 + 头部轮廓 */}
      <path d="M7.5 10.5V5.2c0-1.4 1.9-1.9 2.6-.7l1.1 2h1.6l1.1-2c.7-1.2 2.6-.7 2.6.7v5.3" />
      <path d="M6.2 12.2c0-1.8 1.2-3 2.8-3.4h6c1.6.4 2.8 1.6 2.8 3.4 0 3.7-2.2 7.3-5.8 7.3s-5.8-3.6-5.8-7.3Z" />
      {/* 眼睛与鼻嘴 */}
      <circle cx="9.6" cy="12.6" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="12.6" r="0.85" fill="currentColor" stroke="none" />
      <path d="M10.7 15.6c.5.5 1 .7 1.3.7s.8-.2 1.3-.7" />
      <path d="M12 14.3v1.8" />
    </svg>
  );
}

/** 功能：OpenAI / Codex 标志性六瓣交织花结图标。 */
export function CodeIcon(props: IconProps) {
  return (
    <svg {...common} strokeWidth={1.6} {...props}>
      {/* 外圈六瓣几何交织轮廓 + 中心六边形 */}
      <path d="M12 3.2a4.3 4.3 0 0 1 3.7 2.2l.4.7a4.3 4.3 0 0 1 3.9 5.5 4.3 4.3 0 0 1-1.6 5.9 4.3 4.3 0 0 1-5.8 2.8A4.3 4.3 0 0 1 6.7 19a4.3 4.3 0 0 1-2.5-6.2A4.3 4.3 0 0 1 6 6.8 4.3 4.3 0 0 1 12 3.2Z" />
      <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" />
      <path d="M12 8.4V4.2M15.1 10.2l3.6-2.1M15.1 13.8l3.6 2.1M12 15.6v4.2M8.9 13.8l-3.6 2.1M8.9 10.2 5.3 8.1" />
    </svg>
  );
}

/** 功能：请求分析使用独立柱状图标，窄屏仅图标导航时仍可区分 Codex。 */
export function AnalyticsIcon(props: IconProps) {
  return <svg {...common} {...props}><path d="M4 3v17h17M8 16v-5M13 16V6M18 16V9" /></svg>;
}

export function HardwareIcon(props: IconProps) {
  return (
    <svg {...common} {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
    </svg>
  );
}

export function ChevronIcon(props: IconProps) {
  return (
    <svg {...common} {...props}>
      <path d="m8 10 4 4 4-4" />
    </svg>
  );
}

/** 功能：Google Antigravity 标志性悬浮弧形 A 标与反重力星芒图标。 */
export function AntigravityIcon(props: IconProps) {
  return (
    <svg {...common} strokeWidth={1.8} {...props}>
      {/* 反重力拱形 A 轮廓 */}
      <path d="M5.2 19.2 10.9 5.6c.45-1.1 1.75-1.1 2.2 0l5.7 13.6" />
      {/* 悬浮弧桥 */}
      <path d="M7.6 15.2c2.4-2.1 6.4-2.1 8.8 0" />
      {/* 顶点微星芒 */}
      <circle cx="12" cy="10.2" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 功能：Anthropic Claude 标志性放射星芒图标。 */
export function ClaudeIcon(props: IconProps) {
  return (
    <svg {...common} strokeWidth={1.9} {...props}>
      <path d="M12 3v18M3 12h18" />
      <path d="m5.6 5.6 12.8 12.8M18.4 5.6 5.6 18.4" />
      <path d="m8.6 3.7 6.8 16.6M15.4 3.7 8.6 20.3M3.7 8.6l16.6 6.8M20.3 8.6 3.7 15.4" strokeWidth={1.35} opacity={0.8} />
    </svg>
  );
}
