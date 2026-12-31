import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHoverFreeze } from "../../hooks/useHoverFreeze";
import { useProcessInspect, useProcessList } from "../../hooks/useProcesses";
import type {
  HardwareLiveSample,
  HardwareSnapshot,
  ProcessListItem,
  ProcessSortKey,
} from "../../types/dashboard";
import { formatDuration, formatPercent } from "../../utils/format";
import {
  buildMonotoneAreaPath,
  buildMonotoneSmoothPath,
  formatByteRateMb,
  niceRateCeilingMb,
  type ChartXY,
} from "../../utils/smoothChart";
import type { HardwareDeviceKey } from "./HardwarePerformanceWorkbench";

interface ProcessInspectorViewProps {
  hardware: HardwareSnapshot;
  hardwareLive: HardwareLiveSample[];
  active: boolean;
  onJumpToDevice: (device: HardwareDeviceKey) => void;
}

type DrawerTab = "overview" | "files" | "connections" | "threads";

function formatKbRate(kbPerSec: number): string {
  if (!Number.isFinite(kbPerSec) || kbPerSec < 0.5) return "0";
  if (kbPerSec >= 1024) {
    return `${(kbPerSec / 1024).toFixed(1)} MB/s`;
  }
  return `${kbPerSec.toFixed(0)} KB/s`;
}

function formatMemMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatDateTime(iso: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString([], {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function buildSparkPoints(values: number[], width: number, height: number, maxVal: number): ChartXY[] {
  const safeMax = Math.max(1e-4, maxVal);
  const padY = 4;
  const plotH = Math.max(1, height - padY * 2);
  if (values.length === 0) return [];
  if (values.length === 1) {
    const y = padY + plotH * (1 - Math.min(safeMax, Math.max(0, values[0])) / safeMax);
    return [
      { x: 0, y },
      { x: width, y },
    ];
  }
  const denom = values.length - 1;
  return values.map((val, idx) => ({
    x: (idx / denom) * width,
    y: padY + plotH * (1 - Math.min(safeMax, Math.max(0, Number.isFinite(val) ? val : 0)) / safeMax),
  }));
}

function StripSparkline({
  values,
  maxVal,
  color,
  uid,
}: {
  values: number[];
  maxVal: number;
  color: string;
  uid: string;
}) {
  const width = 180;
  const height = 42;
  const pts = useMemo(() => buildSparkPoints(values, width, height, maxVal), [values, maxVal]);
  const lineD = useMemo(() => buildMonotoneSmoothPath(pts), [pts]);
  const areaD = useMemo(() => buildMonotoneAreaPath(pts, height), [pts]);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="proc-strip-spark"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`proc-strip-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {areaD ? <path d={areaD} fill={`url(#proc-strip-${uid})`} /> : null}
      {lineD ? (
        <path
          d={lineD}
          fill="none"
          stroke={color}
          strokeWidth="1.6"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
    </svg>
  );
}

/** 计算 Argus 风格渐进热力底色：负载越高，单元格色阶越明显，视觉上直观扫出高耗进程。 */
function heatLevelClass(kind: "cpu" | "mem" | "io", value: number): string {
  if (kind === "cpu") {
    if (value >= 40) return "is-heat-high";
    if (value >= 12) return "is-heat-mid";
    if (value >= 2) return "is-heat-low";
    return "";
  }
  if (kind === "mem") {
    if (value >= 18) return "is-heat-high";
    if (value >= 5) return "is-heat-mid";
    if (value >= 1.2) return "is-heat-low";
    return "";
  }
  if (value >= 10_240) return "is-heat-high";
  if (value >= 1_024) return "is-heat-mid";
  if (value >= 64) return "is-heat-low";
  return "";
}

function DrawerMiniChart({
  label,
  valueText,
  values,
  maxVal,
  color,
  uid,
}: {
  label: string;
  valueText: string;
  values: number[];
  maxVal: number;
  color: string;
  uid: string;
}) {
  const width = 148;
  const height = 46;
  const pts = useMemo(() => buildSparkPoints(values, width, height, maxVal), [values, maxVal]);
  const lineD = useMemo(() => buildMonotoneSmoothPath(pts), [pts]);
  const areaD = useMemo(() => buildMonotoneAreaPath(pts, height), [pts]);

  return (
    <div className="proc-drawer-mini-card" style={{ borderColor: `color-mix(in srgb, ${color} 28%, var(--v-border))` }}>
      <div className="proc-drawer-mini-overlay">
        <span>{label}</span>
        <strong>{valueText}</strong>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="proc-drawer-mini-svg" aria-hidden="true">
        <defs>
          <linearGradient id={`proc-drawer-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {areaD ? <path d={areaD} fill={`url(#proc-drawer-${uid})`} /> : null}
        {lineD ? (
          <path
            d={lineD}
            fill="none"
            stroke={color}
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
    </div>
  );
}

export function ProcessInspectorView({
  hardware,
  hardwareLive,
  active,
  onJumpToDevice,
}: ProcessInspectorViewProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;
  const uid = useId().replace(/:/g, "_");

  const [sortBy, setSortBy] = useState<ProcessSortKey>("cpu");
  const [search, setSearch] = useState("");
  const [groupByName, setGroupByName] = useState(false);
  const [aiOnly, setAiOnly] = useState(false);
  const [selectedPid, setSelectedPid] = useState<number | null>(null);
  const [selectedGroupPids, setSelectedGroupPids] = useState<number[]>([]);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("overview");
  const [copied, setCopied] = useState(false);

  const { data: listData, loading: listLoading, error: listError } = useProcessList({
    enabled: active,
    sortBy,
    search,
    groupByName,
    aiOnly,
    limit: 160,
  });

  const {
    data: inspectData,
    samples: inspectSamples,
    loading: inspectLoading,
    error: inspectError,
  } = useProcessInspect(selectedPid, active);

  const rawItems = useMemo(() => listData?.items ?? [], [listData]);

  const getRowKey = useCallback(
    (item: ProcessListItem) => (groupByName ? `grp:${item.name.toLowerCase()}` : `pid:${item.pid}`),
    [groupByName],
  );

  const {
    rows: displayRows,
    frozen,
    pendingCount,
    flush,
    containerProps: freezeProps,
  } = useHoverFreeze(rawItems, getRowKey);

  // Esc 关闭右侧检查抽屉
  useEffect(() => {
    if (!active || selectedPid === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedPid(null);
        setSelectedGroupPids([]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, selectedPid]);

  const handleSelectRow = (item: ProcessListItem) => {
    setSelectedPid(item.pid);
    setSelectedGroupPids(item.pids && item.pids.length > 1 ? item.pids : []);
    setCopied(false);
  };

  const handleInspectDirectPid = (pid: number) => {
    if (pid <= 0) return;
    setSelectedPid(pid);
    setSelectedGroupPids([]);
    setDrawerTab("overview");
    setCopied(false);
  };

  const handleCopySummary = async () => {
    if (!inspectData) return;
    const b = inspectData.basic;
    const lines = [
      `Process: ${b.name} (PID ${b.pid}, PPID ${b.ppid}${b.parent_name ? ` ${b.parent_name}` : ""})`,
      `Status: ${b.status} | User: ${b.username || "-"} | AI Tag: ${b.ai_tag || "-"}`,
      `CPU: ${b.cpu_percent.toFixed(1)}% | RSS: ${formatMemMb(b.memory_rss_mb)} (${b.memory_percent.toFixed(1)}%) | VMS: ${formatMemMb(b.memory_vms_mb)}`,
      `Threads: ${b.num_threads}${b.num_handles != null ? ` | Handles: ${b.num_handles}` : ""}`,
      `Exe: ${b.exe || "-"}`,
      `CWD: ${b.cwd || "-"}`,
      `Cmd (sanitized): ${b.cmdline_preview || "-"}`,
      `Open Files: ${inspectData.open_files.total} | Connections: ${inspectData.connections.total}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  // Top 5-card strip series
  const ramPct = formatPercent(hardware.ram_used_gb, hardware.ram_total_gb);
  const diskRead = hardware.disk_read_mb_s ?? 0;
  const diskWrite = hardware.disk_write_mb_s ?? 0;
  const netRecv = hardware.net_recv_mb_s ?? 0;
  const netSend = hardware.net_send_mb_s ?? 0;

  const cpuSpark = useMemo(
    () => (hardwareLive.length > 0 ? hardwareLive.map((s) => s.cpu_usage) : [hardware.cpu_usage]),
    [hardwareLive, hardware.cpu_usage],
  );
  const ramSpark = useMemo(
    () => (hardwareLive.length > 0 ? hardwareLive.map((s) => s.ram_percent) : [ramPct]),
    [hardwareLive, ramPct],
  );
  const diskSpark = useMemo(
    () =>
      hardwareLive.length > 0
        ? hardwareLive.map((s) => s.disk_read_mb_s + s.disk_write_mb_s)
        : [diskRead + diskWrite],
    [hardwareLive, diskRead, diskWrite],
  );
  const netSpark = useMemo(
    () =>
      hardwareLive.length > 0
        ? hardwareLive.map((s) => s.net_recv_mb_s + s.net_send_mb_s)
        : [netRecv + netSend],
    [hardwareLive, netRecv, netSend],
  );
  const gpuSpark = useMemo(
    () =>
      hardwareLive.length > 0
        ? hardwareLive.map((s) => s.gpu_usage)
        : [hardware.gpu_available ? hardware.gpu_usage : 0],
    [hardwareLive, hardware.gpu_available, hardware.gpu_usage],
  );

  const diskStripCeil = niceRateCeilingMb(Math.max(diskRead + diskWrite, ...diskSpark), 10);
  const netStripCeil = niceRateCeilingMb(Math.max(netRecv + netSend, ...netSpark), 1);

  const summaryCards: Array<{
    key: HardwareDeviceKey;
    label: string;
    ceiling: string;
    primary: string;
    secondary: string;
    color: string;
    spark: number[];
    sparkMax: number;
  }> = [
    {
      key: "cpu",
      label: "CPU",
      ceiling: "100%",
      primary: `${hardware.cpu_usage.toFixed(0)}%`,
      secondary:
        hardware.cpu_frequency_mhz > 0
          ? `${(hardware.cpu_frequency_mhz / 1000).toFixed(2)} GHz`
          : hardware.cpu_cores_logical
            ? `${hardware.cpu_cores_logical}T`
            : "—",
      color: "var(--v-cyan)",
      spark: cpuSpark,
      sparkMax: 100,
    },
    {
      key: "memory",
      label: isZh ? "内存" : "Memory",
      ceiling: `${hardware.ram_total_gb.toFixed(1)} GB`,
      primary: `${hardware.ram_used_gb.toFixed(1)} GB`,
      secondary: `${ramPct.toFixed(0)}% · ${isZh ? "可用" : "Avail"} ${(hardware.ram_available_gb ?? Math.max(0, hardware.ram_total_gb - hardware.ram_used_gb)).toFixed(1)} GB`,
      color: "var(--v-purple)",
      spark: ramSpark,
      sparkMax: 100,
    },
    {
      key: "disk",
      label: isZh ? "磁盘" : "Disk",
      ceiling: `${diskStripCeil} MB/s`,
      primary: formatByteRateMb(diskRead + diskWrite),
      secondary: isZh
        ? `读 ${formatByteRateMb(diskRead)} · 写 ${formatByteRateMb(diskWrite)}`
        : `R ${formatByteRateMb(diskRead)} · W ${formatByteRateMb(diskWrite)}`,
      color: "var(--v-amber)",
      spark: diskSpark,
      sparkMax: diskStripCeil,
    },
    {
      key: "network",
      label: isZh ? "网络" : "Network",
      ceiling: `${netStripCeil} MB/s`,
      primary: formatByteRateMb(netRecv + netSend),
      secondary: isZh
        ? `收 ${formatByteRateMb(netRecv)} · 发 ${formatByteRateMb(netSend)}`
        : `↓ ${formatByteRateMb(netRecv)} · ↑ ${formatByteRateMb(netSend)}`,
      color: "var(--v-green)",
      spark: netSpark,
      sparkMax: netStripCeil,
    },
    {
      key: "gpu",
      label: "GPU",
      ceiling: "100%",
      primary: hardware.gpu_available ? `${hardware.gpu_usage.toFixed(0)}%` : "—",
      secondary: hardware.gpu_available
        ? [
            hardware.gpu_temperature_c !== null ? `${hardware.gpu_temperature_c.toFixed(0)}°C` : "",
            hardware.gpu_power_w !== null ? `${hardware.gpu_power_w.toFixed(0)} W` : "",
            `${hardware.vram_used_gb.toFixed(1)}/${hardware.vram_total_gb.toFixed(0)}G`,
          ]
            .filter(Boolean)
            .join(" · ")
        : isZh
          ? "未检测到独立显卡"
          : "No GPU",
      color: "var(--v-pink)",
      spark: gpuSpark,
      sparkMax: 100,
    },
  ];

  const drawerCpuSeries = useMemo(
    () =>
      inspectSamples.length > 0
        ? inspectSamples.map((s) => s.cpu)
        : inspectData
          ? [inspectData.basic.cpu_percent]
          : [],
    [inspectSamples, inspectData],
  );
  const drawerMemSeries = useMemo(
    () =>
      inspectSamples.length > 0
        ? inspectSamples.map((s) => s.memMb)
        : inspectData
          ? [inspectData.basic.memory_rss_mb]
          : [],
    [inspectSamples, inspectData],
  );
  const drawerCpuMax = Math.max(10, ...drawerCpuSeries, 1);
  const drawerMemMax = Math.max(64, ...drawerMemSeries.map((v) => v * 1.25), 1);

  const sortColumns: Array<{
    key: ProcessSortKey;
    label: string;
    totalHint?: string;
    align: "left" | "right";
  }> = [
    {
      key: "name",
      label: isZh ? "名称" : "Name",
      totalHint: listData
        ? isZh
          ? `${listData.total_processes} 个进程${listData.matched_count !== listData.total_processes ? ` · 匹配 ${listData.matched_count}` : ""}`
          : `${listData.total_processes} processes${listData.matched_count !== listData.total_processes ? ` · ${listData.matched_count} shown` : ""}`
        : undefined,
      align: "left",
    },
    { key: "pid", label: "PID", align: "right" },
    { key: "cpu", label: "CPU", totalHint: `${hardware.cpu_usage.toFixed(0)}%`, align: "right" },
    { key: "memory", label: isZh ? "内存" : "Memory", totalHint: `${ramPct.toFixed(0)}%`, align: "right" },
    { key: "disk_read", label: isZh ? "磁盘读" : "Disk R", totalHint: formatByteRateMb(diskRead), align: "right" },
    { key: "disk_write", label: isZh ? "磁盘写" : "Disk W", totalHint: formatByteRateMb(diskWrite), align: "right" },
    {
      key: "threads",
      label: isZh ? "线程" : "Threads",
      totalHint: listData ? listData.total_threads.toLocaleString() : undefined,
      align: "right",
    },
  ];

  return (
    <section className="proc-workbench" aria-label={isZh ? "进程只读检查器" : "Read-only Process Inspector"}>
      {/* 顶部 Argus 风格 5 格硬件摘要条（点击直接跳对应设备曲线） */}
      <div className="proc-summary-strip">
        {summaryCards.map((card) => (
          <button
            key={card.key}
            type="button"
            className="proc-summary-card"
            style={{ "--card-accent": card.color } as React.CSSProperties}
            onClick={() => onJumpToDevice(card.key)}
            title={isZh ? `点击查看 ${card.label} 性能监控` : `Inspect ${card.label} performance`}
          >
            <div className="proc-summary-top">
              <span className="proc-summary-title">
                <i style={{ backgroundColor: card.color }} />
                {card.label}
              </span>
              <span className="proc-summary-ceil">{card.ceiling}</span>
            </div>
            <div className="proc-summary-body">
              <strong className="proc-summary-val">{card.primary}</strong>
              <span className="proc-summary-sub">{card.secondary}</span>
            </div>
            <StripSparkline
              values={card.spark}
              maxVal={card.sparkMax}
              color={card.color}
              uid={`${uid}-${card.key}`}
            />
          </button>
        ))}
      </div>

      {/* 工具条：搜索、AI/开发筛选、按应用合并、悬停冻结提示、纯只读徽章 */}
      <div className="proc-toolbar panel">
        <div className="proc-search-box">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              isZh
                ? "搜索进程名称、PID、用户或 AI 标签 (按 / 快速聚焦)"
                : "Search process name, PID, user, or AI tag (press /)"
            }
            aria-label={isZh ? "搜索进程" : "Search processes"}
          />
          {search ? (
            <button
              type="button"
              className="proc-search-clear"
              onClick={() => setSearch("")}
              aria-label={isZh ? "清空搜索" : "Clear search"}
            >
              ✕
            </button>
          ) : null}
        </div>

        <div className="proc-toolbar-controls">
          <div className="hw-pill-toggle" role="group" aria-label={isZh ? "进程范围筛选" : "Process scope"}>
            <button
              type="button"
              className={!aiOnly ? "is-active" : ""}
              onClick={() => setAiOnly(false)}
            >
              {isZh ? "全部" : "All"}
            </button>
            <button
              type="button"
              className={aiOnly ? "is-active" : ""}
              onClick={() => setAiOnly(true)}
            >
              {isZh ? "AI 与开发" : "AI & Dev"}
            </button>
          </div>

          <div className="hw-pill-toggle" role="group" aria-label={isZh ? "进程展示模式" : "Process grouping"}>
            <button
              type="button"
              className={!groupByName ? "is-active" : ""}
              onClick={() => setGroupByName(false)}
            >
              {isZh ? "列表" : "Flat"}
            </button>
            <button
              type="button"
              className={groupByName ? "is-active" : ""}
              onClick={() => setGroupByName(true)}
            >
              {isZh ? "按应用合并" : "Grouped"}
            </button>
          </div>

          {frozen ? (
            <button
              type="button"
              className="proc-freeze-pill is-frozen"
              onClick={flush}
              title={isZh ? "悬停或按住 Ctrl 时行序已冻结，点击立即应用最新排序" : "Row order frozen while hovered or holding Ctrl; click to refresh"}
            >
              {isZh
                ? `排序已冻结${pendingCount > 0 ? ` (+${pendingCount})` : ""}`
                : `Frozen${pendingCount > 0 ? ` (+${pendingCount})` : ""}`}
            </button>
          ) : (
            <span className="proc-freeze-pill" title={isZh ? "鼠标悬停表格或按住 Ctrl 可冻结行序" : "Hover table or hold Ctrl to freeze row order"}>
              {isZh ? "悬停 / Ctrl 冻结行序" : "Hover / Ctrl freezes"}
            </span>
          )}

          <span
            className="proc-readonly-badge"
            title={
              isZh
                ? "严格只读：仅用于查看与排障，不提供任何终止进程或修改优先级操作"
                : "Strictly read-only inspection; no terminate or priority actions"
            }
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            {isZh ? "纯只读" : "Read-Only"}
          </span>
        </div>
      </div>

      {/* 主体：左侧可排序热力表格 + 右侧深度检查抽屉 */}
      <div className={`proc-main-split${selectedPid !== null ? " has-drawer" : ""}`}>
        <div className="proc-table-card panel" {...freezeProps}>
          {listError ? (
            <div className="proc-empty-state is-error">
              {isZh ? `无法读取进程列表：${listError}` : `Failed to load processes: ${listError}`}
            </div>
          ) : listLoading ? (
            <div className="proc-empty-state">
              {isZh ? "正在采样实时进程信息..." : "Sampling live processes..."}
            </div>
          ) : displayRows.length === 0 ? (
            <div className="proc-empty-state">
              {isZh ? "没有匹配的进程，请尝试放宽筛选或清空搜索词。" : "No matching processes found."}
            </div>
          ) : (
            <div className="proc-table-scroll">
              <table className="proc-table">
                <thead>
                  <tr>
                    {sortColumns.map((col) => {
                      const activeSort = sortBy === col.key;
                      return (
                        <th key={col.key} className={`align-${col.align}${activeSort ? " is-sorted" : ""}`}>
                          <button
                            type="button"
                            className="proc-sort-btn"
                            onClick={() => setSortBy(col.key)}
                          >
                            {col.totalHint ? <span className="proc-th-total">{col.totalHint}</span> : <span className="proc-th-total">&nbsp;</span>}
                            <span className="proc-th-label">
                              {col.label}
                              {activeSort ? <i className="proc-sort-caret">▾</i> : null}
                            </span>
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {displayRows.map((item) => {
                    const isSelected =
                      selectedPid !== null &&
                      (item.pid === selectedPid || (groupByName && item.pids.includes(selectedPid)));
                    const cpuHeat = heatLevelClass("cpu", item.cpu_percent);
                    const memHeat = heatLevelClass("mem", item.memory_percent);
                    const readHeat = heatLevelClass("io", item.disk_read_kb_s);
                    const writeHeat = heatLevelClass("io", item.disk_write_kb_s);
                    return (
                      <tr
                        key={getRowKey(item)}
                        className={isSelected ? "is-selected" : ""}
                        onClick={() => handleSelectRow(item)}
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleSelectRow(item);
                          }
                        }}
                      >
                        <td className="proc-cell-name">
                          <div className="proc-name-wrap">
                            <span className="proc-name-text" title={item.name}>
                              {item.name}
                            </span>
                            {item.process_count > 1 ? (
                              <span className="proc-group-pill">×{item.process_count}</span>
                            ) : null}
                            {item.ai_tag ? (
                              <span className="proc-ai-tag">{item.ai_tag}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="align-right proc-mono-muted">{item.pid}</td>
                        <td className={`align-right proc-heat-cell ${cpuHeat}`}>
                          {item.cpu_percent >= 0.1 ? `${item.cpu_percent.toFixed(1)}%` : "0%"}
                        </td>
                        <td className={`align-right proc-heat-cell ${memHeat}`}>
                          {formatMemMb(item.memory_mb)}
                        </td>
                        <td className={`align-right proc-heat-cell ${readHeat}`}>
                          {formatKbRate(item.disk_read_kb_s)}
                        </td>
                        <td className={`align-right proc-heat-cell ${writeHeat}`}>
                          {formatKbRate(item.disk_write_kb_s)}
                        </td>
                        <td className="align-right proc-mono-muted">{item.num_threads}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 右侧纯只读进程检查面板（Argus 风格详情抽屉：概况 / 打开文件 / 网络连接 / 线程） */}
        {selectedPid !== null ? (
          <aside className="proc-drawer panel" aria-label={isZh ? "进程只读详情" : "Read-only Process Details"}>
            <header className="proc-drawer-header">
              <div className="proc-drawer-title-group">
                <div className="proc-drawer-name-row">
                  <h3 title={inspectData?.basic.name || `PID ${selectedPid}`}>
                    {inspectData?.basic.name || `PID ${selectedPid}`}
                  </h3>
                  {inspectData?.basic.ai_tag ? (
                    <span className="proc-ai-tag">{inspectData.basic.ai_tag}</span>
                  ) : null}
                </div>
                <div className="proc-drawer-sub-row">
                  <span className="proc-mono-muted">PID {selectedPid}</span>
                  {inspectData?.basic.status ? (
                    <span className={`proc-status-chip is-${inspectData.basic.status}`}>
                      {inspectData.basic.status}
                    </span>
                  ) : null}
                  {inspectData?.basic.is_self ? (
                    <span className="proc-self-chip">NeuroDeck</span>
                  ) : null}
                </div>
              </div>

              <div className="proc-drawer-actions">
                <button
                  type="button"
                  className="proc-icon-btn"
                  onClick={() => void handleCopySummary()}
                  disabled={!inspectData}
                  title={isZh ? "复制进程只读诊断摘要" : "Copy diagnostic summary"}
                >
                  {copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制" : "Copy"}
                </button>
                <button
                  type="button"
                  className="proc-icon-btn"
                  onClick={() => {
                    setSelectedPid(null);
                    setSelectedGroupPids([]);
                  }}
                  aria-label={isZh ? "关闭详情面板" : "Close inspector"}
                >
                  ✕
                </button>
              </div>
            </header>

            {selectedGroupPids.length > 1 ? (
              <div className="proc-group-pid-bar">
                <span>{isZh ? `同组进程 (${selectedGroupPids.length})：` : `Group PIDs (${selectedGroupPids.length}):`}</span>
                <div className="proc-group-pid-list">
                  {selectedGroupPids.slice(0, 8).map((gpid) => (
                    <button
                      key={gpid}
                      type="button"
                      className={gpid === selectedPid ? "is-active" : ""}
                      onClick={() => setSelectedPid(gpid)}
                    >
                      {gpid}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 迷你实时双曲线：CPU + 内存 */}
            {inspectData ? (
              <div className="proc-drawer-mini-grid">
                <DrawerMiniChart
                  label="CPU"
                  valueText={`${inspectData.basic.cpu_percent.toFixed(1)}%`}
                  values={drawerCpuSeries}
                  maxVal={drawerCpuMax}
                  color="var(--v-cyan)"
                  uid={`${uid}-d-cpu`}
                />
                <DrawerMiniChart
                  label={isZh ? "内存 (RSS)" : "Memory (RSS)"}
                  valueText={formatMemMb(inspectData.basic.memory_rss_mb)}
                  values={drawerMemSeries}
                  maxVal={drawerMemMax}
                  color="var(--v-purple)"
                  uid={`${uid}-d-mem`}
                />
              </div>
            ) : null}

            {/* 4 个只读明细子标签 */}
            <div className="proc-drawer-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "overview"}
                className={drawerTab === "overview" ? "is-active" : ""}
                onClick={() => setDrawerTab("overview")}
              >
                {isZh ? "概况" : "Overview"}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "files"}
                className={drawerTab === "files" ? "is-active" : ""}
                onClick={() => setDrawerTab("files")}
              >
                {isZh ? "打开文件" : "Files"}
                {inspectData ? <small>{inspectData.open_files.total}</small> : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "connections"}
                className={drawerTab === "connections" ? "is-active" : ""}
                onClick={() => setDrawerTab("connections")}
              >
                {isZh ? "连接" : "Sockets"}
                {inspectData ? <small>{inspectData.connections.total}</small> : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "threads"}
                className={drawerTab === "threads" ? "is-active" : ""}
                onClick={() => setDrawerTab("threads")}
              >
                {isZh ? "线程" : "Threads"}
                {inspectData ? <small>{inspectData.threads.total}</small> : null}
              </button>
            </div>

            <div className="proc-drawer-body">
              {inspectLoading ? (
                <div className="proc-empty-state">
                  {isZh ? "正在读取进程只读详情..." : "Loading process details..."}
                </div>
              ) : inspectError && !inspectData ? (
                <div className="proc-empty-state is-error">
                  {isZh
                    ? `无法检查 PID ${selectedPid}（进程可能已退出或权限受限）`
                    : `Unable to inspect PID ${selectedPid} (exited or access denied)`}
                </div>
              ) : inspectData ? (
                <>
                  {drawerTab === "overview" ? (
                    <div className="proc-overview-body">
                      {inspectData.basic.access_limited ? (
                        <div className="proc-notice">
                          {isZh
                            ? "当前为标准权限只读模式，部分系统级字段受操作系统访问控制保护。"
                            : "Standard-privilege read-only mode: some OS-protected fields are restricted."}
                        </div>
                      ) : null}

                      <dl className="proc-kv-list">
                        <div>
                          <dt>PID</dt>
                          <dd>{inspectData.basic.pid}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "父进程" : "Parent"}</dt>
                          <dd>
                            {inspectData.basic.ppid > 0 ? (
                              <button
                                type="button"
                                className="proc-link-btn"
                                onClick={() => handleInspectDirectPid(inspectData.basic.ppid)}
                              >
                                {inspectData.basic.parent_name
                                  ? `${inspectData.basic.parent_name} (${inspectData.basic.ppid})`
                                  : `PID ${inspectData.basic.ppid}`}
                              </button>
                            ) : (
                              "—"
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>{isZh ? "子进程数" : "Children"}</dt>
                          <dd>{inspectData.basic.children_count}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "启动时间" : "Started"}</dt>
                          <dd>{formatDateTime(inspectData.basic.create_time)}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "运行时长" : "Uptime"}</dt>
                          <dd>{formatDuration(inspectData.basic.uptime_seconds, i18n.resolvedLanguage)}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "用户" : "User"}</dt>
                          <dd title={inspectData.basic.username}>{inspectData.basic.username || "—"}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "优先级 (Nice)" : "Priority (Nice)"}</dt>
                          <dd>{inspectData.basic.nice !== null ? String(inspectData.basic.nice) : "—"}</dd>
                        </div>
                        <div>
                          <dt>{isZh ? "线程 / 句柄" : "Threads / Handles"}</dt>
                          <dd>
                            {inspectData.basic.num_threads}
                            {inspectData.basic.num_handles != null ? ` / ${inspectData.basic.num_handles}` : ""}
                          </dd>
                        </div>
                        <div>
                          <dt>{isZh ? "物理 / 虚拟内存" : "RSS / VMS"}</dt>
                          <dd>
                            {formatMemMb(inspectData.basic.memory_rss_mb)} / {formatMemMb(inspectData.basic.memory_vms_mb)}
                          </dd>
                        </div>
                        <div>
                          <dt>{isZh ? "累计磁盘读 / 写" : "Cumulative R / W"}</dt>
                          <dd>
                            {inspectData.basic.io_read_mb !== null && inspectData.basic.io_write_mb !== null
                              ? `${inspectData.basic.io_read_mb.toFixed(1)} MB / ${inspectData.basic.io_write_mb.toFixed(1)} MB`
                              : "—"}
                          </dd>
                        </div>
                      </dl>

                      {inspectData.basic.children.length > 0 ? (
                        <div className="proc-code-block">
                          <span className="proc-code-label">
                            {isZh ? "活跃子进程（点击跳转检查）" : "Active Child Processes (click to inspect)"}
                          </span>
                          <div className="proc-children-chips">
                            {inspectData.basic.children.map((child) => (
                              <button
                                key={child.pid}
                                type="button"
                                className="proc-child-chip"
                                onClick={() => handleInspectDirectPid(child.pid)}
                              >
                                <strong>{child.name}</strong>
                                <span>
                                  #{child.pid} · {formatMemMb(child.memory_mb)}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {inspectData.basic.exe ? (
                        <div className="proc-code-block">
                          <span className="proc-code-label">{isZh ? "可执行文件" : "Executable"}</span>
                          <code>{inspectData.basic.exe}</code>
                        </div>
                      ) : null}

                      {inspectData.basic.cwd ? (
                        <div className="proc-code-block">
                          <span className="proc-code-label">{isZh ? "工作目录" : "Working Directory"}</span>
                          <code>{inspectData.basic.cwd}</code>
                        </div>
                      ) : null}

                      <div className="proc-code-block">
                        <span className="proc-code-label">
                          {isZh ? "命令行（敏感密钥已自动脱敏）" : "Command Line (secrets redacted)"}
                        </span>
                        <code>{inspectData.basic.cmdline_preview || "—"}</code>
                      </div>
                    </div>
                  ) : null}

                  {drawerTab === "files" ? (
                    <div className="proc-list-body">
                      {inspectData.open_files.access_denied ? (
                        <div className="proc-notice">
                          {isZh
                            ? "无权限枚举该进程的打开文件句柄（标准非提权只读限制）。"
                            : "Access denied while listing open files for this process."}
                        </div>
                      ) : inspectData.open_files.items.length === 0 ? (
                        <div className="proc-empty-state">
                          {isZh ? "未检测到已打开的普通文件句柄" : "No open regular files detected"}
                        </div>
                      ) : (
                        <>
                          {inspectData.open_files.truncated ? (
                            <div className="proc-notice">
                              {isZh
                                ? `仅展示前 ${inspectData.open_files.items.length} / ${inspectData.open_files.total} 个打开文件`
                                : `Showing first ${inspectData.open_files.items.length} of ${inspectData.open_files.total} open files`}
                            </div>
                          ) : null}
                          <ul className="proc-file-list">
                            {inspectData.open_files.items.map((f, idx) => (
                              <li key={`${f.fd}-${idx}`}>
                                <span className="proc-fd-pill">{f.fd >= 0 ? `fd ${f.fd}` : "handle"}</span>
                                <code title={f.path}>{f.path}</code>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </div>
                  ) : null}

                  {drawerTab === "connections" ? (
                    <div className="proc-list-body">
                      {inspectData.connections.access_denied ? (
                        <div className="proc-notice">
                          {isZh
                            ? "无权限枚举该进程的网络连接（标准非提权只读限制）。"
                            : "Access denied while listing network sockets for this process."}
                        </div>
                      ) : inspectData.connections.items.length === 0 ? (
                        <div className="proc-empty-state">
                          {isZh ? "当前无活跃 TCP / UDP 套接字连接" : "No active TCP / UDP sockets"}
                        </div>
                      ) : (
                        <table className="proc-mini-table">
                          <thead>
                            <tr>
                              <th>{isZh ? "协议" : "Proto"}</th>
                              <th>{isZh ? "本地" : "Local"}</th>
                              <th>{isZh ? "远程" : "Remote"}</th>
                              <th>{isZh ? "状态" : "State"}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {inspectData.connections.items.map((conn, idx) => (
                              <tr key={`${conn.fd}-${conn.laddr}-${idx}`}>
                                <td className="proc-mono-muted">
                                  {conn.type}
                                  <small className="proc-fam-tag">{conn.family}</small>
                                </td>
                                <td className="proc-addr-cell" title={conn.laddr}>
                                  {conn.laddr}
                                </td>
                                <td className="proc-addr-cell" title={conn.raddr || "—"}>
                                  {conn.raddr || "—"}
                                </td>
                                <td>
                                  <span
                                    className={`proc-sock-state ${
                                      conn.status === "LISTEN"
                                        ? "is-listen"
                                        : conn.status === "ESTABLISHED"
                                          ? "is-estab"
                                          : ""
                                    }`}
                                  >
                                    {conn.status || "—"}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  ) : null}

                  {drawerTab === "threads" ? (
                    <div className="proc-list-body">
                      {inspectData.threads.access_denied ? (
                        <div className="proc-notice">
                          {isZh
                            ? "无权限读取该进程的线程时间片明细。"
                            : "Access denied while listing threads for this process."}
                        </div>
                      ) : inspectData.threads.items.length === 0 ? (
                        <div className="proc-empty-state">
                          {isZh ? "暂无线程明细数据" : "No thread breakdown available"}
                        </div>
                      ) : (
                        <>
                          {inspectData.threads.truncated ? (
                            <div className="proc-notice">
                              {isZh
                                ? `按累计 CPU 时间展示前 ${inspectData.threads.items.length} / ${inspectData.threads.total} 个线程`
                                : `Showing top ${inspectData.threads.items.length} of ${inspectData.threads.total} threads by CPU time`}
                            </div>
                          ) : null}
                          <table className="proc-mini-table">
                            <thead>
                              <tr>
                                <th>TID</th>
                                <th className="align-right">{isZh ? "用户态" : "User"}</th>
                                <th className="align-right">{isZh ? "内核态" : "Sys"}</th>
                                <th className="align-right">{isZh ? "总计" : "Total"}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {inspectData.threads.items.map((th) => (
                                <tr key={th.id}>
                                  <td className="proc-mono-muted">{th.id}</td>
                                  <td className="align-right">{th.user_time.toFixed(2)}s</td>
                                  <td className="align-right">{th.system_time.toFixed(2)}s</td>
                                  <td className="align-right">
                                    <strong>{th.total_time.toFixed(2)}s</strong>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </>
                      )}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
