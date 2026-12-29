import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchMcpSettings, updateMcpSettings } from "../../api/dashboard";
import type { McpSettingsResponse } from "../../types/dashboard";

interface McpSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退到隐藏 textarea 拷贝，兼容非 HTTPS 本机回环或受限浏览器。
    }
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function McpSettingsModal({ open, onClose }: McpSettingsModalProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  const [data, setData] = useState<McpSettingsResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"config" | "prompt" | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetchMcpSettings(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setError(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(isZh ? "读取 MCP 配置失败，请确认 NeuroDeck 后端正在运行。" : "Failed to load MCP settings.");
        }
      });
    return () => controller.abort();
  }, [open, isZh]);

  const loading = open && !data && !error;

  if (!open) return null;

  const handleToggle = async () => {
    if (!data || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateMcpSettings(!data.enabled);
      setData(updated);
    } catch {
      setError(isZh ? "保存开关状态失败，请重试。" : "Failed to update MCP access toggle.");
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (kind: "config" | "prompt") => {
    if (!data) return;
    const text = kind === "config" ? data.config_json : data.agent_prompt;
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey((prev) => (prev === kind ? null : prev)), 2200);
    }
  };

  const lastAccessText = data?.last_access_at
    ? new Date(data.last_access_at).toLocaleString(isZh ? "zh-CN" : "en-US")
    : isZh
      ? "尚未被查询"
      : "No calls yet";

  return (
    <div
      className="nd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="nd-modal-card mcp-modal-card">
        <header className="nd-modal-head">
          <div>
            <h2 id="mcp-modal-title">{isZh ? "AI 访问 (只读 MCP)" : "AI Access (Read-only MCP)"}</h2>
            <p className="nd-modal-sub">
              {isZh
                ? "允许本机 AI 客户端经 stdio MCP 只读查询 NeuroDeck 遥测、用量、费用与历史事件。"
                : "Allow local AI clients to query NeuroDeck telemetry, usage, cost, and history events over read-only stdio MCP."}
            </p>
          </div>
          <button
            type="button"
            className="nd-modal-close"
            onClick={onClose}
            aria-label={isZh ? "关闭" : "Close"}
          >
            ✕
          </button>
        </header>

        {error ? <div className="nd-modal-error">{error}</div> : null}

        {loading && !data ? (
          <div className="nd-modal-loading">{isZh ? "正在读取配置…" : "Loading MCP settings…"}</div>
        ) : data ? (
          <div className="nd-modal-body">
            {/* 主开关 + 隐私边界说明 */}
            <div className="mcp-toggle-card">
              <div className="mcp-toggle-copy">
                <strong>{isZh ? "允许本机 AI 客户端访问" : "Allow local AI client access"}</strong>
                <small>
                  {isZh
                    ? "默认关闭 · 仅限本机回环只读查询，不包含 prompt/正文且脱敏用户目录；注意 AI 客户端可能将查询结果发送至其上游模型服务。"
                    : "Off by default · Localhost read-only only; no prompt content and home paths redacted. AI clients may send returned telemetry to their model provider."}
                </small>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={data.enabled}
                disabled={saving}
                className={`mcp-switch ${data.enabled ? "is-on" : ""}`}
                onClick={() => void handleToggle()}
              >
                <span className="mcp-switch-thumb" />
              </button>
            </div>

            {/* 访问状态审计卡片 */}
            <div className="mcp-status-grid">
              <div className="mcp-status-item">
                <span>{isZh ? "当前状态" : "Status"}</span>
                <strong className={data.enabled ? "is-ok" : "is-muted"}>
                  {data.enabled ? (isZh ? "已开启 (只读)" : "Enabled (Read-only)") : isZh ? "已关闭" : "Disabled"}
                </strong>
              </div>
              <div className="mcp-status-item">
                <span>{isZh ? "本次启动调用" : "Calls Since Start"}</span>
                <strong>{data.calls_since_start}</strong>
              </div>
              <div className="mcp-status-item">
                <span>{isZh ? "最近访问时间" : "Last Access"}</span>
                <strong>{lastAccessText}</strong>
              </div>
              <div className="mcp-status-item">
                <span>{isZh ? "最近客户端 / 工具" : "Last Client / Tool"}</span>
                <strong>
                  {data.last_client || data.last_tool
                    ? `${data.last_client ?? "—"} · ${data.last_tool ?? "—"}`
                    : "—"}
                </strong>
              </div>
            </div>

            {/* 一键复制配置 / 交给 AI 自动配置 */}
            <div className="mcp-config-box">
              <div className="mcp-config-head">
                <span>{isZh ? "客户端 MCP 配置（stdio）" : "Client MCP Config (stdio)"}</span>
                <div className="mcp-copy-actions">
                  <button
                    type="button"
                    className="mcp-action-btn"
                    onClick={() => void handleCopy("config")}
                  >
                    {copiedKey === "config"
                      ? isZh ? "已复制配置 ✓" : "Copied Config ✓"
                      : isZh ? "复制配置" : "Copy Config"}
                  </button>
                  <button
                    type="button"
                    className="mcp-action-btn is-primary"
                    onClick={() => void handleCopy("prompt")}
                  >
                    {copiedKey === "prompt"
                      ? isZh ? "已复制指令 ✓" : "Copied Prompt ✓"
                      : isZh ? "交给 AI 配置" : "Copy AI Setup Prompt"}
                  </button>
                </div>
              </div>
              <pre className="mcp-code-block">
                <code>{data.config_json}</code>
              </pre>
            </div>

            {/* 可用只读工具清单 */}
            <div className="mcp-tools-section">
              <div className="mcp-tools-head">
                <span>{isZh ? "提供的只读工具" : "Available Read-only Tools"}</span>
                <small>{data.tools.length} tools</small>
              </div>
              <ul className="mcp-tools-list">
                {data.tools.map((tool) => (
                  <li key={tool.name}>
                    <code>{tool.name}</code>
                    <span>{tool.description}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
