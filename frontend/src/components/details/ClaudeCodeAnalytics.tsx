import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useClaudeCodeAnalytics } from "../../hooks/useClaudeCodeAnalytics";
import { useHoverFreeze } from "../../hooks/useHoverFreeze";
import type { TimeRange } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";
import { CodexInsights } from "./CodexInsights";

const getSessionKey = (s: { session_id: string }) => s.session_id;

interface ClaudeCodeAnalyticsProps {
  range: TimeRange;
  provider?: "claude_code" | "opencode";
}

/** 功能：展示 Claude Code / OpenCode 账本（含云端 vs 本地模型拆分、项目与会话排行）。 */
export function ClaudeCodeAnalytics({ range, provider = "claude_code" }: ClaudeCodeAnalyticsProps) {
  const { t, i18n } = useTranslation();
  const { data, loading, error } = useClaudeCodeAnalytics(range, provider);
  const sessionFreeze = useHoverFreeze((data?.sessions ?? []).slice(0, 10), getSessionKey);
  const isOpenCode = provider === "opencode";
  const brandName = isOpenCode ? "OpenCode" : "Claude Code";
  const localEngineName = isOpenCode ? "llama.cpp / Ollama" : "Ollama";
  const locale = i18n.resolvedLanguage?.startsWith("zh") ? "zh-CN" : "en-US";
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const dateTimeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale],
  );
  const rangeLabel = range === "24H" ? t("common.today") : range;

  const cloud = data?.runtime_split?.cloud;
  const local = data?.runtime_split?.local;

  return (
    <section className="panel codex-ledger-panel" aria-labelledby="cc-ledger-title">
      <div className="panel-heading codex-ledger-heading">
        <div>
          <h2 id="cc-ledger-title">
            {isZh ? `${brandName} 用量下钻账本（云端 + 本地模型）` : `${brandName} Usage Breakdown (Cloud + Local)`}
          </h2>
          <p>
            {isZh
              ? `${rangeLabel} · 统一追踪 ${brandName} 云端 API 与本地 ${localEngineName} 模型的消耗分布。`
              : `${rangeLabel} · Unified breakdown across cloud APIs and local ${localEngineName} models.`}
          </p>
        </div>
        <span className="panel-context">
          {loading && !data ? t("common.syncing") : error ? t("common.stale") : data ? `SNAPSHOT #${data.snapshot_id}` : "LOCAL LEDGER"}
        </span>
      </div>

      {!data ? (
        <div className="ledger-empty" role="status">
          {error ? (isZh ? `${brandName} 账本分析暂不可用` : `${brandName} analytics unavailable`) : t("common.syncing")}
        </div>
      ) : (
        <>
          {data.summary ? (
            <dl className="ledger-summary" aria-label="Claude Code Ledger Summary">
              <div>
                <dt>{isZh ? "全量吞吐" : "Total Tokens"}</dt>
                <dd title={data.summary.total_tokens.toLocaleString(locale)}>
                  {formatCompact(data.summary.total_tokens)}
                </dd>
              </div>
              <div>
                <dt>{isZh ? "活跃会话" : "Sessions"}</dt>
                <dd>{data.summary.sessions}</dd>
              </div>
              <div>
                <dt>{isZh ? "工作区项目" : "Workspaces"}</dt>
                <dd>{data.summary.workspaces}</dd>
              </div>
              <div>
                <dt>{isZh ? "涉及模型" : "Models"}</dt>
                <dd>{data.summary.models}</dd>
              </div>
              <div>
                <dt>{isZh ? "响应次数" : "Responses"}</dt>
                <dd>{data.summary.completions}</dd>
              </div>
              <div>
                <dt>{isZh ? "上下文缓存率" : "Cache Ratio"}</dt>
                <dd>{data.summary.cache_ratio.toFixed(0)}%</dd>
              </div>
            </dl>
          ) : null}

          {/* 云端 vs 本地模型比例条 */}
          {cloud && local ? (
            <div className="cc-runtime-split">
              <div className="cc-runtime-head">
                <span className="cc-rt-pill is-cloud">
                  <i />
                  {isZh ? "云端模型" : "Cloud"}: <strong>{formatCompact(cloud.total_tokens)}</strong> ({cloud.share_percent.toFixed(1)}% · {cloud.completions} {isZh ? "次" : "calls"})
                </span>
                <span className="cc-rt-pill is-local">
                  <i />
                  {isZh ? `本地模型 (${localEngineName})` : `Local (${localEngineName})`}: <strong>{formatCompact(local.total_tokens)}</strong> ({local.share_percent.toFixed(1)}% · {local.completions} {isZh ? "次" : "calls"})
                </span>
              </div>
              <div className="cc-runtime-track">
                <div className="cc-runtime-seg is-cloud" style={{ width: `${cloud.share_percent}%` }} />
                <div className="cc-runtime-seg is-local" style={{ width: `${local.share_percent}%` }} />
              </div>
            </div>
          ) : null}

          <CodexInsights
            data={data}
            cacheMode="separate"
            showReasoning={true}
            accentRgb="244, 63, 94"
            idPrefix="claude-code"
          />

          <div className="codex-ledger-grid">
            <article className="codex-ledger-subpanel">
              <div className="ledger-subhead">
                <h3>{isZh ? "按模型分布" : "By Model"}</h3>
                <span>{data.models.length}</span>
              </div>
              {data.models.length ? (
                <ul className="ledger-rank-list">
                  {data.models.slice(0, 8).map((item, idx) => (
                    <li className="ledger-rank-row" key={item.model}>
                      <div className="ledger-rank-heading">
                        <span>{String(idx + 1).padStart(2, "0")}</span>
                        <strong title={item.model}>
                          {item.model}
                          <em className={`cc-inline-tag is-${item.runtime_kind ?? "cloud"}`}>
                            {item.runtime_kind === "local" ? (isZh ? "本地" : "LOCAL") : isZh ? "云端" : "CLOUD"}
                          </em>
                        </strong>
                        <b title={item.total_tokens.toLocaleString()}>{formatCompact(item.total_tokens)}</b>
                      </div>
                      <div className="ledger-rank-track" aria-hidden="true">
                        <span
                          style={{
                            width: `${Math.max(1.5, Math.min(100, item.share_percent))}%`,
                            background: item.runtime_kind === "local" ? "var(--v-cyan)" : "var(--v-coral)",
                          }}
                        />
                      </div>
                      <small>
                        {item.share_percent.toFixed(1)}% · {item.completions} {isZh ? "次回复" : "turns"} · {isZh ? "输入" : "In"} {formatCompact(item.input_tokens)} · {isZh ? "输出" : "Out"} {formatCompact(item.output_tokens)}
                      </small>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ledger-empty">{isZh ? "所选时间范围内暂无 Claude Code 记录" : "No Claude Code usage in selected range"}</div>
              )}
            </article>

            <article className="codex-ledger-subpanel">
              <div className="ledger-subhead">
                <h3>{isZh ? "按工作区项目" : "By Workspace"}</h3>
                <span>{data.workspaces.length}</span>
              </div>
              {data.workspaces.length ? (
                <ul className="ledger-rank-list">
                  {data.workspaces.slice(0, 8).map((item, idx) => (
                    <li className="ledger-rank-row" key={item.workspace_id}>
                      <div className="ledger-rank-heading">
                        <span>{String(idx + 1).padStart(2, "0")}</span>
                        <strong title={item.workspace}>{item.workspace}</strong>
                        <b title={item.total_tokens.toLocaleString()}>{formatCompact(item.total_tokens)}</b>
                      </div>
                      <div className="ledger-rank-track" aria-hidden="true">
                        <span
                          style={{
                            width: `${Math.max(1.5, Math.min(100, item.share_percent))}%`,
                            background: "var(--v-coral)",
                          }}
                        />
                      </div>
                      <small>
                        {item.share_percent.toFixed(1)}% · {item.sessions} {isZh ? "个会话" : "sessions"} · {item.completions} {isZh ? "次回复" : "turns"}
                      </small>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ledger-empty">{isZh ? "暂无工作区记录" : "No workspace records"}</div>
              )}
            </article>
          </div>

          {sessionFreeze.rows.length ? (
            <article className="codex-ledger-subpanel" style={{ marginTop: "12px" }}>
              <div className="ledger-subhead">
                <h3>{isZh ? "近期高消耗会话" : "Top Sessions"}</h3>
                <div className="live-table-meta">
                  {sessionFreeze.pendingCount > 0 ? (
                    <button type="button" className="freeze-pending-pill" onClick={sessionFreeze.flush}>
                      {isZh ? `+${sessionFreeze.pendingCount} 新会话` : `+${sessionFreeze.pendingCount} new`}
                    </button>
                  ) : sessionFreeze.frozen ? (
                    <span className="freeze-status-pill">{isZh ? "已冻结行序" : "Frozen"}</span>
                  ) : null}
                  <span>{data.sessions.length}</span>
                </div>
              </div>
              <div className="ollama-requests-scroll" {...sessionFreeze.containerProps}>
                <table>
                  <thead>
                    <tr>
                      <th>{isZh ? "会话" : "Session"}</th>
                      <th>{isZh ? "模型" : "Model"}</th>
                      <th>{isZh ? "工作区" : "Workspace"}</th>
                      <th>{isZh ? "输入 / 输出" : "In / Out"}</th>
                      <th>{isZh ? "合计" : "Total"}</th>
                      <th>{isZh ? "最近活跃" : "Last Active"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessionFreeze.rows.map((s) => (
                      <tr key={s.session_id}>
                        <td className="mono-cell">{s.session}</td>
                        <td className="mono-cell">
                          {s.model}
                          <em className={`cc-inline-tag is-${s.runtime_kind ?? "cloud"}`}>
                            {s.runtime_kind === "local" ? (isZh ? "本地" : "LOCAL") : isZh ? "云端" : "CLOUD"}
                          </em>
                        </td>
                        <td>{s.workspace}</td>
                        <td className="mono-cell">
                          {formatCompact(s.input_tokens)} / {formatCompact(s.output_tokens)}
                        </td>
                        <td className="mono-cell">
                          <strong>{formatCompact(s.total_tokens)}</strong>
                        </td>
                        <td className="mono-cell">{dateTimeFormatter.format(new Date(s.last_active))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          ) : null}
        </>
      )}
    </section>
  );
}
