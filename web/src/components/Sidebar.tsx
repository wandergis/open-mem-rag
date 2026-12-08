import {
  Brain,
  LibraryBig,
  MessageSquareText,
  Moon,
  SlidersHorizontal,
  Sun
} from "lucide-react";
import type { PublicConfig } from "../api";
import { cx } from "../util";

export type View = "chat" | "library" | "memory" | "settings";

const NAV: Array<{ id: View; label: string; icon: typeof MessageSquareText }> = [
  { id: "chat", label: "对话", icon: MessageSquareText },
  { id: "library", label: "资料库", icon: LibraryBig },
  { id: "memory", label: "记忆", icon: Brain },
  { id: "settings", label: "设置", icon: SlidersHorizontal }
];

interface SidebarProps {
  view: View;
  onNavigate: (view: View) => void;
  documentsCount: number;
  config: PublicConfig | null;
  health: boolean | null;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

export function Sidebar({
  view,
  onNavigate,
  documentsCount,
  config,
  health,
  theme,
  onToggleTheme
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-seal" aria-hidden="true">
          墨
        </div>
        <div className="brand-text">
          <strong>OPEN MEM RAG</strong>
          <span>本地知识工作台</span>
        </div>
      </div>

      <nav className="nav" aria-label="主导航">
        {NAV.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={cx("nav-item", active && "is-active")}
              aria-current={active ? "page" : undefined}
              onClick={() => onNavigate(item.id)}
            >
              <span className="nav-dot" aria-hidden="true" />
              <Icon size={17} strokeWidth={1.8} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <div className="status-row">
          <span
            className={cx(
              "status-dot",
              health === true && "is-online",
              health === false && "is-offline"
            )}
          />
          <span>{health === false ? "服务离线" : health === null ? "检查服务" : "服务在线"}</span>
        </div>
        <div className="sidebar-meta">
          <span>{documentsCount} 份资料</span>
          <span>{config?.memory.backend === "mem0" ? "mem0" : "本地记忆"}</span>
        </div>
        <button type="button" className="theme-toggle" onClick={onToggleTheme}>
          {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          <span>{theme === "light" ? "切换暗色" : "切换亮色"}</span>
        </button>
      </div>
    </aside>
  );
}