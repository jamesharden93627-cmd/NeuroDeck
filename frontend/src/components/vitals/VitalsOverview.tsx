import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DashboardView, OverviewSnapshot, TimeRange, TokenActivityPoint, TrendPoint } from "../../types/dashboard";
import { formatCompact, formatPercent } from "../../utils/format";
import { getRangeTokenTotal, getRangeUsage } from "../../utils/tokens";
import { AntigravityIcon, ClaudeIcon, CodeIcon, HardwareIcon, ModelIcon } from "../icons/Icons";
import { CostSummaryPanel } from "./CostSummaryPanel";
import { HostGaugesCard } from "./HostGaugesCard";
import { VitalsCard } from "./VitalsCard";
import { VitalsInspector } from "./VitalsInspector";
import { WorthALook } from "./WorthALook";

interface VitalsOverviewProps {
  snapshot: OverviewSnapshot;
  range: TimeRange;
  history: TrendPoint[];
  tokenActivity: TokenActivityPoint[];
  onNavigate: (view: DashboardView) => void;
}

export function VitalsOverview({
  snapshot,
  range,
  history,
  tokenActivity,
  onNavigate,
}: VitalsOverviewProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  // 默认选中总 Token 卡片 (TOKEN VOLUME)
  const [selectedCard, setSelectedCard] = useState<string>("volume");

  const ol = snapshot.ollama;
  const codex = snapshot.codex;
  const ag = snapshot.antigravity;
  const cc = snapshot.claude_code;
  const hw = snapshot.hardware;

  const olTotal = getRangeTokenTotal(ol, range);
  const codexTotal = getRangeTokenTotal(codex, range);
  const agTotal = getRangeTokenTotal(ag, range);
  const ccTotal = cc ? getRangeTokenTotal(cc, range) : 0;
  const overlapTotal = snapshot.token_overlap?.[range] ?? 0;
  const combTotal = Math.max(0, olTotal + codexTotal + agTotal + ccTotal - overlapTotal);

  const olUsage = getRangeUsage(ol, range);
  const codexUsage = getRangeUsage(codex, range);
  const agUsage = getRangeUsage(ag, range);
  const ccUsage = cc ? getRangeUsage(cc, range) : { total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, interactions: 0, exact_completions: 0 };

  // 提取各指标的历史波形数据（保持与主指标一致的量纲）
  const ollamaSpark = history.map((p) => p.ollama_tokens ?? 0);
  const codexSpark = history.map((p) => p.codex_tokens ?? 0);
  const agSpark = history.map((p) => p.antigravity_tokens ?? 0);
  const ccSpark = history.map((p) => p.claude_code_tokens ?? 0);
  const vramSpark = history.map((p) => p.vram_usage ?? 0);
  const volumeSpark = history.map(
    (p) => (p.ollama_tokens ?? 0) + (p.codex_tokens ?? 0) + (p.antigravity_tokens ?? 0) + (p.claude_code_tokens ?? 0)
  );
  const vramPct = formatPercent(hw.vram_used_gb, hw.vram_total_gb);
  const freeVramGb = Math.max(0, hw.vram_total_gb - hw.vram_used_gb);

  const isOllamaStreaming = ol.tokens_per_second > 0 || ol.inflight_requests > 0;
  const isInferenceActive = isOllamaStreaming || (ag.online && ag.status === "active") || Boolean(cc?.online && cc.status === "active");
  const ccIsLocal = Boolean(cc?.detail?.toLowerCase().includes("local") || (cc?.model && cc.model.includes(":")));

  const ollamaDelta = isOllamaStreaming
    ? {
        text: `${ol.metric_precision === "estimated" ? "~" : ""}${ol.tokens_per_second.toFixed(1)} T/s`,
        positive: true,
        live: true,
      }
    : ol.online
      ? ol.last_tokens_per_second > 0
        ? { text: `${isZh ? "上次" : "LAST"} ${ol.last_tokens_per_second.toFixed(1)} T/s` }
        : { text: "READY" }
      : { text: "OFFLINE" };

  return (
    <div className="vitals-master-detail">
      {/* 左栏：2×3 六宫格核心指标卡 + Worth a Look 动态流 */}
      <section className="vitals-left-col">
        <div className="vitals-grid-6">
          {/* 1. Ollama 卡片（与 Codex / Antigravity 对齐总量口径，速率通过动态胶囊呈现） */}
          <VitalsCard
            cardKey="ollama"
            title="OLLAMA"
            icon={<ModelIcon />}
            subtitle={ol.model || (isZh ? "本地推理服务" : "Local Inference Engine")}
            figureValue={formatCompact(olTotal)}
            figureUnit="Tokens"
            statusState={ol.online ? (isOllamaStreaming ? "active" : "idle") : "offline"}
            delta={ollamaDelta}
            sparklineUnit="Tokens"
            stats={[
              { label: isZh ? "输入" : "Input", value: formatCompact(olUsage.input_tokens) },
              { label: isZh ? "输出" : "Output", value: formatCompact(olUsage.output_tokens) },
              ol.context_size > 0
                ? {
                    label: isZh ? "上下文" : "Context",
                    value: `${formatPercent(ol.context_used, ol.context_size).toFixed(0)}%`,
                  }
                : {
                    label: isZh ? "请求" : "Reqs",
                    value: olUsage.interactions,
                  },
            ]}
            sparklineValues={ollamaSpark}
            tintColor="var(--v-cyan)"
            isSelected={selectedCard === "ollama"}
            onClick={() => setSelectedCard("ollama")}
          />

          {/* 2. Codex 卡片 */}
          <VitalsCard
            cardKey="codex"
            title="CODEX"
            icon={<CodeIcon />}
            subtitle={codex.model || "gpt-4o"}
            figureValue={formatCompact(codexTotal)}
            figureUnit="Tokens"
            statusState={codex.online ? "active" : "idle"}
            delta={codexUsage.interactions > 0 ? { text: `${codexUsage.interactions} SESS`, positive: true } : { text: "STANDBY" }}
            sparklineUnit="Tokens"
            stats={[
              { label: isZh ? "输入" : "Input", value: formatCompact(codexUsage.input_tokens) },
              { label: isZh ? "输出" : "Output", value: formatCompact(codexUsage.output_tokens) },
              { label: isZh ? "缓存" : "Cached", value: formatCompact(codexUsage.cached_tokens) },
            ]}
            sparklineValues={codexSpark}
            tintColor="var(--v-purple)"
            isSelected={selectedCard === "codex"}
            onClick={() => setSelectedCard("codex")}
          />

          {/* 3. Antigravity 卡片 */}
          <VitalsCard
            cardKey="antigravity"
            title="ANTIGRAVITY"
            icon={<AntigravityIcon />}
            subtitle={ag.model || "Gemini 3.8"}
            figureValue={formatCompact(agTotal)}
            figureUnit="Tokens"
            statusState={ag.online ? "active" : "idle"}
            delta={
              agUsage.interactions > 0
                ? {
                    text: `${((agUsage.cached_tokens / Math.max(1, agUsage.input_tokens + agUsage.cached_tokens)) * 100).toFixed(0)}% CACHE`,
                    positive: true,
                  }
                : { text: "STANDBY" }
            }
            sparklineUnit="Tokens"
            stats={[
              { label: isZh ? "新输入" : "Input", value: formatCompact(agUsage.input_tokens) },
              { label: isZh ? "输出" : "Output", value: formatCompact(agUsage.output_tokens) },
              { label: isZh ? "缓存" : "Cached", value: formatCompact(agUsage.cached_tokens) },
            ]}
            sparklineValues={agSpark}
            tintColor="var(--v-amber)"
            isSelected={selectedCard === "antigravity"}
            onClick={() => setSelectedCard("antigravity")}
          />

          {/* 4. Claude Code 卡片（云端 + 本地模型统一监控） */}
          <VitalsCard
            cardKey="claude_code"
            title="CLAUDE CODE"
            icon={<ClaudeIcon />}
            subtitle={cc?.model || (isZh ? "Claude Code 终端" : "Claude Code CLI")}
            figureValue={formatCompact(ccTotal)}
            figureUnit="Tokens"
            statusState={cc?.online ? (cc.status === "active" ? "active" : "idle") : "offline"}
            delta={
              cc?.online
                ? ccUsage.interactions > 0
                  ? {
                      text: ccIsLocal
                        ? isZh
                          ? "本地模型"
                          : "LOCAL"
                        : isZh
                          ? "云端模型"
                          : "CLOUD",
                      positive: true,
                    }
                  : { text: isZh ? "待命" : "STANDBY" }
                : { text: isZh ? "离线" : "OFFLINE" }
            }
            sparklineUnit="Tokens"
            stats={[
              { label: isZh ? "输入" : "Input", value: formatCompact(ccUsage.input_tokens) },
              { label: isZh ? "输出" : "Output", value: formatCompact(ccUsage.output_tokens) },
              { label: isZh ? "缓存" : "Cached", value: formatCompact(ccUsage.cached_tokens) },
            ]}
            sparklineValues={ccSpark}
            tintColor="var(--v-coral)"
            isSelected={selectedCard === "claude_code"}
            onClick={() => setSelectedCard("claude_code")}
          />

          {/* 5. 显存与模型驻留卡片（与第 6 卡 CPU·GPU·RAM 负载表盘去重，专注显存与模型驻留） */}
          <VitalsCard
            cardKey="gpu"
            title={isZh ? "显存与驻留" : "VRAM & MODEL"}
            icon={<HardwareIcon />}
            subtitle={
              hw.gpu_available
                ? `${hw.gpu_name}${ol.model && ol.model !== "No model loaded" ? ` · ${ol.model}` : ""}`
                : isZh
                  ? "未检测到独立显卡"
                  : "No discrete GPU"
            }
            figureValue={hw.gpu_available ? hw.vram_used_gb.toFixed(1) : "—"}
            figureUnit={hw.gpu_available ? `/ ${hw.vram_total_gb.toFixed(0)} GB` : ""}
            statusState={hw.gpu_available ? "active" : "offline"}
            delta={
              isInferenceActive
                ? { text: "AI ACTIVE", positive: true, live: true }
                : hw.gpu_available
                  ? { text: `${vramPct.toFixed(0)}% VRAM`, positive: vramPct < 85 }
                  : { text: "OFFLINE" }
            }
            sparklineUnit="%"
            stats={[
              {
                label: isZh ? "可用显存" : "Free VRAM",
                value: hw.gpu_available ? `${freeVramGb.toFixed(1)}G` : "—",
              },
              {
                label: isZh ? "上下文上限" : "Ctx Limit",
                value: ol.context_size > 0 ? formatCompact(ol.context_size) : "—",
              },
              hw.gpu_temperature_c !== null
                ? { label: isZh ? "核心温度" : "Temp", value: `${hw.gpu_temperature_c}°C` }
                : { label: isZh ? "GPU 负载" : "GPU Load", value: hw.gpu_available ? `${hw.gpu_usage.toFixed(0)}%` : "—" },
            ]}
            sparklineValues={vramSpark}
            tintColor="var(--v-pink)"
            isSelected={selectedCard === "gpu"}
            onClick={() => setSelectedCard("gpu")}
          />

          {/* 5. CPU · GPU · RAM 三联仪表盘卡片 */}
          <HostGaugesCard
            hardware={hw}
            isSelected={selectedCard === "host"}
            onClick={() => setSelectedCard("host")}
          />

          {/* 7. Total Token Volume 全宽汇总卡片（跨 2 列，无孤立空位） */}
          <VitalsCard
            cardKey="volume"
            className="is-span-2"
            title={isZh ? "全端 Token 汇总" : "TOKEN VOLUME"}
            icon={
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 20V10M12 20V4M6 20v-6" />
              </svg>
            }
            subtitle={
              overlapTotal > 0
                ? isZh
                  ? `四端净汇总（已扣减本地代理重叠 ${formatCompact(overlapTotal)}）`
                  : `All 4 net combined (${formatCompact(overlapTotal)} proxy overlap deduped)`
                : isZh
                  ? "Ollama · Codex · Antigravity · Claude Code 四端统一汇总"
                  : "All 4 Providers Combined"
            }
            figureValue={formatCompact(combTotal)}
            figureUnit="Tokens"
            statusState="active"
            delta={{ text: isZh ? "4 数据源" : "4 SOURCES", positive: true }}
            sparklineUnit="Tokens"
            stats={[
              { label: "AG / Codex", value: `${formatCompact(agTotal)} / ${formatCompact(codexTotal)}` },
              { label: "Claude Code", value: formatCompact(ccTotal) },
              { label: "Ollama", value: formatCompact(olTotal) },
            ]}
            sparklineValues={volumeSpark}
            tintColor="var(--v-blue)"
            isSelected={selectedCard === "volume"}
            onClick={() => setSelectedCard("volume")}
          />
        </div>

        {/* API 等价费用与缓存/本地省钱估算 */}
        <CostSummaryPanel range={range} />

        {/* Worth a Look 动态流，带分类过滤与点击联动 */}
        <WorthALook
          signals={snapshot.recent_signals}
          onShowAll={() => onNavigate("operations")}
          onSelectCard={(key) => setSelectedCard(key)}
        />
      </section>

      {/* 右栏：深度检视器 (Inspector) */}
      <VitalsInspector
        selectedKey={selectedCard}
        snapshot={snapshot}
        range={range}
        history={history}
        tokenActivity={tokenActivity}
        onNavigate={onNavigate}
      />
    </div>
  );
}
