import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThemeMode } from "../../hooks/useTheme";
import type { ConnectionState, DashboardView, TimeRange } from "../../types/dashboard";
import {
  AnalyticsIcon,
  AntigravityIcon,
  ClaudeIcon,
  CodeIcon,
  HardwareIcon,
  ModelIcon,
  OpenCodeIcon,
  OverviewIcon,
} from "../icons/Icons";

interface VitalsHeaderProps {
  currentView: DashboardView;
  connection: ConnectionState;
  range: TimeRange;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (view: DashboardView) => void;
  onRangeChange: (range: TimeRange) => void;
  onEnterHud?: () => void;
  onOpenMcp?: () => void;
  onOpenShortcuts?: () => void;
}

function RealtimeClock({ locale }: { locale: string }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <time className="clock-display" dateTime={now.toISOString()}>
      {now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
    </time>
  );
}

export function VitalsHeader({
  currentView,
  connection,
  range,
  theme,
  onToggleTheme,
  onNavigate,
  onRangeChange,
  onEnterHud,
  onOpenMcp,
  onOpenShortcuts,
}: VitalsHeaderProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const currentLang = isZh ? "zh" : "en";

  const changeLanguage = (next: "zh" | "en") => {
    if (next !== currentLang) {
      void i18n.changeLanguage(next);
    }
  };

  const navItems: Array<{ id: DashboardView; label: string; icon: React.ReactNode }> = [
    { id: "overview", label: t("nav.overview"), icon: <OverviewIcon /> },
    { id: "operations", label: t("nav.operations"), icon: <AnalyticsIcon /> },
    { id: "ollama", label: "Ollama", icon: <ModelIcon /> },
    { id: "llama", label: "llama.cpp", icon: <ModelIcon /> },
    { id: "codex", label: "Codex", icon: <CodeIcon /> },
    { id: "antigravity", label: "Antigravity", icon: <AntigravityIcon /> },
    { id: "claude_code", label: "Claude Code", icon: <ClaudeIcon /> },
    { id: "opencode", label: "OpenCode", icon: <OpenCodeIcon /> },
    { id: "hardware", label: t("nav.hardware"), icon: <HardwareIcon /> },
  ];

  const ranges: TimeRange[] = ["24H", "7D", "30D"];
  const connectionLabel = connection === "live"
    ? "LIVE"
    : connection === "demo"
    ? "DEMO"
    : connection === "connecting"
    ? "SYNC"
    : "OFFLINE";

  // 滑动胶囊指示器
  const tabsNavRef = useRef<HTMLElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useEffect(() => {
    const updateIndicator = () => {
      if (!tabsNavRef.current) return;
      const activeEl = tabsNavRef.current.querySelector<HTMLButtonElement>(".vitals-tab.is-active");
      if (activeEl) {
        setIndicator({
          left: activeEl.offsetLeft,
          width: activeEl.offsetWidth,
          ready: true,
        });
      }
    };
    updateIndicator();
    const id = requestAnimationFrame(updateIndicator);
    window.addEventListener("resize", updateIndicator);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", updateIndicator);
    };
  }, [currentView]);

  return (
    <header className="vitals-header" role="banner">
      {/* 左侧：品牌标题与副标题 */}
      <div className="vitals-header-left">
        <div className="brand-meta">
          <span className="brand-title">NEURODECK</span>
          <span className="brand-subtitle">
            {isZh ? "本地 AI 与系统遥测中心" : "Local AI & Machine Vitals"}
          </span>
        </div>
      </div>

      {/* 中间：全圆角胶囊分段导航标签（含平滑滑动高亮底色） */}
      <nav className="vitals-tabs" ref={tabsNavRef} aria-label={t("nav.primary")}>
        {indicator.ready && (
          <span
            className="vitals-tab-indicator"
            style={{
              transform: `translateX(${indicator.left}px)`,
              width: `${indicator.width}px`,
            }}
            aria-hidden="true"
          />
        )}
        {navItems.map((item) => {
          const isActive = currentView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`vitals-tab ${isActive ? "is-active" : ""}`}
              onClick={() => onNavigate(item.id)}
              aria-current={isActive ? "page" : undefined}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 右侧：时钟、状态灯、时间范围切换与语言切换 */}
      <div className="vitals-header-right">
        <RealtimeClock locale={isZh ? "zh-CN" : "en-US"} />

        <div
          className="status-badge"
          title={`Connection status: ${connection}`}
          style={
            connection !== "live"
              ? {
                  borderColor: "rgba(239, 68, 68, 0.3)",
                  background: "rgba(239, 68, 68, 0.1)",
                  color: "#f87171",
                }
              : undefined
          }
        >
          <span
            className="status-badge-dot"
            style={connection !== "live" ? { background: "#ef4444", boxShadow: "0 0 6px #ef4444" } : undefined}
          />
          <span>{connectionLabel}</span>
        </div>

        <div className="range-picker" role="group" aria-label={t("topbar.trendRange")}>
          {ranges.map((r) => (
            <button
              key={r}
              type="button"
              className={`range-btn ${range === r ? "is-active" : ""}`}
              onClick={() => onRangeChange(r)}
            >
              {r}
            </button>
          ))}
        </div>

        {onEnterHud ? (
          <button
            type="button"
            className="hud-launch-btn"
            onClick={onEnterHud}
            title={isZh ? "进入单屏无滚动副屏 HUD 模式 (Esc 退出)" : "Enter full-screen HUD mode (Esc to exit)"}
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M8 20h8M12 16v4" strokeLinecap="round" />
            </svg>
            <span>{isZh ? "HUD 副屏" : "HUD"}</span>
          </button>
        ) : null}

        {onOpenMcp ? (
          <button
            type="button"
            className="theme-toggle-btn mcp-header-btn"
            onClick={onOpenMcp}
            title={isZh ? "AI 访问 (只读 MCP) 设置与配置" : "AI Access (Read-only MCP) Settings"}
            aria-label={isZh ? "AI 访问 MCP 设置" : "AI Access MCP Settings"}
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <span>MCP</span>
          </button>
        ) : null}

        {onOpenShortcuts ? (
          <button
            type="button"
            className="theme-toggle-btn shortcut-header-btn"
            onClick={onOpenShortcuts}
            title={isZh ? "键盘快捷键 (?)" : "Keyboard shortcuts (?)"}
            aria-label={isZh ? "键盘快捷键" : "Keyboard shortcuts"}
          >
            <span>?</span>
          </button>
        ) : null}

        <button
          type="button"
          className="theme-toggle-btn"
          onClick={onToggleTheme}
          title={
            theme === "dark"
              ? isZh
                ? "切换为明亮模式"
                : "Switch to Light Mode"
              : isZh
                ? "切换为暗黑模式"
                : "Switch to Dark Mode"
          }
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          {theme === "dark" ? (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
          <span>{theme === "dark" ? (isZh ? "明亮" : "Light") : isZh ? "暗黑" : "Dark"}</span>
        </button>

        <button
          type="button"
          className="lang-btn"
          onClick={() => changeLanguage(isZh ? "en" : "zh")}
          title={isZh ? "Switch to English" : "切换为中文"}
        >
          {isZh ? "中 / EN" : "EN / 中"}
        </button>
      </div>
    </header>
  );
}
