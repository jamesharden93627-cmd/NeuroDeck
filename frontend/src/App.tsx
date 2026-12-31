import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { McpSettingsModal } from "./components/common/McpSettingsModal";
import { ShortcutsModal } from "./components/common/ShortcutsModal";
import { AntigravityDetail, ClaudeCodeDetail, CodexDetail, HardwareDetail, LlamaDetail, OllamaDetail, OpenCodeDetail } from "./components/details/DetailViews";
import { HudView } from "./components/hud/HudView";
import { OperationsView } from "./components/operations/OperationsView";
import { VitalsHeader } from "./components/vitals/VitalsHeader";
import { VitalsOverview } from "./components/vitals/VitalsOverview";
import { useDashboard } from "./hooks/useDashboard";
import { useShortcuts } from "./hooks/useShortcuts";
import { useTheme } from "./hooks/useTheme";
import type { DashboardView, TimeRange } from "./types/dashboard";

export function App() {
  const { t } = useTranslation();
  const [range, setRange] = useState<TimeRange>("24H");
  const [view, setView] = useState<DashboardView>("overview");
  const [hudMode, setHudMode] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const {
    snapshot,
    connection,
    history,
    hardwareLive,
    historyLoading,
    historyError,
    tokenActivity,
    activityLoading,
    activityError,
  } = useDashboard(range);

  const handleToggleShortcuts = useCallback(() => {
    setShortcutsOpen((prev) => !prev);
  }, []);

  const handleEscape = useCallback(() => {
    if (shortcutsOpen) {
      setShortcutsOpen(false);
    } else if (mcpOpen) {
      setMcpOpen(false);
    }
  }, [shortcutsOpen, mcpOpen]);

  useShortcuts({
    currentView: view,
    hudMode,
    onNavigate: setView,
    onToggleHelp: handleToggleShortcuts,
    onEscape: handleEscape,
  });

  const detailProps = { snapshot, history, hardwareLive, tokenActivity, range, historyLoading, activityLoading, onNavigate: setView };

  if (hudMode) {
    return (
      <div className="vitals-app is-hud">
        <HudView
          snapshot={snapshot}
          history={history}
          range={range}
          connection={connection}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRangeChange={setRange}
          onExit={() => setHudMode(false)}
        />
      </div>
    );
  }

  return (
    <div className="vitals-app">
      <VitalsHeader
        currentView={view}
        connection={connection}
        range={range}
        theme={theme}
        onToggleTheme={toggleTheme}
        onNavigate={setView}
        onRangeChange={setRange}
        onEnterHud={() => setHudMode(true)}
        onOpenMcp={() => setMcpOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <main className="vitals-main">
        {historyError ? <div className="data-warning" role="status">{t("common.historyError")}</div> : null}
        {activityError ? <div className="data-warning" role="status">{t("common.activityError")}</div> : null}
        {connection === "offline" ? (
          <div className="data-warning" role="status">
            {t(snapshot.mode === "waiting" ? "common.awaitingData" : "common.staleData")}
          </div>
        ) : null}

        {snapshot.mode === "waiting" && view !== "operations" ? (
          <div className="detail-center" role="status">{t("common.awaitingData")}</div>
        ) : view === "overview" ? (
          <div key="overview" className="vitals-view-anim">
            <VitalsOverview
              snapshot={snapshot}
              range={range}
              history={history}
              hardwareLive={hardwareLive}
              tokenActivity={tokenActivity}
              onNavigate={setView}
            />
          </div>
        ) : view === "operations" ? (
          <div key="operations" className="vitals-subview-wrapper vitals-view-anim">
            <OperationsView key={range} range={range} onNavigate={setView} />
          </div>
        ) : (
          <div key={view} className={`detail-center detail-center-${view} vitals-subview-wrapper vitals-view-anim`}>
            {view === "ollama" ? <OllamaDetail {...detailProps} /> : null}
            {view === "llama" ? <LlamaDetail {...detailProps} /> : null}
            {view === "codex" ? <CodexDetail {...detailProps} /> : null}
            {view === "antigravity" ? <AntigravityDetail {...detailProps} /> : null}
            {view === "claude_code" ? <ClaudeCodeDetail {...detailProps} /> : null}
            {view === "opencode" ? <OpenCodeDetail {...detailProps} /> : null}
            {view === "hardware" ? <HardwareDetail {...detailProps} /> : null}
          </div>
        )}
      </main>

      <McpSettingsModal open={mcpOpen} onClose={() => setMcpOpen(false)} />
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
