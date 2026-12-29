import { useTranslation } from "react-i18next";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.resolvedLanguage?.startsWith("zh") ?? false;

  if (!open) return null;

  const items: Array<{ keys: string[]; desc: string }> = [
    { keys: ["Alt", "1–9"], desc: isZh ? "按顶栏顺序直达各监控视图" : "Jump to view by header tab order" },
    { keys: ["["], desc: isZh ? "切换到上一个视图" : "Previous view" },
    { keys: ["]"], desc: isZh ? "切换到下一个视图" : "Next view" },
    { keys: ["/"], desc: isZh ? "聚焦当前视图内的搜索/筛选输入框" : "Focus search / filter input in current view" },
    { keys: ["Ctrl"], desc: isZh ? "按住（或悬停）临时冻结实时表格行顺序" : "Hold (or hover) to freeze live table row order" },
    { keys: ["?"], desc: isZh ? "打开或关闭此快捷键速查弹窗" : "Toggle this keyboard shortcuts help" },
    { keys: ["Esc"], desc: isZh ? "关闭当前弹窗或退出 HUD 模式" : "Close active modal or exit HUD mode" },
  ];

  return (
    <div
      className="nd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="nd-modal-card shortcuts-modal-card">
        <header className="nd-modal-head">
          <div>
            <h2 id="shortcuts-modal-title">{isZh ? "键盘快捷键" : "Keyboard Shortcuts"}</h2>
            <p className="nd-modal-sub">
              {isZh ? "输入框聚焦时自动禁用单键快捷键" : "Single-key shortcuts pause while typing in inputs"}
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
        <div className="nd-modal-body">
          <ul className="shortcuts-list">
            {items.map((item) => (
              <li key={item.keys.join("+")} className="shortcut-row">
                <span className="shortcut-desc">{item.desc}</span>
                <span className="shortcut-keys">
                  {item.keys.map((k, idx) => (
                    <span key={k} className="shortcut-key-group">
                      {idx > 0 ? <span className="shortcut-plus">+</span> : null}
                      <kbd>{k}</kbd>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
