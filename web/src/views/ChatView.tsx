import {
  ArrowUp,
  BookOpen,
  Brain,
  Check,
  Copy,
  CornerDownRight,
  FileText,
  Loader2,
  Plus,
  PanelRight,
  Quote,
  RefreshCw,
  Square,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  addMemory,
  deleteMemory,
  listMemories,
  streamChat,
  type MemoryItem,
  type PublicConfig,
  type Source
} from "../api";
import { Markdown } from "../components/Markdown";
import { cleanSnippet, cx, extractCitations, formatDate, makeId, scoreLabel } from "../util";

const PdfCitationViewer = lazy(() => import("../components/PdfCitationViewer"));

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  citations?: number[];
}

interface ChatViewProps {
  visible: boolean;
  config: PublicConfig | null;
  documentsCount: number;
  userId: string;
  useMemory: boolean;
  topK: number;
  commandSignal: { type: "new" | "focus"; seq: number } | null;
  onTopKChange: (value: number) => void;
  onToggleMemory: () => void;
  onOpenLibrary: () => void;
  notify: (
    tone: "success" | "error" | "info",
    message: string,
    action?: { label: string; onClick: () => void },
    duration?: number
  ) => void;
}

const PROMPTS = [
  "退款政策包含哪些条件？",
  "发票类型和开票要求是什么？",
  "物流时效怎么计算？"
];

