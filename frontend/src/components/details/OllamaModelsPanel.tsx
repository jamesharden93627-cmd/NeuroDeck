import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  fetchLlamaModels,
  fetchOllamaModels,
  loadLlamaModel,
  testLlamaProxy,
  testOllamaProxy,
  unloadLlamaModel,
  unloadOllamaModel,
} from "../../api/dashboard";
import type { OllamaModelsResponse, OllamaProxyStatus, OllamaProxyTestResult } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";

interface OllamaModelsPanelProps {
  proxyStatus: OllamaProxyStatus | null;
  refreshSignal: string;
  provider?: "ollama" | "llama";
}

export function OllamaModelsPanel({ proxyStatus, refreshSignal, provider = "ollama" }: OllamaModelsPanelProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const isLlama = provider === "llama";
  const defaultProxyPort = isLlama ? "11437" : "11435";
  const defaultUpstreamPort = isLlama ? "11436" : "11434";

  const [data, setData] = useState<OllamaModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [unloadingModel, setUnloadingModel] = useState<string | null>(null);
  const [loadingModel, setLoadingModel] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTest, setProxyTest] = useState<OllamaProxyTestResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await (isLlama ? fetchLlamaModels(signal) : fetchOllamaModels(signal));
      if (!signal?.aborted) {
        setData(resp);
        setLoading(false);
      }
    } catch {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [isLlama]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function poll() {
      try {
        const resp = await (isLlama ? fetchLlamaModels(controller.signal) : fetchOllamaModels(controller.signal));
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
  }, [refreshSignal, isLlama]);

  const handleUnload = async (modelName: string) => {
    setUnloadingModel(modelName);
    setActionMsg(null);
    try {
      const res = await (isLlama ? unloadLlamaModel(modelName) : unloadOllamaModel(modelName));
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

  const handleLoad = async (modelName: string) => {
    setLoadingModel(modelName);
    setActionMsg(null);
    try {
      const res = await loadLlamaModel(modelName);
      if (res.ok) {
        setActionMsg({
          tone: "ok",
          text: isZh ? `已加载 ${modelName} 到显存` : `Loaded ${modelName} into VRAM`,
        });
        await loadModels();
      } else {
        setActionMsg({
          tone: "err",
          text: res.detail || (isZh ? "加载失败" : "Load failed"),
        });
      }
    } catch {
      setActionMsg({ tone: "err", text: isZh ? "加载请求异常或超时" : "Load request failed" });
    } finally {
      setLoadingModel(null);
    }
  };

  const handleProxyTest = async () => {
    setTestingProxy(true);
    try {
      const res = await (isLlama ? testLlamaProxy() : testOllamaProxy());
      setProxyTest(res);
    } catch {
      setProxyTest({
        ok: false,
        backend: isLlama ? "llamacpp" : "ollama",
        proxy_ok: false,
        upstream_ok: false,
        latency_ms: 0,
        ollama_version: null,
        proxy_url: proxyStatus?.proxy_url || `http://127.0.0.1:${defaultProxyPort}`,
        lan_url: proxyStatus?.lan_url || null,
        upstream_url: proxyStatus?.upstream_url || `http://127.0.0.1:${defaultUpstreamPort}`,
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
  const isLlamaCpp = isLlama;
  const engineLabel = isLlamaCpp ? "llama.cpp" : "Ollama";
  const lanUrl = proxyTest?.lan_url || proxyStatus?.lan_url || null;
  const localCmd = isLlamaCpp
    ? `http://127.0.0.1:${defaultProxyPort}/v1`
    : `$env:OLLAMA_HOST = "http://127.0.0.1:${defaultProxyPort}"`;
  const lanCmd = lanUrl
    ? isLlamaCpp
      ? `${lanUrl}/v1`
      : `$env:OLLAMA_HOST = "${lanUrl}"`
    : null;

  return (
    <section className="panel ollama-models-panel" aria-label={isZh ? "本地模型与代理诊断" : "Local Models & Proxy Diagnostics"}>
      <div className="ollama-models-head">
        <div>
          <h2>{isZh ? "本地模型清单与显存管理" : "Local Models & VRAM Control"}</h2>
          <span>
            {data?.online
              ? isZh
                ? `${engineLabel}${data.router_mode ? " Router" : ""} · 共 ${models.length} 个模型（${data.total_size_gb.toFixed(1)} GB）· 当前驻留 ${data.loaded_count} 个${data.loaded_vram_gb > 0 ? `（${data.loaded_vram_gb.toFixed(1)} GB）` : ""}`
                : `${engineLabel}${data.router_mode ? " Router" : ""} · ${models.length} models (${data.total_size_gb.toFixed(1)} GB) · ${data.loaded_count} resident${data.loaded_vram_gb > 0 ? ` (${data.loaded_vram_gb.toFixed(1)} GB)` : ""}`
              : isZh
                ? `等待连接本机 ${engineLabel} 服务`
                : `Awaiting local ${engineLabel} service`}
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
                ? `一键代理探活 (:${defaultProxyPort})`
                : `Test Proxy (:${defaultProxyPort})`}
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
              {proxyTest.ollama_version
                ? `${proxyTest.backend === "llamacpp" ? "llama.cpp" : "Ollama"} ${proxyTest.backend === "llamacpp" ? "" : "v"}${proxyTest.ollama_version} · `
                : ""}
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
        <div className="ollama-requests-empty">{isZh ? `${engineLabel} 服务未响应，无法读取模型清单。` : `${engineLabel} service unreachable.`}</div>
      ) : models.length === 0 ? (
        <div className="ollama-requests-empty">{isZh ? `本机尚未配置任何 ${engineLabel} 模型。` : `No local ${engineLabel} models found.`}</div>
      ) : (
        <div className="ollama-models-grid">
          {models.map((m) => {
            const isUnloading = unloadingModel === m.name;
            const isLoading = loadingModel === m.name || Boolean(m.loading);
            const canUnload = m.can_unload ?? data.can_unload ?? true;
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
                          {isZh
                            ? m.size_vram_gb > 0
                              ? `显存常驻 ${m.size_vram_gb.toFixed(1)}G`
                              : "已加载"
                            : m.size_vram_gb > 0
                              ? `VRAM ${m.size_vram_gb.toFixed(1)}G`
                              : "Loaded"}
                        </span>
                      ) : isLoading ? (
                        <span className="omc-badge">{isZh ? "加载中…" : "Loading…"}</span>
                      ) : null}
                      {m.parameter_size ? <span className="omc-badge">{m.parameter_size}</span> : null}
                      {m.quantization_level ? <span className="omc-badge">{m.quantization_level}</span> : null}
                    </div>
                  </div>

                  {m.loaded && canUnload ? (
                    <button
                      type="button"
                      className="omc-unload-btn"
                      onClick={() => void handleUnload(m.name)}
                      disabled={isUnloading}
                    >
                      {isUnloading ? (isZh ? "卸载中…" : "Unloading…") : isZh ? "卸载显存" : "Unload VRAM"}
                    </button>
                  ) : !m.loaded && data.router_mode ? (
                    <button
                      type="button"
                      className="ollama-action-btn"
                      onClick={() => void handleLoad(m.name)}
                      disabled={isLoading || loadingModel !== null}
                    >
                      {isLoading ? (isZh ? "加载中…" : "Loading…") : isZh ? "加载模型" : "Load"}
                    </button>
                  ) : null}
                </div>

                <div className="omc-meta">
                  {m.size_gb > 0 ? (
                    <span>
                      {isZh ? "磁盘" : "Disk"}: <strong>{m.size_gb.toFixed(1)} GB</strong>
                    </span>
                  ) : null}
                  {m.family ? (
                    <span>
                      {isZh ? "架构" : "Family"}: <strong>{m.family}</strong>
                    </span>
                  ) : null}
                  {m.context_length > 0 ? (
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
