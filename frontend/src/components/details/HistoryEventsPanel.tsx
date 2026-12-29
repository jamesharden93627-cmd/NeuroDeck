import { useTranslation } from "react-i18next";
import { useHistoryEvents } from "../../hooks/useHistoryEvents";
import type { HistoryEvent, HistoryResourceEvent, TimeRange } from "../../types/dashboard";
import { formatCompact, formatDuration } from "../../utils/format";

interface HistoryEventsPanelProps {
  range: TimeRange;
}

const KIND_META: Record<
  HistoryResourceEvent["kind"],
  { zh: string; en: string; color: string; tone: "cyan" | "pink" | "amber" | "purple" | "blue" }
> = {
  cpu: { zh: "CPU 高负载", en: "High CPU", color: "#0891b2", tone: "cyan" },
  gpu: { zh: "GPU 高负载", en: "High GPU", color: "#db2777", tone: "pink" },
  gpu_temp: { zh: "GPU 高温", en: "High GPU Temp", color: "#d97706", tone: "amber" },
  ram: { zh: "RAM 高占用", en: "High RAM", color: "#7c3aed", tone: "purple" },
  vram: { zh: "VRAM 高占用", en: "High VRAM", color: "#2563eb", tone: "blue" },
};

function formatRangeWindow(fromIso: string, toIso: string, range: TimeRange, locale: string): string {
  try {
    const start = new Date(fromIso);
    const end = new Date(toIso);
    const opts: Intl.DateTimeFormatOptions =
      range === "24H"
        ? { hour: "2-digit", minute: "2-digit", hour12: false }
        : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false };
    const startText = start.toLocaleString(locale, opts);
    const sameDay = start.toDateString() === end.toDateString();
    const endText = end.toLocaleString(
      locale,
      sameDay ? { hour: "2-digit", minute: "2-digit", hour12: false } : opts,
    );
    return `${startText} – ${endText}`;
  } catch {
    return `${fromIso} – ${toIso}`;
  }
}

export function HistoryEventsPanel({ range }: HistoryEventsPanelProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const locale = isZh ? "zh-CN" : "en-US";
  const { data, loading, error } = useHistoryEvents(range, 50);

  const events: HistoryEvent[] = data?.events ?? [];
  const rangeLabel = range === "24H" ? (isZh ? "今日" : "Today") : range;

  return (
    <section className="panel history-events-panel" aria-label={isZh ? "历史区间事件与采样空档" : "History Events and Recording Gaps"}>
      <div className="panel-heading compact-heading">
        <div>
          <h2>{isZh ? "历史异常区间与采样空档" : "History Events & Gaps"}</h2>
          <span className="history-events-sub">
            {isZh
              ? "持续 ≥ 1 分钟的高负载/高温自动合并（间隔 ≤ 3 分钟），并显式区分未采集空档与 0 负载"
              : "Sustained ≥ 1m spikes merged within 3m gaps; recording gaps separated from zero load"}
          </span>
        </div>
        <span className="panel-context">
          {rangeLabel} · {events.length} {isZh ? "条" : "items"}
        </span>
      </div>

      {error ? (
        <div className="history-events-empty">
          {isZh ? "历史事件加载失败，将在下个周期自动重试…" : "Failed to load history events, retrying…"}
        </div>
      ) : loading && !data ? (
        <div className="history-events-empty">
          {isZh ? "正在扫描历史区间事件…" : "Scanning recorded history events…"}
        </div>
      ) : events.length === 0 ? (
        <div className="history-events-empty">
          {isZh
            ? `${rangeLabel} 内未检出持续高负载、高温事件或超过 10 分钟的采样空档。`
            : `No sustained load/thermal excursions or >10m recording gaps detected in ${rangeLabel}.`}
        </div>
      ) : (
        <ul className="history-events-list">
          {events.map((ev, idx) => {
            const windowText = formatRangeWindow(ev.from, ev.to, range, locale);
            const durText = formatDuration(ev.duration_seconds, i18n.resolvedLanguage);

            if (ev.kind === "gap") {
              return (
                <li key={`gap-${ev.from}-${idx}`} className="history-event-row is-gap">
                  <div className="he-left">
                    <span className="he-badge is-gap">
                      {isZh ? "未采集 / 休眠 / 服务未运行" : "No Samples · Sleep / Offline"}
                    </span>
                    <span className="he-window">{windowText}</span>
                  </div>
                  <div className="he-right">
                    <span className="he-duration">
                      {isZh ? `空档 ${durText}` : `Gap ${durText}`}
                    </span>
                  </div>
                </li>
              );
            }

            const meta = KIND_META[ev.kind];
            return (
              <li key={`${ev.kind}-${ev.from}-${idx}`} className="history-event-row">
                <div className="he-left">
                  <span className={`he-badge is-${meta.tone}`}>
                    <i className="he-dot" style={{ backgroundColor: meta.color }} aria-hidden="true" />
                    {isZh ? meta.zh : meta.en}
                  </span>
                  <span className="he-window">{windowText}</span>
                  <span className="he-duration-chip">{durText}</span>
                </div>

                <div className="he-right">
                  <span className="he-peak">
                    <strong>
                      {ev.peak.toFixed(1)}
                      {ev.unit}
                    </strong>
                    <small>
                      {isZh ? `阈值 ≥ ${ev.threshold}${ev.unit}` : `≥ ${ev.threshold}${ev.unit}`}
                    </small>
                  </span>
                  {ev.top ? (
                    <span className="he-top-pill" title={`${ev.top.tokens.toLocaleString()} tokens`}>
                      {isZh ? "主要负载" : "Top"}: <strong>{ev.top.label}</strong> · {formatCompact(ev.top.tokens)}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
