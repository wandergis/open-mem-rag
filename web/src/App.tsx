import { useCallback, useEffect, useState } from "react";
import {
  checkHealth,
  getConfig,
  listDocuments,
  type DocumentInfo,
  type PublicConfig
} from "./api";
import { Sidebar, type View } from "./components/Sidebar";
import { Toast, type ToastState } from "./components/Toast";
import { ChatView } from "./views/ChatView";
import { LibraryView } from "./views/LibraryView";
import { MemoryView } from "./views/MemoryView";
import { SettingsView } from "./views/SettingsView";

function usePersistentState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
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
  const [userId, setUserId] = usePersistentState("omr.userId", "demo-user");
  const [useMemory, setUseMemory] = usePersistentState("omr.useMemory", true);
  const [topK, setTopK] = usePersistentState("omr.topK", 6);
  const [theme, setTheme] = usePersistentState<"light" | "dark">("omr.theme", "light");

  const notify = useCallback(
    (tone: "success" | "error" | "info", message: string) => {
      setToast({ id: Date.now(), tone, message });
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
  }, [theme]);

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
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <div className="app">
      <Sidebar
        view={view}
        onNavigate={setView}
        documentsCount={documents.length}
        config={config}
        health={health}
        theme={theme}
        onToggleTheme={() => setTheme(theme === "light" ? "dark" : "light")}
      />

      <main className="main">
        <ChatView
          visible={view === "chat"}
          config={config}
          documentsCount={documents.length}
          userId={userId}
          useMemory={useMemory}
          topK={topK}
          onTopKChange={setTopK}
          onToggleMemory={() => setUseMemory(!useMemory)}
          onOpenLibrary={() => setView("library")}
          notify={notify}
        />

        {view === "library" ? (
          <LibraryView
            documents={documents}
            config={config}
            onRefresh={refreshDocuments}
            notify={notify}
          />
        ) : null}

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

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}