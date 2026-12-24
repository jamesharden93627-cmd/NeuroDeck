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

const brandFill = {
  fill: "currentColor",
  stroke: "none",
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

/** 功能：Ollama 羊驼头像图标。 */
export function ModelIcon(props: IconProps) {
  return (
    <svg {...common} strokeWidth={1.65} {...props}>
      <path d="M7.5 10.5V5.2c0-1.4 1.9-1.9 2.6-.7l1.1 2h1.6l1.1-2c.7-1.2 2.6-.7 2.6.7v5.3" />
      <path d="M6.2 12.2c0-1.8 1.2-3 2.8-3.4h6c1.6.4 2.8 1.6 2.8 3.4 0 3.7-2.2 7.3-5.8 7.3s-5.8-3.6-5.8-7.3Z" />
      <circle cx="9.6" cy="12.6" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="12.6" r="0.85" fill="currentColor" stroke="none" />
      <path d="M10.7 15.6c.5.5 1 .7 1.3.7s.8-.2 1.3-.7" />
      <path d="M12 14.3v1.8" />
    </svg>
  );
}

/** 功能：Codex 使用 OpenAI 官方标志（Simple Icons 标准路径）。 */
export function CodeIcon(props: IconProps) {
  return (
    <svg {...brandFill} {...props}>
      <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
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

/** 功能：Antigravity 使用 Google Gemini 官方四角星芒标志（Simple Icons 标准路径）。 */
export function AntigravityIcon(props: IconProps) {
  return (
    <svg {...brandFill} viewBox="-1 -1 26 26" {...props}>
      <path d="M12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0Z" />
    </svg>
  );
}

/** 功能：Claude Code 使用 Anthropic 官方 A\ 标志（Simple Icons 标准路径）。 */
export function ClaudeIcon(props: IconProps) {
  return (
    <svg {...brandFill} {...props}>
      <path d="M17.3041 3.541h-3.672l6.696 16.918H24Zm-10.608 0L0 20.459h3.744l1.37-3.553h7.005l1.369 3.553h3.744L10.536 3.541Zm-.371 10.223L8.616 7.82l2.291 5.945Z" />
    </svg>
  );
}

/** 功能：OpenCode 官方嵌套方块几何标志。 */
export function OpenCodeIcon(props: IconProps) {
  return (
    <svg {...brandFill} {...props}>
      <path fillRule="evenodd" clipRule="evenodd" d="M4 2h16v20H4V2Zm3.5 3.5v13h9v-13h-9Z" />
      <rect x="9.5" y="10.5" width="5" height="6" opacity="0.65" />
    </svg>
  );
}
