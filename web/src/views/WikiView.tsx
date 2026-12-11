import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum
} from "d3-force";
import { diffLines } from "diff";
import {
  ArrowUpRight,
  Hash,
  Link2,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  applyWiki,
  createWikiNote,
  deleteDocument,
  getSourceNote,
  getWikiGraph,
  getWikiNote,
  getWikiRevision,
  listSourceNotes,
  listWikiNotes,
  listWikiRevisions,
  previewWiki,
  updateWikiNote,
  type SourceNote,
  type SourceNoteSummary,
  type WikiCompileDraft,
  type WikiGraph,
  type WikiGraphNode,
  type WikiNoteDetail,
  type WikiNoteSummary,
  type WikiRevision,
  type WikiRevisionSummary
} from "../api";
import { cx, formatDate } from "../util";

interface WikiViewProps {
  visible: boolean;
  notify: (
    tone: "success" | "error" | "info",
    message: string,
    action?: { label: string; onClick: () => void },
    duration?: number
  ) => void;
}

export function WikiView({ visible, notify }: WikiViewProps) {
  const [notes, setNotes] = useState<WikiNoteSummary[]>([]);
  const [graph, setGraph] = useState<WikiGraph>({ nodes: [], edges: [] });
  const [sourceNotes, setSourceNotes] = useState<SourceNoteSummary[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [sourceNote, setSourceNote] = useState<SourceNote | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState<WikiNoteDetail | null>(null);
  const [tab, setTab] = useState<"note" | "sources" | "graph">("note");
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [compileOpen, setCompileOpen] = useState(false);
  const [compileTopic, setCompileTopic] = useState("");
  const [compileSources, setCompileSources] = useState<string[]>([]);
  const [compileDraft, setCompileDraft] = useState<WikiCompileDraft | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editorMarkdown, setEditorMarkdown] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<WikiRevisionSummary[]>([]);
  const [selectedRevision, setSelectedRevision] = useState<WikiRevision | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const deleteTimers = useRef(new Map<string, number>());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextNotes, nextGraph, nextSources] = await Promise.all([
        listWikiNotes(),
        getWikiGraph(),
        listSourceNotes()
      ]);
      setNotes(nextNotes);
      setGraph(nextGraph);
      setSourceNotes(nextSources);
      setSelectedSourceId((current) =>
        current && nextSources.some((item) => item.docId === current)
          ? current
          : nextSources[0]?.docId ?? null
      );
      setSelectedId((current) =>
        current && nextNotes.some((item) => item.docId === current)
          ? current
          : nextNotes[0]?.docId ?? null
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) void load();
  }, [load, visible]);

  useEffect(() => {
    if (!selectedId) {
      setNote(null);
      return;
    }
    let cancelled = false;
    setNote(null);
    void getWikiNote(selectedId)
      .then((next) => {
        if (!cancelled) setNote(next);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedSourceId || tab !== "sources") return;
    let cancelled = false;
    setSourceNote(null);
    void getSourceNote(selectedSourceId)
      .then((next) => {
        if (!cancelled) setSourceNote(next);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSourceId, tab]);

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of notes) {
      for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [notes]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return notes.filter((item) => {
      if (activeTag && !item.tags.includes(activeTag)) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.tags.some((tag) => tag.toLowerCase().includes(needle))
      );
    });
  }, [activeTag, notes, query]);

  useEffect(() => {
    if (!compileOpen) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !compiling) setCompileOpen(false);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [compileOpen, compiling]);

  const select = (id: string) => {
    setSelectedId(id);
    setTab("note");
    setEditing(false);
  };

  const saveNote = async (markdown: string) => {
    if (!note || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updateWikiNote(note.docId, markdown);
      setNote(updated);
      setEditing(false);
      await load();
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    const title = createTitle.trim();
    if (title.length < 2 || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createWikiNote(title);
      setCreateOpen(false);
      setCreateTitle("");
      await load();
      setSelectedId(created.docId);
      setEditorMarkdown(created.markdown);
      setEditing(true);
      setTab("note");
    } catch (caught) {
      setCreateError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCreating(false);
    }
  };

  const removeNote = (target: WikiNoteSummary) => {
    if (deleteTimers.current.has(target.docId)) return;
    const remaining = notes.filter((item) => item.docId !== target.docId);
    setNotes(remaining);
    setGraph((current) => ({
      nodes: current.nodes.filter((node) => node.id !== target.docId),
      edges: current.edges.filter(
        (edge) => edge.source !== target.docId && edge.target !== target.docId
      )
    }));
    if (selectedId === target.docId) {
      setSelectedId(remaining[0]?.docId ?? null);
      setEditing(false);
    }

    const timer = window.setTimeout(async () => {
      deleteTimers.current.delete(target.docId);
      try {
        await deleteDocument(target.docId);
        await load();
        notify("success", `${target.title} 已删除`);
      } catch (caught) {
        await load();
        notify("error", caught instanceof Error ? caught.message : String(caught));
      }
    }, 5000);
    deleteTimers.current.set(target.docId, timer);
    notify(
      "success",
      `${target.title} 将在 5 秒后删除`,
      {
        label: "撤销",
        onClick: () => {
          const pending = deleteTimers.current.get(target.docId);
          if (pending) window.clearTimeout(pending);
          deleteTimers.current.delete(target.docId);
          void load();
          notify("success", "已撤销删除");
        }
      },
      5600
    );
  };

  const openHistory = async () => {
    if (!note) return;
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError(null);
    setSelectedRevision(null);
    try {
      setRevisions(await listWikiRevisions(note.docId));
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setHistoryLoading(false);
    }
  };

  const selectRevision = async (revision: WikiRevisionSummary) => {
    if (!note) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      setSelectedRevision(await getWikiRevision(note.docId, revision.id));
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setHistoryLoading(false);
    }
  };

  const restoreRevision = async () => {
    if (!note || !selectedRevision || restoring) return;
    setRestoring(true);
    setHistoryError(null);
    try {
      const updated = await updateWikiNote(note.docId, selectedRevision.markdown);
      setNote(updated);
      setHistoryOpen(false);
      await load();
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRestoring(false);
    }
  };

  useEffect(() => {
    if (!createOpen) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !creating) setCreateOpen(false);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [createOpen, creating]);

  useEffect(() => {
    if (!historyOpen) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !restoring) setHistoryOpen(false);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [historyOpen, restoring]);

  const compile = async () => {
    const topic = compileTopic.trim();
    if (topic.length < 2 || compiling) return;
    setCompiling(true);
    setCompileError(null);
    try {
      if (!compileDraft) {
        const draft = await previewWiki(topic, compileSources);
        setCompileDraft(draft);
      } else {
        const result = await applyWiki(compileDraft);
        setCompileOpen(false);
        setCompileDraft(null);
        setCompileTopic("");
        await load();
        setSelectedId(result.docId);
        setTab("note");
      }
    } catch (caught) {
      setCompileError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCompiling(false);
    }
  };

  const toggleCompileSource = (docId: string) => {
    setCompileSources((current) =>
      current.includes(docId)
        ? current.filter((id) => id !== docId)
        : [...current, docId]
    );
  };

  const empty = !loading && notes.length === 0;

  return (
    <section
      className={cx("view wiki-view", visible && "is-visible")}
      aria-hidden={visible ? undefined : true}
    >
      <header className="view-head">
        <div>
          <div className="eyebrow">WIKI / 本地知识网络</div>
          <h1>Wiki</h1>
          <p className="lede">
            Markdown 笔记、双链和反向链接。上传带 [[链接]] 的 Markdown，就会出现在这里。
          </p>
        </div>
        <div className="head-actions wiki-actions">
          <span className="wiki-count">{notes.length} 篇笔记</span>
          <div className="wiki-action-buttons">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setCreateError(null);
                setCreateTitle("");
                setCreateOpen(true);
              }}
            >
              <Plus size={14} />
              新建
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setCompileError(null);
                setCompileDraft(null);
                setCompileSources(sourceNotes.map((source) => source.docId));
                setCompileOpen(true);
              }}
            >
              <Sparkles size={14} />
              生成笔记
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void load()}>
              <RefreshCw size={14} />
              刷新
            </button>
          </div>
        </div>
      </header>

      <div className="wiki-shell">
        <aside className="wiki-sidebar">
          <label className="wiki-search">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题或标签"
              aria-label="搜索 Wiki 笔记"
            />
          </label>

          {tags.length > 0 ? (
            <div className="wiki-tags" aria-label="标签筛选">
              {tags.map(([tag, count]) => (
                <button
                  key={tag}
                  type="button"
                  className={cx("wiki-tag", activeTag === tag && "is-active")}
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                >
                  <Hash size={10} />
                  {tag}
                  <span>{count}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="wiki-note-list">
            {filtered.map((item) => (
              <button
                key={item.docId}
                type="button"
                className={cx("wiki-note-item", selectedId === item.docId && "is-active")}
                onClick={() => select(item.docId)}
              >
                <span className="wiki-note-title">{item.title}</span>
                <span className="wiki-note-meta">
                  <Link2 size={10} />
                  {item.backlinkCount} 个反向链接
                </span>
                {item.tags.length > 0 ? (
                  <span className="wiki-note-tags">
                    {item.tags.slice(0, 3).map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                  </span>
                ) : null}
              </button>
            ))}
            {filtered.length === 0 ? (
              <p className="wiki-list-empty">
                {notes.length === 0 ? "还没有 Wiki 笔记。" : "没有匹配的笔记。"}
              </p>
            ) : null}
          </div>
        </aside>

        <div className="wiki-main">
          <div className="wiki-toolbar">
            <div className="segmented" role="tablist" aria-label="Wiki 视图">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "note"}
                className={cx(tab === "note" && "is-active")}
                onClick={() => setTab("note")}
              >
                笔记
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "sources"}
                className={cx(tab === "sources" && "is-active")}
                onClick={() => setTab("sources")}
              >
                原稿
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "graph"}
                className={cx(tab === "graph" && "is-active")}
                onClick={() => setTab("graph")}
              >
                <Network size={13} />
                图谱
              </button>
            </div>
            {activeTag ? (
              <button type="button" className="wiki-filter-chip" onClick={() => setActiveTag(null)}>
                #{activeTag} ×
              </button>
            ) : null}
          </div>

          {error ? (
            <div className="wiki-state">
              <strong>加载 Wiki 失败</strong>
              <span>{error}</span>
              <button type="button" className="btn btn-ghost" onClick={() => void load()}>
                重试
              </button>
            </div>
          ) : empty ? (
            <div className="wiki-state">
              <Sparkles size={22} />
              <strong>把 Markdown 变成互相连接的知识库</strong>
              <span>
                在资料库上传 Markdown，使用 <code>[[另一篇笔记]]</code> 建立双链；这里会自动生成反向链接和图谱。
              </span>
            </div>
          ) : tab === "sources" ? (
            <SourceNotesView
              sources={sourceNotes}
              selectedId={selectedSourceId}
              note={sourceNote}
              onSelect={setSelectedSourceId}
            />
          ) : tab === "graph" ? (
            <WikiGraphView graph={graph} selectedId={selectedId} onSelect={select} />
          ) : note && editing ? (
            <WikiEditor
              note={note}
              markdown={editorMarkdown}
              saving={saving}
              error={saveError}
              onChange={setEditorMarkdown}
              onCancel={() => {
                setEditing(false);
                setSaveError(null);
              }}
              onSave={() => void saveNote(editorMarkdown)}
            />
          ) : note ? (
            <NoteReader
              note={note}
              onSelect={select}
              onTag={setActiveTag}
              onEdit={() => {
                setEditorMarkdown(note.markdown);
                setSaveError(null);
                setEditing(true);
              }}
              onHistory={() => void openHistory()}
              onDelete={() => removeNote(note)}
            />
          ) : (
            <div className="wiki-state">
              <Network size={20} />
              <span>选择左侧的一篇笔记。</span>
            </div>
          )}
        </div>
      </div>

      {createOpen
        ? createPortal(
            <div
              className="pdf-modal-backdrop"
              onClick={() => {
                if (!creating) setCreateOpen(false);
              }}
            >
              <form
                className="wiki-compile-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="wiki-create-title"
                onClick={(event) => event.stopPropagation()}
                onSubmit={(event) => {
                  event.preventDefault();
                  void create();
                }}
              >
                <header className="pdf-modal-head">
                  <div className="pdf-modal-title">
                    <Plus size={15} />
                    <span id="wiki-create-title">新建 Wiki 笔记</span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭新建笔记"
                    disabled={creating}
                    onClick={() => setCreateOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </header>
                <div className="wiki-compile-body">
                  <label className="wiki-compile-label" htmlFor="wiki-create-name">
                    标题
                  </label>
                  <input
                    id="wiki-create-name"
                    name="title"
                    className="wiki-compile-input"
                    value={createTitle}
                    onChange={(event) => setCreateTitle(event.target.value)}
                    placeholder="例如：售后处理手册"
                    maxLength={80}
                    autoFocus
                  />
                  <p>创建后会直接打开编辑器，使用 `[[另一篇笔记]]` 建立双链。</p>
                  {createError ? <p className="wiki-compile-error">{createError}</p> : null}
                </div>
                <footer className="wiki-compile-foot">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={creating}
                    onClick={() => setCreateOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={creating || createTitle.trim().length < 2}
                  >
                    {creating ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
                    {creating ? "创建中…" : "创建并编辑"}
                  </button>
                </footer>
              </form>
            </div>,
            document.body
          )
        : null}

      {historyOpen
        ? createPortal(
            <div
              className="pdf-modal-backdrop"
              onClick={() => {
                if (!restoring) setHistoryOpen(false);
              }}
            >
              <div
                className="wiki-history-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="wiki-history-title"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="pdf-modal-head">
                  <div className="pdf-modal-title">
                    <span id="wiki-history-title">版本历史 · {note?.title}</span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭版本历史"
                    disabled={restoring}
                    onClick={() => setHistoryOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </header>
                <div className="wiki-history-body">
                  <aside className="wiki-history-list">
                    {historyLoading && revisions.length === 0 ? (
                      <div className="wiki-loading">读取历史…</div>
                    ) : revisions.length === 0 ? (
                      <p className="wiki-link-empty">还没有历史版本。首次编辑后会保留上一版。</p>
                    ) : (
                      revisions.map((revision) => (
                        <button
                          key={revision.id}
                          type="button"
                          className={cx(
                            "wiki-history-item",
                            selectedRevision?.id === revision.id && "is-active"
                          )}
                          onClick={() => void selectRevision(revision)}
                        >
                          <span>{revision.title}</span>
                          <small>
                            {formatDate(revision.createdAt)} · {revision.chars} 字符
                          </small>
                        </button>
                      ))
                    )}
                  </aside>
                  <div className="wiki-history-preview">
                    {historyError ? (
                      <p className="wiki-compile-error">{historyError}</p>
                    ) : selectedRevision && note ? (
                      <div className="wiki-diff">
                        {diffLines(selectedRevision.markdown, note.markdown).map((part, index) =>
                          part.value
                            .split("\n")
                            .filter((line) => line.length > 0)
                            .map((line, lineIndex) => (
                              <div
                                key={`${index}-${lineIndex}`}
                                className={cx(
                                  "wiki-diff-line",
                                  part.added && "is-added",
                                  part.removed && "is-removed"
                                )}
                              >
                                <span>{part.added ? "+" : part.removed ? "−" : " "}</span>
                                <code>{line}</code>
                              </div>
                            ))
                        )}
                      </div>
                    ) : (
                      <div className="wiki-loading">选择左侧版本查看与当前页面的差异。</div>
                    )}
                  </div>
                </div>
                <footer className="wiki-compile-foot">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={restoring}
                    onClick={() => setHistoryOpen(false)}
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!selectedRevision || restoring}
                    onClick={() => void restoreRevision()}
                  >
                    {restoring ? <Loader2 size={14} className="spin" /> : null}
                    {restoring ? "恢复中…" : "恢复此版本"}
                  </button>
                </footer>
              </div>
            </div>,
            document.body
          )
        : null}

      {compileOpen
        ? createPortal(
            <div
              className="pdf-modal-backdrop"
              onClick={() => {
                if (!compiling) setCompileOpen(false);
              }}
            >
              <form
                className="wiki-compile-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="wiki-compile-title"
                onClick={(event) => event.stopPropagation()}
                onSubmit={(event) => {
                  event.preventDefault();
                  void compile();
                }}
              >
                <header className="pdf-modal-head">
                  <div className="pdf-modal-title">
                    <Sparkles size={15} />
                    <span id="wiki-compile-title">用资料生成 Wiki 笔记</span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭生成笔记"
                    disabled={compiling}
                    onClick={() => setCompileOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </header>
                <div className="wiki-compile-body">
                  {compileDraft ? (
                    <>
                      <div className="wiki-compile-draft-head">
                        <strong>{compileDraft.title}</strong>
                        <span>{compileDraft.sources.length} 份来源</span>
                      </div>
                      <div className="markdown wiki-compile-preview">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {stripFrontmatter(compileDraft.markdown)}
                        </ReactMarkdown>
                      </div>
                    </>
                  ) : (
                    <>
                      <label className="wiki-compile-label" htmlFor="wiki-topic">
                        笔记主题
                      </label>
                      <input
                        id="wiki-topic"
                        name="topic"
                        className="wiki-compile-input"
                        value={compileTopic}
                        onChange={(event) => setCompileTopic(event.target.value)}
                        placeholder="例如：退款与发票的完整流程"
                        maxLength={80}
                        autoFocus
                      />
                      <div className="wiki-compile-sources">
                        <div className="wiki-compile-sources-head">
                          <span>选择原稿</span>
                          <span>
                            已选 {compileSources.length} / {sourceNotes.length}
                          </span>
                        </div>
                        {sourceNotes.length === 0 ? (
                          <p>还没有可用原稿，先重新解析或上传资料。</p>
                        ) : (
                          <div className="wiki-compile-source-list">
                            {sourceNotes.map((source) => (
                              <label key={source.docId} className="wiki-compile-source">
                                <input
                                  type="checkbox"
                                  checked={compileSources.includes(source.docId)}
                                  onChange={() => toggleCompileSource(source.docId)}
                                />
                                <span>{source.name}</span>
                                <small>{source.parser}</small>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                      <p>生成后先预览，确认无误再写入 Wiki 和 RAG 索引。</p>
                      {compileError ? (
                        <p className="wiki-compile-error">{compileError}</p>
                      ) : null}
                    </>
                  )}
                </div>
                <footer className="wiki-compile-foot">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={compiling}
                    onClick={() => {
                      if (compileDraft) {
                        setCompileDraft(null);
                      } else {
                        setCompileOpen(false);
                      }
                    }}
                  >
                    {compileDraft ? "返回修改" : "取消"}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={
                      compiling ||
                      (compileDraft
                        ? false
                        : compileTopic.trim().length < 2 || compileSources.length === 0)
                    }
                  >
                    {compiling ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                    {compiling ? "正在编译…" : compileDraft ? "保存到 Wiki" : "预览生成"}
                  </button>
                </footer>
              </form>
            </div>,
            document.body
          )
        : null}
    </section>
  );
}

function SourceNotesView({
  sources,
  selectedId,
  note,
  onSelect
}: {
  sources: SourceNoteSummary[];
  selectedId: string | null;
  note: SourceNote | null;
  onSelect: (id: string) => void;
}) {
  if (sources.length === 0) {
    return (
      <div className="wiki-state">
        <Sparkles size={20} />
        <strong>还没有可选择的原稿</strong>
        <span>重新上传资料，或在有 GPU 的机器上重新解析后，这里会保存清洗后的 Markdown 原稿。</span>
      </div>
    );
  }

  return (
    <div className="wiki-source-view">
      <div className="wiki-source-picker">
        {sources.map((source) => (
          <button
            key={source.docId}
            type="button"
            className={cx("wiki-source-chip", selectedId === source.docId && "is-active")}
            onClick={() => onSelect(source.docId)}
          >
            <span>{source.name}</span>
            <small>{source.parser}</small>
          </button>
        ))}
      </div>
      <div className="wiki-source-body">
        {note ? (
          <>
            <div className="wiki-source-meta">
              <span>{note.parser}</span>
              <span>{note.pageCount ? `${note.pageCount} 页` : "页数未知"}</span>
              <span>{note.chars.toLocaleString()} 字符</span>
            </div>
            <article className="markdown wiki-source-markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {stripFrontmatter(note.markdown)}
              </ReactMarkdown>
            </article>
          </>
        ) : (
          <div className="wiki-loading">正在读取原稿…</div>
        )}
      </div>
    </div>
  );
}

function WikiEditor({
  note,
  markdown,
  saving,
  error,
  onChange,
  onCancel,
  onSave
}: {
  note: WikiNoteDetail;
  markdown: string;
  saving: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const dirty = markdown !== note.markdown;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (dirty && !saving) onSave();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dirty, onSave, saving]);

  return (
    <div className="wiki-editor">
      <header className="wiki-editor-head">
        <div>
          <div className="wiki-note-kicker">
            <span>编辑 · {note.slug}</span>
            <span>{dirty ? "未保存" : "已同步"}</span>
          </div>
          <h2>{note.title}</h2>
        </div>
        <div className="wiki-editor-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={!dirty || saving}
            onClick={onSave}
          >
            {saving ? <Loader2 size={13} className="spin" /> : null}
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </header>
      {error ? <p className="wiki-compile-error">{error}</p> : null}
      <div className="wiki-editor-panes">
        <textarea
          className="wiki-editor-input"
          value={markdown}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          aria-label="Wiki Markdown 编辑器"
        />
        <div className="markdown wiki-editor-preview">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {stripFrontmatter(markdown)}
          </ReactMarkdown>
        </div>
      </div>
      <p className="wiki-editor-hint">
        <kbd>⌘S</kbd> 保存 · 支持 frontmatter、`[[双链]]` 和标准 Markdown
      </p>
    </div>
  );
}

function NoteReader({
  note,
  onSelect,
  onTag,
  onEdit,
  onHistory,
  onDelete
}: {
  note: WikiNoteDetail;
  onSelect: (id: string) => void;
  onTag: (tag: string) => void;
  onEdit: () => void;
  onHistory: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="wiki-note-view">
      <header className="wiki-note-head">
        <div className="wiki-note-kicker">
          <span>{note.slug}</span>
          <span>{formatDate(note.updatedAt)}</span>
        </div>
        <div className="wiki-note-title-row">
          <h2>{note.title}</h2>
          <div className="wiki-note-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={onHistory}>
              历史
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={onEdit}>
              编辑
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`删除 ${note.title}`}
              title="删除后 5 秒内可撤销"
              onClick={onDelete}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
        {note.tags.length > 0 ? (
          <div className="wiki-note-tag-row">
            {note.tags.map((tag) => (
              <button key={tag} type="button" onClick={() => onTag(tag)}>
                <Hash size={11} />
                {tag}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      <div className="markdown wiki-markdown">
        <WikiMarkdown body={displayBody(note.body, note.title)} note={note} onSelect={onSelect} />
      </div>

      <div className="wiki-link-grid">
        <section>
          <h3>出链 · {note.links.length}</h3>
          {note.links.length === 0 ? (
            <p className="wiki-link-empty">还没有双链。</p>
          ) : (
            note.links.map((link) => (
              <button
                key={link.target}
                type="button"
                className={cx("wiki-link", !link.targetDocId && "is-missing")}
                disabled={!link.targetDocId}
                onClick={() => link.targetDocId && onSelect(link.targetDocId)}
              >
                <Link2 size={12} />
                <span>{link.label}</span>
                {!link.targetDocId ? <em>未创建</em> : <ArrowUpRight size={11} />}
              </button>
            ))
          )}
        </section>
        <section>
          <h3>反向链接 · {note.backlinks.length}</h3>
          {note.backlinks.length === 0 ? (
            <p className="wiki-link-empty">还没有笔记链接到这里。</p>
          ) : (
            note.backlinks.map((item) => (
              <button
                key={item.docId}
                type="button"
                className="wiki-link"
                onClick={() => onSelect(item.docId)}
              >
                <Link2 size={12} />
                <span>{item.title}</span>
                <ArrowUpRight size={11} />
              </button>
            ))
          )}
        </section>
      </div>
    </article>
  );
}

const WIKI_HREF = "https://open-mem-wiki.local/";

function WikiMarkdown({
  body,
  note,
  onSelect
}: {
  body: string;
  note: WikiNoteDetail;
  onSelect: (id: string) => void;
}) {
  const targets = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const link of note.links) map.set(normalizeKey(link.target), link.targetDocId);
    return map;
  }, [note.links]);

  const prepared = body.replace(/!?\[\[([^\]\n]+)\]\]/g, (_, inner: string) => {
    const [targetPart, alias] = inner.split("|", 2);
    const target = (targetPart ?? "").split("#", 1)[0]?.trim() ?? "";
    return `[${(alias ?? target).trim() || target}](${WIKI_HREF}${encodeURIComponent(target)})`;
  });

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => {
          if (href?.startsWith(WIKI_HREF)) {
            const target = decodeURIComponent(href.slice(WIKI_HREF.length));
            const targetId = targets.get(normalizeKey(target));
            if (targetId) {
              return (
                <button
                  type="button"
                  className="wiki-inline-link"
                  onClick={() => onSelect(targetId)}
                >
                  {children}
                </button>
              );
            }
            return <span className="wiki-inline-link is-missing">{children}</span>;
          }
          return (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        }
      }}
    >
      {prepared}
    </ReactMarkdown>
  );
}

interface ForceNode extends WikiGraphNode, SimulationNodeDatum {}
interface ForceLink extends SimulationLinkDatum<ForceNode> {
  label?: string;
}

function WikiGraphView({
  graph,
  selectedId,
  onSelect
}: {
  graph: WikiGraph;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [scope, setScope] = useState<"all" | "local">("all");
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});

  const visibleGraph = useMemo(() => {
    if (scope === "all" || !selectedId) return graph;
    const ids = new Set<string>([selectedId]);
    for (const edge of graph.edges) {
      if (edge.source === selectedId) ids.add(edge.target);
      if (edge.target === selectedId) ids.add(edge.source);
    }
    return {
      nodes: graph.nodes.filter((node) => ids.has(node.id)),
      edges: graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    };
  }, [graph, scope, selectedId]);

  useEffect(() => {
    if (visibleGraph.nodes.length === 0) {
      setPositions({});
      return;
    }
    const width = 900;
    const height = 540;
    const nodes: ForceNode[] = visibleGraph.nodes.map((node) => ({ ...node }));
    const links: ForceLink[] = visibleGraph.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      label: edge.label
    }));
    const simulation = forceSimulation(nodes)
      .force("charge", forceManyBody().strength(-260))
      .force(
        "link",
        forceLink<ForceNode, ForceLink>(links)
          .id((node) => node.id)
          .distance(115)
          .strength(0.7)
      )
      .force("center", forceCenter(width / 2, height / 2))
      .force("collision", forceCollide(30))
      .on("tick", () => {
        const next: Record<string, { x: number; y: number }> = {};
        for (const node of nodes) next[node.id] = { x: node.x ?? 0, y: node.y ?? 0 };
        setPositions(next);
      });
    return () => {
      simulation.stop();
    };
  }, [visibleGraph]);

  return (
    <div className="wiki-graph-view">
      <div className="wiki-graph-controls">
        <div className="segmented">
          <button
            type="button"
            className={cx(scope === "all" && "is-active")}
            onClick={() => setScope("all")}
          >
            全局
          </button>
          <button
            type="button"
            className={cx(scope === "local" && "is-active")}
            onClick={() => setScope("local")}
          >
            当前笔记
          </button>
        </div>
        <span>
          {visibleGraph.nodes.length} 个节点 · {visibleGraph.edges.length} 条边
        </span>
      </div>

      {visibleGraph.nodes.length === 0 ? (
        <div className="wiki-state">
          <Network size={20} />
          <span>还没有可展示的图结构。</span>
        </div>
      ) : (
        <svg className="wiki-graph" viewBox="0 0 900 540" role="img" aria-label="Wiki 双链图谱">
          <g className="wiki-graph-edges">
            {visibleGraph.edges.map((edge) => {
              const from = positions[edge.source];
              const to = positions[edge.target];
              if (!from || !to) return null;
              return (
                <line
                  key={`${edge.source}-${edge.target}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                />
              );
            })}
          </g>
          <g className="wiki-graph-nodes">
            {visibleGraph.nodes.map((node) => {
              const point = positions[node.id];
              if (!point) return null;
              const selected = node.id === selectedId;
              return (
                <g
                  key={node.id}
                  transform={`translate(${point.x}, ${point.y})`}
                  className={cx("wiki-graph-node", selected && "is-selected")}
                  onClick={() => onSelect(node.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") onSelect(node.id);
                  }}
                >
                  <circle r={selected ? 13 : 10} />
                  <text y={selected ? 28 : 26} textAnchor="middle">
                    {node.title.length > 18 ? `${node.title.slice(0, 18)}…` : node.title}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      )}
    </div>
  );
}

function displayBody(body: string, title: string): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const match = normalized.match(/^\s*#\s+(.+?)\s*\n+/);
  if (match && normalizeKey(match[1] ?? "") === normalizeKey(title)) {
    return normalized.slice(match[0].length);
  }
  return body;
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

function normalizeKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\.(md|markdown|mdx)$/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}