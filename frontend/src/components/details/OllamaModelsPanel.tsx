import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchOllamaModels, testOllamaProxy, unloadOllamaModel } from "../../api/dashboard";
import type { OllamaModelsResponse, OllamaProxyStatus, OllamaProxyTestResult } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";

interface OllamaModelsPanelProps {
  proxyStatus: OllamaProxyStatus | null;
  refreshSignal: string;
}

export function OllamaModelsPanel({ proxyStatus, refreshSignal }: OllamaModelsPanelProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  const [data, setData] = useState<OllamaModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [unloadingModel, setUnloadingModel] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTest, setProxyTest] = useState<OllamaProxyTestResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await fetchOllamaModels(signal);
      if (!signal?.aborted) {
        setData(resp);
        setLoading(false);
      }
    } catch {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function poll() {
      try {
        const resp = await fetchOllamaModels(controller.signal);
        if (!controller.signal.aborted) {
          setData(resp);
          setLoading(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(() => void poll(), 12_000);
        }
      }
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refreshSignal]);

  const handleUnload = async (modelName: string) => {
    setUnloadingModel(modelName);
    setActionMsg(null);
    try {
      const res = await unloadOllamaModel(modelName);
      if (res.ok) {
        setActionMsg({
          tone: "ok",
          text: isZh ? `已卸载 ${modelName}，显存已释放` : `Unloaded ${modelName}, VRAM released`,
        });
        await loadModels();
      } else {
        setActionMsg({
          tone: "err",
          text: res.detail || (isZh ? "卸载失败" : "Unload failed"),
        });
      }
    } catch {
      setActionMsg({ tone: "err", text: isZh ? "卸载请求异常" : "Unload request failed" });
    } finally {
      setUnloadingModel(null);
    }
  };

  const handleProxyTest = async () => {
    setTestingProxy(true);
    try {
      const res = await testOllamaProxy();
      setProxyTest(res);
    } catch {
      setProxyTest({
        ok: false,
        proxy_ok: false,
        upstream_ok: false,
        latency_ms: 0,
        ollama_version: null,
        proxy_url: proxyStatus?.proxy_url || "http://127.0.0.1:11435",
        lan_url: proxyStatus?.lan_url || null,
        upstream_url: proxyStatus?.upstream_url || "http://127.0.0.1:11434",
        detail: isZh ? "请求超时或服务离线" : "Request failed",
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const models = data?.models ?? [];
  const lanUrl = proxyTest?.lan_url || proxyStatus?.lan_url || null;
  const localCmd = `$env:OLLAMA_HOST = "http://127.0.0.1:11435"`;
  const lanCmd = lanUrl ? `$env:OLLAMA_HOST = "${lanUrl}"` : null;

  return (
    <section className="panel ollama-models-panel" aria-label={isZh ? "本地模型与代理诊断" : "Local Models & Proxy Diagnostics"}>
      <div className="ollama-models-head">
        <div>
          <h2>{isZh ? "本地模型清单与显存管理" : "Local Models & VRAM Control"}</h2>
          <span>
            {data?.online
              ? isZh
                ? `共 ${models.length} 个已下载模型（${data.total_size_gb.toFixed(1)} GB）· 当前驻留 ${data.loaded_count} 个（${data.loaded_vram_gb.toFixed(1)} GB VRAM）`
                : `${models.length} installed (${data.total_size_gb.toFixed(1)} GB) · ${data.loaded_count} resident (${data.loaded_vram_gb.toFixed(1)} GB VRAM)`
              : isZh
                ? "等待连接本机 Ollama 服务"
                : "Awaiting local Ollama service"}
          </span>
        </div>

        <div className="ollama-models-actions">
          <button
            type="button"
            className="ollama-action-btn is-primary"
            onClick={() => void handleProxyTest()}
            disabled={testingProxy}
          >
            {testingProxy
              ? isZh
                ? "探活检测中…"
                : "Testing…"
              : isZh
                ? "一键代理探活 (:11435)"
                : "Test Proxy (:11435)"}
          </button>
          <button
            type="button"
            className="ollama-action-btn"
            onClick={() => void loadModels()}
          >
            {isZh ? "刷新模型" : "Refresh"}
          </button>
        </div>
      </div>

      {/* 代理探活结果 + 快捷复制接入命令 */}
      {proxyTest ? (
        <div className={`proxy-test-banner ${proxyTest.ok ? "is-ok" : "is-err"}`}>
          <div className="proxy-test-status">
            <strong>
              {proxyTest.ok
                ? isZh
                  ? `代理链路正常 · ${proxyTest.latency_ms} ms`
                  : `Proxy Healthy · ${proxyTest.latency_ms} ms`
                : isZh
                  ? `代理检测异常 (${proxyTest.detail || "OFFLINE"})`
                  : `Proxy Check Failed (${proxyTest.detail || "OFFLINE"})`}
            </strong>
            <span>
              {proxyTest.ollama_version ? `Ollama v${proxyTest.ollama_version} · ` : ""}
              {proxyTest.proxy_url} → {proxyTest.upstream_url}
              {lanUrl ? ` · LAN: ${lanUrl}` : ""}
            </span>
          </div>
          <div className="proxy-test-copies">
            <button type="button" className="cockpit-copy-btn" onClick={() => void handleCopy("local", localCmd)}>
              {copiedKey === "local" ? (isZh ? "已复制本机" : "Copied") : isZh ? "复制本机命令" : "Copy Local"}
            </button>
            {lanCmd ? (
              <button type="button" className="cockpit-copy-btn" onClick={() => void handleCopy("lan", lanCmd)}>
                {copiedKey === "lan" ? (isZh ? "已复制局域网" : "Copied") : isZh ? "复制局域网命令" : "Copy LAN"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {actionMsg ? (
        <div className={`ollama-action-toast is-${actionMsg.tone}`} role="status">
          {actionMsg.text}
        </div>
      ) : null}

      {loading && !data ? (
        <div className="ollama-requests-empty">{isZh ? "正在读取本机模型清单…" : "Loading local models…"}</div>
      ) : !data?.online ? (
        <div className="ollama-requests-empty">{isZh ? "Ollama 服务未响应，无法读取模型清单。" : "Ollama service unreachable."}</div>
      ) : models.length === 0 ? (
        <div className="ollama-requests-empty">{isZh ? "本机尚未下载任何 Ollama 模型。" : "No local Ollama models installed."}</div>
      ) : (
        <div className="ollama-models-grid">
          {models.map((m) => {
            const isBusy = unloadingModel === m.name;
            return (
              <article className={`ollama-model-card${m.loaded ? " is-loaded" : ""}`} key={m.name}>
                <div className="omc-top">
                  <div className="omc-title-wrap">
                    <span className="omc-name" title={m.name}>
                      {m.name}
                    </span>
                    <div className="omc-badges">
                      {m.loaded ? (
                        <span className="omc-badge is-resident">
                          <i />
                          {isZh ? `显存常驻 ${m.size_vram_gb.toFixed(1)}G` : `VRAM ${m.size_vram_gb.toFixed(1)}G`}
                        </span>
                      ) : null}
                      {m.parameter_size ? <span className="omc-badge">{m.parameter_size}</span> : null}
                      {m.quantization_level ? <span className="omc-badge">{m.quantization_level}</span> : null}
                    </div>
                  </div>

                  {m.loaded ? (
                    <button
                      type="button"
                      className="omc-unload-btn"
                      onClick={() => void handleUnload(m.name)}
                      disabled={isBusy}
                    >
                      {isBusy ? (isZh ? "卸载中…" : "Unloading…") : isZh ? "卸载显存" : "Unload VRAM"}
                    </button>
                  ) : null}
                </div>

                <div className="omc-meta">
                  <span>
                    {isZh ? "磁盘" : "Disk"}: <strong>{m.size_gb.toFixed(1)} GB</strong>
                  </span>
                  {m.family ? (
                    <span>
                      {isZh ? "架构" : "Family"}: <strong>{m.family}</strong>
                    </span>
                  ) : null}
                  {m.loaded && m.context_length > 0 ? (
                    <span>
                      {isZh ? "上下文" : "Ctx"}: <strong>{formatCompact(m.context_length)}</strong>
                    </span>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
