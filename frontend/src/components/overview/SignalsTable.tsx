import { useTranslation } from "react-i18next";
import { useHoverFreeze } from "../../hooks/useHoverFreeze";
import type { SignalEvent } from "../../types/dashboard";
import { formatTime } from "../../utils/format";

interface SignalsTableProps {
  signals: SignalEvent[];
}

const signalEventKeys: Record<string, string> = {
  "TOKEN UPDATE": "signals.events.tokenUpdate",
  "INFERENCE COMPLETE": "signals.events.inferenceComplete",
  "MODEL LOADED": "signals.events.modelLoaded",
  "HIGH UTILIZATION": "signals.events.highUtilization",
  "THERMAL STABLE": "signals.events.thermalStable",
  "COLLECTORS READY": "signals.events.collectorsReady",
  "REQUEST COMPLETE": "signals.events.requestComplete",
};

const getSignalKey = (signal: SignalEvent) =>
  `${signal.timestamp}|${signal.source}|${signal.event}|${signal.detail}`;

export function SignalsTable({ signals }: SignalsTableProps) {
  const { t, i18n } = useTranslation();
  const isChinese = i18n.resolvedLanguage?.startsWith("zh");
  const { rows, frozen, pendingCount, flush, containerProps } = useHoverFreeze(signals, getSignalKey);

  // 处理：只翻译可识别的系统事件与单位，模型名和原始诊断内容保持不变。
  const translateEvent = (event: string) => signalEventKeys[event] ? t(signalEventKeys[event]) : event;
  const translateDetail = (detail: string) => isChinese
    ? detail.replace(/\btokens?\b/gi, "Token").replace(/\bsources active\b/gi, "个数据源活跃")
    : detail;

  return (
    <section className="panel signals-panel">
      <div className="panel-heading compact-heading">
        <h2>{t("signals.title")}</h2>
        <div className="live-table-meta">
          {pendingCount > 0 ? (
            <button type="button" className="freeze-pending-pill" onClick={flush}>
              {isChinese ? `+${pendingCount} 条新记录 · 点击刷新` : `+${pendingCount} new · refresh`}
            </button>
          ) : frozen ? (
            <span className="freeze-status-pill" title={isChinese ? "悬停或按住 Ctrl 时冻结排序，移开自动恢复" : "Order frozen on hover / Ctrl"}>
              {isChinese ? "已冻结行序" : "Order frozen"}
            </span>
          ) : null}
          <span className="panel-context">{t("signals.autoScan")}</span>
        </div>
      </div>
      <div className="signals-scroll" {...containerProps}>
        <table>
          <thead><tr><th>{t("signals.time")}</th><th>{t("signals.source")}</th><th>{t("signals.event")}</th><th>{t("signals.details")}</th></tr></thead>
          <tbody>
            {rows.length ? rows.map((signal, index) => (
              <tr key={`${getSignalKey(signal)}-${index}`}>
                <td><span className={`signal-dot tone-${signal.severity}`} />{formatTime(signal.timestamp)}</td>
                <td>{signal.source}</td><td>{translateEvent(signal.event)}</td><td>{translateDetail(signal.detail)}</td>
              </tr>
            )) : (
              <tr><td colSpan={4} className="empty-row">{t("signals.empty")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
