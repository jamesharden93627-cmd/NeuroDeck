import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchCostAnalytics, fetchPricingSettings, savePricingSettings } from "../../api/dashboard";
import type {
  CostAnalyticsResponse,
  PricingConfig,
  PricingSettingsResponse,
  TimeRange,
} from "../../types/dashboard";

interface CostSummaryPanelProps {
  range: TimeRange;
}

function formatMoney(usd: number, currency: "USD" | "CNY", rate: number): string {
  const value = currency === "CNY" ? usd * rate : usd;
  const symbol = currency === "CNY" ? "¥" : "$";
  if (value === 0) return `${symbol}0.00`;
  if (value < 0.01) return `<${symbol}0.01`;
  if (value >= 1000) return `${symbol}${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  return `${symbol}${value.toFixed(2)}`;
}

const PROVIDER_LABELS: Record<string, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
  claude_code: "Claude Code",
  ollama: "Ollama",
};

export function CostSummaryPanel({ range }: CostSummaryPanelProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  const [currency, setCurrency] = useState<"USD" | "CNY">("CNY");
  const [data, setData] = useState<CostAnalyticsResponse | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [pricingMeta, setPricingMeta] = useState<PricingSettingsResponse | null>(null);
  const [draft, setDraft] = useState<PricingConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    async function poll() {
      try {
        const res = await fetchCostAnalytics(range, controller.signal);
        if (!controller.signal.aborted) {
          setData(res);
        }
      } catch {
        // silent retry
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(() => void poll(), 10_000);
        }
      }
    }

    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [range, refreshTick]);

  const toggleSettings = async () => {
    const next = !showSettings;
    setShowSettings(next);
    setSaveNote(null);
    if (next && !pricingMeta) {
      try {
        const res = await fetchPricingSettings();
        setPricingMeta(res);
        setDraft(res.config);
      } catch {
        // ignore
      }
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveNote(null);
    try {
      const res = await savePricingSettings(draft);
      if (res.ok) {
        setDraft(res.config);
        setSaveNote(isZh ? "已保存到 data/pricing.json，估算已刷新" : "Saved to data/pricing.json");
        setRefreshTick((n) => n + 1);
      }
    } catch {
      setSaveNote(isZh ? "保存失败，请检查数值是否合法" : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const rate = data?.usd_to_cny ?? 7.25;
  const summary = data?.summary;
  const rangeLabel = range === "24H" ? (isZh ? "今日" : "Today") : range;

  return (
    <section className="cost-panel" aria-label={isZh ? "费用与省钱估算" : "Cost & Savings Estimator"}>
      <div className="cost-panel-head">
        <div className="cost-panel-title-wrap">
          <h3>{isZh ? "API 等价费用与省钱估算" : "API Cost & Savings Estimate"}</h3>
          <span className="cost-range-chip">{rangeLabel}</span>
        </div>

        <div className="cost-panel-controls">
          <div className="chart-mode-toggle" role="group" aria-label="Currency">
            <button
              type="button"
              className={`chart-mode-btn${currency === "CNY" ? " is-active" : ""}`}
              onClick={() => setCurrency("CNY")}
            >
              ¥ CNY
            </button>
            <button
              type="button"
              className={`chart-mode-btn${currency === "USD" ? " is-active" : ""}`}
              onClick={() => setCurrency("USD")}
            >
              $ USD
            </button>
          </div>
          <button
            type="button"
            className={`cost-settings-btn${showSettings ? " is-active" : ""}`}
            onClick={() => void toggleSettings()}
          >
            {isZh ? "计费标准" : "Rates"}
          </button>
        </div>
      </div>

      <div className="cost-kpi-row">
        <article className="cost-kpi-tile">
          <span>{isZh ? "云端 API 等价消耗" : "Cloud API Equivalent"}</span>
          <strong>{summary ? formatMoney(summary.api_equivalent_usd, currency, rate) : "—"}</strong>
          <small>
            {summary
              ? isZh
                ? `无缓存原价 ${formatMoney(summary.uncached_equivalent_usd, currency, rate)}`
                : `Uncached ${formatMoney(summary.uncached_equivalent_usd, currency, rate)}`
              : "—"}
          </small>
        </article>

        <article className="cost-kpi-tile is-cache">
          <span>{isZh ? "缓存命中节省" : "Prompt Cache Saved"}</span>
          <strong>{summary ? formatMoney(summary.cache_saved_usd, currency, rate) : "—"}</strong>
          <small>
            {summary && summary.uncached_equivalent_usd > 0
              ? isZh
                ? `综合折扣省 ${((summary.cache_saved_usd / summary.uncached_equivalent_usd) * 100).toFixed(0)}%`
                : `Saved ${((summary.cache_saved_usd / summary.uncached_equivalent_usd) * 100).toFixed(0)}%`
              : isZh
                ? "Prompt Caching 折减"
                : "Cache hit savings"}
          </small>
        </article>

        <article className="cost-kpi-tile is-local">
          <span>{isZh ? "本地显卡回本 (Ollama)" : "Local GPU Saved"}</span>
          <strong>{summary ? formatMoney(summary.local_saved_usd, currency, rate) : "—"}</strong>
          <small>
            {data
              ? isZh
                ? `参照 $${data.local_reference.input_per_m}/$${data.local_reference.output_per_m} 每百万`
                : `Ref $${data.local_reference.input_per_m}/$${data.local_reference.output_per_m} per 1M`
              : "—"}
          </small>
        </article>
      </div>

      {data && data.providers.some((p) => p.tokens > 0) ? (
        <div className="cost-provider-strip">
          {data.providers
            .filter((p) => p.tokens > 0)
            .map((p) => (
              <div className="cost-provider-chip" key={p.provider}>
                <span>{PROVIDER_LABELS[p.provider] || p.provider}</span>
                {p.provider === "ollama" ? (
                  <strong className="is-local">
                    {isZh ? "省 " : "Saved "}
                    {formatMoney(p.local_saved_usd, currency, rate)}
                  </strong>
                ) : (
                  <strong>
                    {formatMoney(p.api_equivalent_usd, currency, rate)}
                    {p.cache_saved_usd > 0 ? (
                      <em>
                        {" "}
                        ({isZh ? "缓存省 " : "-"}
                        {formatMoney(p.cache_saved_usd, currency, rate)})
                      </em>
                    ) : null}
                    {p.local_saved_usd > 0 ? (
                      <em className="is-local">
                        {" "}
                        · {isZh ? "本地省 " : "Local "}
                        {formatMoney(p.local_saved_usd, currency, rate)}
                      </em>
                    ) : null}
                  </strong>
                )}
              </div>
            ))}
        </div>
      ) : null}

      {showSettings && draft ? (
        <form className="cost-settings-box" onSubmit={(e) => void handleSave(e)}>
          <div className="cost-settings-grid">
            <label>
              <span>{isZh ? "USD → CNY 汇率" : "USD → CNY Rate"}</span>
              <input
                type="number"
                step="0.01"
                min="0.1"
                value={draft.usd_to_cny}
                onChange={(e) => setDraft({ ...draft, usd_to_cny: Number(e.target.value) || 7.25 })}
              />
            </label>
            <label>
              <span>{isZh ? "本地参照输入 ($/1M)" : "Local Ref Input ($/1M)"}</span>
              <input
                type="number"
                step="0.1"
                min="0"
                value={draft.local_reference.input_per_m}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    local_reference: { ...draft.local_reference, input_per_m: Number(e.target.value) || 0 },
                  })
                }
              />
            </label>
            <label>
              <span>{isZh ? "本地参照输出 ($/1M)" : "Local Ref Output ($/1M)"}</span>
              <input
                type="number"
                step="0.5"
                min="0"
                value={draft.local_reference.output_per_m}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    local_reference: { ...draft.local_reference, output_per_m: Number(e.target.value) || 0 },
                  })
                }
              />
            </label>
          </div>

          {pricingMeta?.defaults ? (
            <div className="cost-defaults-preview">
              <span>{isZh ? "内置云端公开单价参考 (USD / 1M Tokens：输入 / 缓存读 / 输出)" : "Built-in Cloud Reference Rates (USD / 1M: In / Cache / Out)"}</span>
              <div className="cost-defaults-tags">
                {pricingMeta.defaults.slice(0, 8).map((d) => (
                  <code key={d.pattern}>
                    {d.label}: ${d.input_per_m} / ${d.cached_per_m} / ${d.output_per_m}
                  </code>
                ))}
              </div>
            </div>
          ) : null}

          <div className="cost-settings-foot">
            <span className="cost-save-note">{saveNote || (isZh ? "配置保存于本地 data/pricing.json" : "Stored in data/pricing.json")}</span>
            <button type="submit" className="ollama-action-btn is-primary" disabled={saving}>
              {saving ? (isZh ? "保存中…" : "Saving…") : isZh ? "保存单价配置" : "Save Pricing"}
            </button>
          </div>
        </form>
      ) : null}

      <p className="cost-footnote">
        {isZh
          ? `基于公开 API 列表单价估算（汇率 1 USD = ¥${rate}），仅供参考，非实际订阅账单。`
          : `Estimated from public API list prices (1 USD = ¥${rate}). Reference only, not subscription billing.`}
      </p>
    </section>
  );
}
