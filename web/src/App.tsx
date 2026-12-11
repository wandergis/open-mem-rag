import {
  Brain,
  LibraryBig,
  MessageSquareText,
  Network,
  Palette,
  Plus,
  RefreshCw,
  Settings,
  Upload
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  checkHealth,
  getConfig,
  listDocuments,
  type DocumentInfo,
  type PublicConfig
} from "./api";
import { CommandPalette, type CommandAction } from "./components/CommandPalette";
import { Sidebar, type View } from "./components/Sidebar";
import { Toast, type ToastState } from "./components/Toast";
import { nextTheme, normalizeTheme, themeOption, type Theme } from "./theme";
import { ChatView } from "./views/ChatView";
import { LibraryView } from "./views/LibraryView";
import { MemoryView } from "./views/MemoryView";
import { SettingsView } from "./views/SettingsView";
import { WikiView } from "./views/WikiView";

function usePersistentState<T>(
  key: string,
  initial: T,
  normalize?: (value: unknown) => T
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return initial;
      const parsed = JSON.parse(raw) as unknown;
      return normalize ? normalize(parsed) : (parsed as T);
    } catch {
      return initial;
    }
  });

  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage may be unavailable in private mode.
      }
    },
    [key]
  );

  return [value, update];
}

export function App() {
  const [view, setView] = useState<View>("chat");
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [health, setHealth] = useState<boolean | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [hiddenDocumentIds, setHiddenDocumentIds] = useState<Set<string>>(() => new Set());
  const [commandOpen, setCommandOpen] = useState(false);
  const [chatCommand, setChatCommand] = useState<{ type: "new" | "focus"; seq: number } | null>(
    null
  );
  const [uploadSignal, setUploadSignal] = useState(0);
  const [userId, setUserId] = usePersistentState("omr.userId", "demo-user");
  const [useMemory, setUseMemory] = usePersistentState("omr.useMemory", true);
  const [topK, setTopK] = usePersistentState("omr.topK", 6);
  const [theme, setTheme] = usePersistentState<Theme>("omr.theme", "jade", normalizeTheme);

  const notify = useCallback(
    (
      tone: "success" | "error" | "info",
      message: string,
      action?: { label: string; onClick: () => void },
      duration = 4200
    ) => {
      setToast({ id: Date.now(), tone, message, action, duration });
    },
    []
  );

  const refreshDocuments = useCallback(async () => {
    try {
      setDocuments(await listDocuments());
    } catch (caught) {
      notify("error", caught instanceof Error ? caught.message : String(caught));
    }
  }, [notify]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", themeOption(theme).metaColor);
  }, [theme]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    void (async () => {
      const [configResult, documentsResult, healthResult] = await Promise.allSettled([
        getConfig(),
        listDocuments(),
        checkHealth()
      ]);
      if (configResult.status === "fulfilled") setConfig(configResult.value);
      if (documentsResult.status === "fulfilled") setDocuments(documentsResult.value);
      setHealth(healthResult.status === "fulfilled" ? healthResult.value : false);
    })();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void checkHealth().then(setHealth);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (view === "library") void refreshDocuments();
  }, [refreshDocuments, view]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.duration ?? 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const setDocumentHidden = useCallback((id: string, hidden: boolean) => {
    setHiddenDocumentIds((current) => {
      const next = new Set(current);
      if (hidden) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }, []);

  const visibleDocuments = useMemo(
    () => documents.filter((document) => !hiddenDocumentIds.has(document.id)),
    [documents, hiddenDocumentIds]
  );

  const cycleTheme = () => setTheme(nextTheme(theme));

  const commandActions: CommandAction[] = [
    {
      id: "new-chat",
      label: "新建会话",
      hint: "开始一轮新的问答，资料库保持不变",
      icon: <Plus size={16} />,
      keywords: "对话 chat new",
      run: () => {
        setView("chat");
        setChatCommand({ type: "new", seq: Date.now() });
      }
    },
    {
      id: "upload",
      label: "上传资料",
      hint: "打开资料库并选择文件",
      icon: <Upload size={16} />,
      keywords: "文件 pdf 文档 ingest",
      run: () => {
        setView("library");
        setUploadSignal((value) => value + 1);
      }
    },
    {
      id: "chat",
      label: "打开问答",
      hint: "回到引用问答工作台",
      icon: <MessageSquareText size={16} />,
      keywords: "对话 chat",
      run: () => setView("chat")
    },
    {
      id: "library",
      label: "打开资料库",
      hint: "查看、上传和删除资料",
      icon: <LibraryBig size={16} />,
      keywords: "文档 library",
      run: () => setView("library")
    },
    {
      id: "wiki",
      label: "打开 Wiki",
      hint: "Markdown 笔记、双链与知识图谱",
      icon: <Network size={16} />,
      keywords: "wiki obsidian 双链 图谱 笔记",
      run: () => setView("wiki")
    },
    {
      id: "memory",
      label: "打开记忆",
      hint: "查看当前用户的长期偏好",
      icon: <Brain size={16} />,
      keywords: "mem0 preference",
      run: () => setView("memory")
    },
    {
      id: "settings",
      label: "打开设置",
      hint: "主题、用户 ID 和服务端配置",
      icon: <Settings size={16} />,
      keywords: "配置 theme",
      run: () => setView("settings")
    },
    {
      id: "theme",
      label: `切换主题：${themeOption(theme).label} → ${themeOption(nextTheme(theme)).label}`,
      hint: "纸白、墨黑、青瓷、炭火四种主题",
      icon: <Palette size={16} />,
      keywords: "颜色 暗色 亮色 theme",
      run: () => setTheme(nextTheme(theme))
    },
    {
      id: "refresh",
      label: "刷新资料库",
      hint: "重新读取文档列表",
      icon: <RefreshCw size={16} />,
      keywords: "刷新 sync",
      run: () => {
        void refreshDocuments();
        notify("info", "正在刷新资料库");
      }
    },
    {
      id: "focus-composer",
      label: "聚焦输入框",
      hint: "回到对话并准备提问",
      icon: <MessageSquareText size={16} />,
      keywords: "输入 focus 提问",
      run: () => {
        setView("chat");
        setChatCommand({ type: "focus", seq: Date.now() });
      }
    }
  ];

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        跳到主内容
      </a>

      <Sidebar
        view={view}
        onNavigate={setView}
        onOpenCommand={() => setCommandOpen(true)}
        documentsCount={visibleDocuments.length}
        config={config}
        health={health}
        theme={theme}
        onCycleTheme={cycleTheme}
      />

      <main className="main" id="main" tabIndex={-1}>
        <ChatView
          visible={view === "chat"}
          config={config}
          documentsCount={visibleDocuments.length}
          userId={userId}
          useMemory={useMemory}
          topK={topK}
          commandSignal={chatCommand}
          onTopKChange={setTopK}
          onToggleMemory={() => setUseMemory(!useMemory)}
          onOpenLibrary={() => setView("library")}
          notify={notify}
        />

        <LibraryView
          visible={view === "library"}
          documents={documents}
          config={config}
          uploadSignal={uploadSignal}
          hiddenIds={hiddenDocumentIds}
          onRefresh={refreshDocuments}
          onDocumentHidden={setDocumentHidden}
          notify={notify}
        />

        <WikiView visible={view === "wiki"} notify={notify} />

        {view === "memory" ? <MemoryView userId={userId} notify={notify} /> : null}

        {view === "settings" ? (
          <SettingsView
            config={config}
            userId={userId}
            onUserIdChange={setUserId}
            useMemory={useMemory}
            onUseMemoryChange={setUseMemory}
            topK={topK}
            onTopKChange={setTopK}
            theme={theme}
            onThemeChange={setTheme}
            notify={notify}
          />
        ) : null}
      </main>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        actions={commandActions}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}