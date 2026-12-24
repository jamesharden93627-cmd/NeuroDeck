import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchLlamaSlots } from "../../api/dashboard";
import type { LlamaSlotsResponse } from "../../types/dashboard";
import { formatCompact } from "../../utils/format";

interface LlamaSlotsPanelProps {
  refreshSignal: string;
}

export function LlamaSlotsPanel({ refreshSignal }: LlamaSlotsPanelProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const [data, setData] = useState<LlamaSlotsResponse | null>(null);
  const [showIdleSlots, setShowIdleSlots] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    async function poll() {
      try {
        const resp = await fetchLlamaSlots(controller.signal);
        if (!controller.signal.aborted) {
          setData(resp);
        }
      } catch {
        // ignore transient poll errors
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(() => void poll(), 2_500);
        }
      }
    }

    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refreshSignal]);

  const slots = data?.slots ?? [];
  const activeOrWarm = slots.filter((s) => s.is_processing || s.n_prompt_tokens > 0);
  const idleEmpty = slots.filter((s) => !s.is_processing && s.n_prompt_tokens === 0);
  const visibleSlots = showIdleSlots ? slots : (activeOrWarm.length > 0 ? activeOrWarm : slots.slice(0, 1));

  return (
    <section className="panel ollama-models-panel" aria-label={isZh ? "llama.cpp 并发槽位与 KV Cache" : "llama.cpp Slots & KV Cache"}>
      <div className="ollama-models-head">
        <div>
          <h2>{isZh ? "并发槽位与 KV Cache 监控" : "Concurrent Slots & KV Cache"}</h2>
          <span>
            {data?.online && data.model
              ? isZh
                ? `当前模型 ${data.model} · 共 ${data.total_slots} 个槽位 · 活跃推理 ${data.active_slots} 个`
                : `${data.model} · ${data.total_slots} slot(s) · ${data.active_slots} active`
              : data?.online
                ? isZh
                  ? "Router 待命中（尚未加载模型）"
                  : "Router idle (no model loaded)"
                : isZh
                  ? "等待连接 llama-server (:11436)"
                  : "Awaiting llama-server (:11436)"}
          </span>
        </div>

        {idleEmpty.length > 0 && slots.length > 1 ? (
          <div className="ollama-models-actions">
            <button
              type="button"
              className="ollama-action-btn"
              onClick={() => setShowIdleSlots((prev) => !prev)}
            >
              {showIdleSlots
                ? isZh
                  ? "收起空闲槽位"
                  : "Hide Idle"
                : isZh
                  ? `展开全部 ${slots.length} 个槽位`
                  : `Show All ${slots.length} Slots`}
            </button>
          </div>
        ) : null}
      </div>

      {slots.length === 0 ? (
        <div className="ollama-requests-empty">
          {data?.online
            ? isZh
              ? "当前无已加载模型的活跃槽位，发起请求或加载预设模型后自动展示。"
              : "No active model slots yet. Send a request or load a preset model."
            : isZh
              ? "llama-server 未响应，无法读取 Slots 状态。"
              : "llama-server unreachable."}
        </div>
      ) : (
        <>
          <div className="ollama-models-grid">
            {visibleSlots.map((slot) => (
              <article className={`ollama-model-card${slot.is_processing ? " is-loaded" : ""}`} key={slot.id}>
                <div className="omc-top">
                  <div className="omc-title-wrap">
                    <span className="omc-name">
                      Slot #{slot.id}
                    </span>
                    <div className="omc-badges">
                      <span className={`omc-badge${slot.is_processing ? " is-resident" : ""}`}>
                        {slot.is_processing ? <i /> : null}
                        {slot.is_processing ? (isZh ? "推理中" : "PROCESSING") : isZh ? "空闲" : "IDLE"}
                      </span>
                      {slot.speculative ? (
                        <span className="omc-badge">
                          {isZh ? "投机解码" : "Speculative"}
                        </span>
                      ) : null}
                      {slot.id_task > 0 ? <span className="omc-badge">Task #{slot.id_task}</span> : null}
                    </div>
                  </div>
                </div>

                <div className="cockpit-res-block" style={{ marginTop: "6px" }}>
                  <div className="cockpit-res-head">
                    <span className="cockpit-res-label">{isZh ? "KV 上下文占用" : "KV Context"}</span>
                    <span className="cockpit-res-num">
                      {formatCompact(slot.n_prompt_tokens)} / {formatCompact(slot.n_ctx)} ({slot.kv_used_pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="cockpit-progress-track">
                    <div className="cockpit-progress-fill is-cyan" style={{ width: `${slot.kv_used_pct}%` }} />
                  </div>
                </div>

                <div className="omc-meta" style={{ marginTop: "8px" }}>
                  <span>
                    {isZh ? "Prompt 缓存命中" : "Cache Hit"}:{" "}
                    <strong>
                      {formatCompact(slot.n_prompt_tokens_cache)} ({slot.cache_hit_pct.toFixed(0)}%)
                    </strong>
                  </span>
                  <span>
                    {isZh ? "上下文上限" : "n_ctx"}: <strong>{formatCompact(slot.n_ctx)}</strong>
                  </span>
                </div>
              </article>
            ))}
          </div>

          {!showIdleSlots && idleEmpty.length > 0 && slots.length > visibleSlots.length ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "10px", alignItems: "center" }}>
              <span style={{ fontSize: "12px", opacity: 0.65 }}>
                {isZh ? "其余空闲槽位：" : "Idle slots:"}
              </span>
              {slots
                .filter((s) => !visibleSlots.includes(s))
                .map((s) => (
                  <span key={s.id} className="omc-badge">
                    Slot #{s.id} · {isZh ? "空闲" : "IDLE"} · {formatCompact(s.n_ctx)}
                  </span>
                ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
