import { useEffect } from "react";
import type { DashboardView } from "../types/dashboard";

/** 与 VitalsHeader 导航栏顺序一致，供 Alt+1..9 与 [ / ] 循环切换视图。 */
export const HEADER_VIEW_ORDER: DashboardView[] = [
  "overview",
  "operations",
  "ollama",
  "llama",
  "codex",
  "antigravity",
  "claude_code",
  "opencode",
  "hardware",
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

interface UseShortcutsOptions {
  currentView: DashboardView;
  hudMode: boolean;
  onNavigate: (view: DashboardView) => void;
  onToggleHelp: () => void;
  onEscape: () => void;
}

/**
 * 全局键盘导航（参考 Argus 快捷键体系，适配浏览器保留键）：
 * - Alt+1..9：按顶栏顺序直达视图
 * - [ / ]：切换到上一个 / 下一个视图
 * - /：聚焦当前页面内的搜索或筛选输入框
 * - ?：开关快捷键速查弹窗
 * - Esc：关闭当前弹窗或浮层
 */
export function useShortcuts({
  currentView,
  hudMode,
  onNavigate,
  onToggleHelp,
  onEscape,
}: UseShortcutsOptions): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onEscape();
        return;
      }

      if (isEditableTarget(e.target)) return;

      // Alt+1..9 切换主导航视图（浏览器常保留 Ctrl+1..9 用于标签页切换）
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const idx = Number(e.key) - 1;
        if (Number.isInteger(idx) && idx >= 0 && idx < HEADER_VIEW_ORDER.length) {
          e.preventDefault();
          onNavigate(HEADER_VIEW_ORDER[idx]);
          return;
        }
      }

      if (hudMode || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        const currentIdx = HEADER_VIEW_ORDER.indexOf(currentView);
        const safeIdx = currentIdx >= 0 ? currentIdx : 0;
        const delta = e.key === "]" ? 1 : -1;
        const nextIdx = (safeIdx + delta + HEADER_VIEW_ORDER.length) % HEADER_VIEW_ORDER.length;
        onNavigate(HEADER_VIEW_ORDER[nextIdx]);
        return;
      }

      if (e.key === "/") {
        const input = document.querySelector<HTMLInputElement>(
          'main input[type="search"], main input[type="text"], main input:not([type]), main .ops-search-input',
        );
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        onToggleHelp();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [currentView, hudMode, onNavigate, onToggleHelp, onEscape]);
}
