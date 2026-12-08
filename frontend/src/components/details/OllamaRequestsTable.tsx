import { useTranslation } from "react-i18next";
import type { DashboardView, OllamaRequestRecord } from "../../types/dashboard";
import { formatCompact, formatTime } from "../../utils/format";

interface OllamaRequestsTableProps {
  requests: OllamaRequestRecord[];
  loading: boolean;
  error: boolean;
  onNavigate?: (view: DashboardView) => void;
}

function statusMeta(status: string, isZh: boolean): { label: string; tone: "ok" | "warn" | "err" } {
  const s = status.toLowerCase();
  if (s === "completed") return { label: isZh ? "完成" : "OK", tone: "ok" };
  if (s === "failed") return { label: isZh ? "失败" : "FAIL", tone: "err" };
  if (s === "cancelled") return { label: isZh ? "取消" : "CANCEL", tone: "warn" };
  if (s === "incomplete") return { label: isZh ? "未完" : "PARTIAL", tone: "warn" };
  if (s === "unmetered") return { label: isZh ? "无用量" : "UNMETERED", tone: "warn" };
  return { label: status.toUpperCase(), tone: "warn" };
}

export function OllamaRequestsTable({
  requests,
  loading,
  error,
  onNavigate,
}: OllamaRequestsTableProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  return (
    <section className="panel ollama-requests-panel" aria-label={isZh ? "最近代理请求" : "Recent Proxy Requests"}>
      <div className="ollama-requests-head">
        <div>
          <h2>{isZh ? "最近代理请求流" : "Recent Proxy Requests"}</h2>
          <span>{isZh ? "经由 :11435 代理捕获的匿名请求明细" : "Anonymous requests captured via :11435 proxy"}</span>
        </div>
        {onNavigate ? (
          <button type="button" className="ollama-ops-link" onClick={() => onNavigate("operations")}>
            {isZh ? "全部运营明细 →" : "Full Operations →"}
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="ollama-requests-empty">{isZh ? "代理请求列表加载失败，正在自动重试…" : "Failed to load proxy requests, retrying…"}</div>
      ) : loading && requests.length === 0 ? (
        <div className="ollama-requests-empty">{isZh ? "正在加载代理请求…" : "Loading proxy requests…"}</div>
      ) : requests.length === 0 ? (
        <div className="ollama-requests-empty">
          {isZh
            ? "暂无代理请求记录。将客户端 OLLAMA_HOST 指向 :11435 后即可自动记录。"
            : "No proxy requests yet. Point OLLAMA_HOST to :11435 to start metering."}
        </div>
      ) : (
        <div className="ollama-requests-scroll">
          <table>
            <thead>
              <tr>
                <th>{isZh ? "时间" : "Time"}</th>
                <th>{isZh ? "模型" : "Model"}</th>
                <th>{isZh ? "输入 / 输出" : "In / Out"}</th>
                <th>{isZh ? "速度" : "Speed"}</th>
                <th>{isZh ? "状态" : "Status"}</th>
              </tr>
            </thead>
            <tbody>
              {requests.slice(0, 12).map((req) => {
                const st = statusMeta(req.status, isZh);
                const inTok = req.prompt_tokens !== null ? formatCompact(req.prompt_tokens) : "—";
                const outTok = req.completion_tokens !== null ? formatCompact(req.completion_tokens) : "—";
                const spd =
                  req.tokens_per_second !== null && req.tokens_per_second > 0
                    ? `${req.tokens_per_second.toFixed(1)} T/s`
                    : "—";
                return (
                  <tr key={req.request_id || `${req.timestamp}-${req.model}`}>
                    <td className="mono-cell">{formatTime(req.timestamp)}</td>
                    <td className="model-cell" title={`${req.model} (${req.endpoint})`}>
                      <span>{req.model || "—"}</span>
                      <small>{req.endpoint}</small>
                    </td>
                    <td className="mono-cell">
                      {inTok} <span className="token-sep">/</span> {outTok}
                    </td>
                    <td className="mono-cell speed-cell">{spd}</td>
                    <td>
                      <span className={`req-status-pill is-${st.tone}`} title={req.error_type ?? req.status}>
                        {st.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