function citationSearchText(source: Source): string {
  const raw = (source.text || source.snippet)
    .replace(/<!--.*?-->/g, " ")
    .replace(/[#>*`_|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return raw.slice(0, 36);
}

export function ChatView({
  visible,
  config,
  documentsCount,
  userId,
  useMemory,
  topK,
  commandSignal,
  onTopKChange,
  onToggleMemory,
  onOpenLibrary,
  notify
}: ChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [rewrite, setRewrite] = useState<{ original: string; query: string } | null>(null);
  const [selectedSource, setSelectedSource] = useState<number | null>(null);
  const [viewerSource, setViewerSource] = useState<Source | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"sources" | "memories">("sources");
  const [draft, setDraft] = useState("");
  const [sessionId, setSessionId] = useState(() => makeId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showInspector, setShowInspector] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const consumedCommand = useRef(0);

  const loadMemories = useCallback(async () => {
    if (!userId.trim()) {
      setMemories([]);
      return;
    }
    try {
      setMemories(await listMemories(userId.trim()));
    } catch {
      // The chat stream will show the underlying service error.
    }
  }, [userId]);

  useEffect(() => {
    if (visible) void loadMemories();
  }, [loadMemories, visible]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  useEffect(() => {
    if (!visible) return;
    // Auto-focus is handy with a mouse and keyboard, but on touch screens it
    // opens the keyboard and can trigger browser zoom when switching tabs.
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    textareaRef.current?.focus();
  }, [visible]);

  const appendToken = (assistantId: string, token: string) => {
    setMessages((current) =>
      current.map((message) =>
        message.id === assistantId ? { ...message, content: message.content + token } : message
      )
    );
  };

  const send = async (prompt?: string) => {
    const query = (prompt ?? draft).trim();
    if (!query || busy) return;

    setDraft("");
    setError(null);
    setLastQuery(query);
    setBusy(true);
    setSources([]);
    setMemories([]);
    setRewrite(null);
    setSelectedSource(null);
    setInspectorTab("sources");

    const assistantId = makeId();
    setMessages((current) => [
      ...current,
      { id: makeId(), role: "user", content: query },
      { id: assistantId, role: "assistant", content: "", streaming: true }
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      for await (const event of streamChat(
        {
          query,
          sessionId,
          userId: userId.trim() || undefined,
          topK,
          useMemory
        },
        controller.signal
      )) {
        if (event.type === "sources") {
          setSources(event.sources);
          setMemories(event.memories);
          setRewrite(event.rewrite ?? null);
          setInspectorTab(event.sources.length > 0 ? "sources" : "memories");
          if (event.sources.length > 0) setSelectedSource(event.sources[0]?.index ?? null);
        } else if (event.type === "token") {
          appendToken(assistantId, event.token);
        } else if (event.type === "done") {
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    streaming: false,
                    citations: event.citations.valid
                  }
                : message
            )
          );
          window.setTimeout(() => void loadMemories(), 2500);
        } else if (event.type === "error") {
          throw new Error(`${event.code}: ${event.message}`);
        }
      }
    } catch (caught) {
      const aborted = caught instanceof DOMException && caught.name === "AbortError";
      if (aborted) {
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId && message.streaming
              ? { ...message, streaming: false, content: message.content || "已停止。" }
              : message
          )
        );
      } else {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        setMessages((current) =>
          current.map((item) =>
            item.id === assistantId && !item.content
              ? { ...item, streaming: false, content: "这次请求没有完成，请检查模型服务后重试。" }
              : item
          )
        );
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const newSession = () => {
    abortRef.current?.abort();
    setMessages([]);
    setSources([]);
    setMemories([]);
    setRewrite(null);
    setSelectedSource(null);
    setViewerSource(null);
    setError(null);
    setSessionId(makeId());
    setShowInspector(false);
  };

  const copyAnswer = async (message: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId(null), 1400);
    } catch {
      notify("error", "复制失败，请手动选择文本");
    }
  };

  const removeMemory = async (memory: MemoryItem) => {
    setMemories((current) => current.filter((item) => item.id !== memory.id));
    try {
      await deleteMemory(userId, memory.id);
      notify("success", "记忆已删除", {
        label: "撤销",
        onClick: () => {
          void restoreMemory(memory);
        }
      }, 6000);
    } catch (caught) {
      setMemories((current) =>
        current.some((item) => item.id === memory.id) ? current : [memory, ...current]
      );
      notify("error", caught instanceof Error ? caught.message : String(caught));
    }
  };

  const restoreMemory = async (memory: MemoryItem) => {
    setMemories((current) =>
      current.some((item) => item.id === memory.id) ? current : [memory, ...current]
    );
    try {
      await addMemory(userId, memory.text);
      await loadMemories();
      notify("success", "记忆已恢复");
    } catch (caught) {
      setMemories((current) => current.filter((item) => item.id !== memory.id));
      notify("error", caught instanceof Error ? caught.message : String(caught));
    }
  };

  useEffect(() => {
    if (!commandSignal || commandSignal.seq === consumedCommand.current) return;
    consumedCommand.current = commandSignal.seq;
    if (!visible) return;
    if (commandSignal.type === "new") {
      newSession();
    } else {
      textareaRef.current?.focus();
    }
  }, [commandSignal, visible]);

  useEffect(() => {
    if (!visible) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && showInspector) {
        setShowInspector(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [showInspector, visible]);

  const activeSource = sources.find((source) => source.index === selectedSource) ?? null;

  return (
    <section
      className={cx("chat-view view", visible && "is-visible", showInspector && "show-inspector")}
      aria-hidden={!visible}
    >
      <header className="view-head">
        <div>
          <p className="eyebrow">CONVERSATION / 本地知识库</p>
          <h1>问答工作台</h1>
          <p className="lede">
            {documentsCount > 0
              ? `${documentsCount} 份资料已索引，问题会先检索再回答。`
              : "先上传一份资料，再开始提问。"}
          </p>
        </div>
        <div className="head-actions">
          <span className="model-badge" title="当前对话模型">
            <span className="model-dot" />
            {config?.chat.model ?? "模型加载中"}
          </span>
          <button type="button" className="btn btn-ghost" onClick={newSession}>
            <Plus size={15} />
            新会话
          </button>
          <button
            type="button"
            className="btn btn-ghost mobile-inspector-toggle"
            aria-expanded={showInspector}
            aria-controls="chat-inspector"
            onClick={() => setShowInspector((open) => !open)}
          >
            <PanelRight size={15} />
            资料 {sources.length}
          </button>
        </div>
      </header>

      <div className="chat-body">
        <div className="chat-main">
          <div className="message-scroll" aria-live="polite">
            {messages.length === 0 ? (
              <div className="chat-empty">
                <div className="empty-mark" aria-hidden="true">
                  問
                </div>
                <p className="eyebrow">ASK YOUR LIBRARY</p>
                <h2>向你的资料提问</h2>
                <p>
                  {documentsCount === 0
                    ? "资料库还是空的。先上传一份文件，索引完成后就能在这里带引用提问。"
                    : "回答会带引用编号，右侧可以展开原文、页码和召回分数。"}
                </p>
                {documentsCount === 0 ? (
                  <div className="empty-context">
                    <Upload size={15} />
                    <span>建议先上传制度、合同或产品手册，索引通常需要几秒到几分钟。</span>
                  </div>
                ) : (
                  <div className="prompt-list">
                    {PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="prompt-chip"
                        onClick={() => void send(prompt)}
                      >
                        <Quote size={13} />
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}
                <button type="button" className="text-link" onClick={onOpenLibrary}>
                  <BookOpen size={14} />
                  {documentsCount === 0 ? "上传资料" : "打开资料库"}
                </button>
              </div>
            ) : (
              messages.map((message) => (
                <article key={message.id} className={cx("message", `message-${message.role}`)}>
                  <div className="message-head">
                    <span>{message.role === "user" ? "你" : "助手"}</span>
                    {message.role === "assistant" && message.content ? (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="复制回答"
                        onClick={() => void copyAnswer(message)}
                      >
                        {copiedId === message.id ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    ) : null}
                  </div>
                  {message.role === "assistant" ? (
                    <div className="message-body">
                      {message.content ? (
                        <Markdown>{message.content}</Markdown>
                      ) : (
                        <div className="thinking">
                          <Loader2 size={15} className="spin" />
                          正在检索资料并组织回答
                        </div>
                      )}
                      {message.streaming ? <span className="caret" aria-hidden="true" /> : null}
                      {message.citations && message.citations.length > 0 ? (
                        <div className="citation-row">
                          <span>引用</span>
                          {message.citations.map((index) => (
                            <button
                              key={index}
                              type="button"
                              className={cx(
                                "citation",
                                selectedSource === index && "is-active"
                              )}
                              onClick={() => {
                                setInspectorTab("sources");
                                setSelectedSource(index);
                                setShowInspector(true);
                              }}
                            >
                              {index}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="message-body user-body">{message.content}</div>
                  )}
                </article>
              ))
            )}
            {error ? (
              <div className="inline-error" role="alert">
                <span>{error}</span>
                <button type="button" className="text-link" onClick={() => void send(lastQuery)}>
                  重试
                </button>
              </div>
            ) : null}
            <div ref={bottomRef} />
          </div>

          <div className="composer-shell">
            <div className="composer">
              <textarea
                ref={textareaRef}
                id="chat-query"
                name="query"
                aria-keyshortcuts="Enter"
                value={draft}
                rows={2}
                placeholder="问一个问题，或粘贴需要总结的内容"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <div className="composer-bar">
                <div className="composer-tools">
                  <button
                    type="button"
                    className={cx("toggle-pill", useMemory && "is-on")}
                    onClick={onToggleMemory}
                    title="控制本轮是否召回和写入 mem0 记忆"
                  >
                    <Brain size={14} />
                    记忆 {useMemory ? "开" : "关"}
                  </button>
                  <label className="select-inline">
                    引用
                    <select
                      id="chat-top-k"
                      name="topK"
                      value={topK}
                      onChange={(event) => onTopKChange(Number(event.target.value))}
                    >
                      {[4, 6, 8, 10].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="composer-actions">
                  <span className="composer-hint">Enter 发送 · ⇧Enter 换行 · ⌘K 命令</span>
                  {busy ? (
                    <button type="button" className="btn btn-stop" onClick={stop}>
                      <Square size={13} fill="currentColor" />
                      停止
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary send-btn"
                      disabled={!draft.trim()}
                      onClick={() => void send()}
                    >
                      <ArrowUp size={16} />
                      发送
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        <aside className="inspector" id="chat-inspector">
          <div className="inspector-head">
            <div className="tabs" role="tablist" aria-label="引用与记忆">
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "sources"}
                className={cx("tab", inspectorTab === "sources" && "is-active")}
                onClick={() => setInspectorTab("sources")}
              >
                <BookOpen size={14} />
                资料
                <span className="tab-count">{sources.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === "memories"}
                className={cx("tab", inspectorTab === "memories" && "is-active")}
                onClick={() => {
                  setInspectorTab("memories");
                  void loadMemories();
                }}
              >
                <Brain size={14} />
                记忆
                <span className="tab-count">{memories.length}</span>
              </button>
            </div>
            {inspectorTab === "memories" ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="刷新记忆"
                onClick={() => void loadMemories()}
              >
                <RefreshCw size={14} />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn inspector-close"
              aria-label="关闭资料面板"
              onClick={() => setShowInspector(false)}
            >
              <X size={16} />
            </button>
          </div>

          <div className="inspector-scroll">
            {inspectorTab === "sources" && rewrite ? (
              <div className="rewrite-note" title={`原始问题：${rewrite.original}`}>
                <CornerDownRight size={13} />
                <span>
                  检索词：<strong>{rewrite.query}</strong>
                </span>
              </div>
            ) : null}
            {inspectorTab === "sources" ? (
              sources.length === 0 ? (
                <div className="panel-empty">
                  <Quote size={18} />
                  <strong>本轮还没有引用</strong>
                  <span>提问后会在这里显示命中的资料片段。</span>
                </div>
              ) : (
                <div className="source-list">
                  {sources.map((source) => (
                    <button
                      key={source.chunkId}
                      type="button"
                      className={cx(
                        "source-card",
                        selectedSource === source.index && "is-selected"
                      )}
                      onClick={() => setSelectedSource(source.index)}
                    >
                      <div className="source-top">
                        <span className="source-index">
                          {String(source.index).padStart(2, "0")}
                        </span>
                        <span className="source-doc">{source.docName}</span>
                        <span className="source-score" title="混合检索综合分">
                          {scoreLabel(source.score)}%
                        </span>
                      </div>
                      <div className="source-meta">
                        {source.pageNo ? `第 ${source.pageNo} 页` : "未标页码"}
                        <span>·</span>
                        {source.headingPath ?? "正文"}
                        {source.retrieval?.ftsRank ? (
                          <span className="source-kind">混合</span>
                        ) : null}
                      </div>
                      <p>{cleanSnippet(source.snippet)}</p>
                      <div className="score-bar" aria-hidden="true">
                        <span style={{ width: `${scoreLabel(source.score)}%` }} />
                      </div>
                    </button>
                  ))}
                {activeSource ? (
                  <details className="source-full">
                    <summary>查看第 {activeSource.index} 条完整片段</summary>
                    <pre>{activeSource.text}</pre>
                    <button
                      type="button"
                      className="source-open"
                      onClick={() => setViewerSource(activeSource)}
                    >
                      <FileText size={13} />
                      查看原文并定位
                    </button>
                    <div className="source-debug">
                      <span>向量排名 {activeSource.retrieval?.vectorRank ?? "—"}</span>
                      <span>关键词排名 {activeSource.retrieval?.ftsRank ?? "—"}</span>
                      <span>综合分 {scoreLabel(activeSource.score)}%</span>
                    </div>
                  </details>
                ) : null}
              </div>
              )
            ) : memories.length === 0 ? (
              <div className="panel-empty">
                <Brain size={18} />
                <strong>还没有召回记忆</strong>
                <span>告诉助手你的偏好，或在记忆页手动添加一条。</span>
              </div>
            ) : (
              <div className="memory-list">
                {memories.map((memory) => (
                  <div key={memory.id} className="memory-row">
                    <div className="memory-copy">
                      <p>{memory.text}</p>
                      <span>{formatDate(memory.createdAt)}</span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="删除记忆"
                      onClick={() => void removeMemory(memory)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {viewerSource ? (
        <Suspense
          fallback={createPortal(
            <div className="pdf-modal-backdrop">
              <div className="pdf-modal">
                <div className="pdf-loading">
                  <Loader2 size={18} className="spin" />
                  <span>正在加载原文查看器…</span>
                </div>
              </div>
            </div>,
            document.body
          )}
        >
          <PdfCitationViewer
            key={`${viewerSource.docId}:${viewerSource.chunkId}`}
            docId={viewerSource.docId}
            docName={viewerSource.docName}
            pageNo={viewerSource.pageNo}
            highlightText={citationSearchText(viewerSource)}
            fallbackText={viewerSource.text}
            onClose={() => setViewerSource(null)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}