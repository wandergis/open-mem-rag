import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum
} from "d3-force";
import {
  ArrowUpRight,
  Hash,
  Link2,
  Loader2,
  Network,
  RefreshCw,
  Search,
  Sparkles,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  compileWiki,
  getWikiGraph,
  getWikiNote,
  listWikiNotes,
  type WikiGraph,
  type WikiGraphNode,
  type WikiNoteDetail,
  type WikiNoteSummary
} from "../api";
import { cx, formatDate } from "../util";

interface WikiViewProps {
  visible: boolean;
}

export function WikiView({ visible }: WikiViewProps) {
  const [notes, setNotes] = useState<WikiNoteSummary[]>([]);
  const [graph, setGraph] = useState<WikiGraph>({ nodes: [], edges: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState<WikiNoteDetail | null>(null);
  const [tab, setTab] = useState<"note" | "graph">("note");
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [compileOpen, setCompileOpen] = useState(false);
  const [compileTopic, setCompileTopic] = useState("");
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextNotes, nextGraph] = await Promise.all([listWikiNotes(), getWikiGraph()]);
      setNotes(nextNotes);
      setGraph(nextGraph);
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
  };

  const compile = async () => {
    const topic = compileTopic.trim();
    if (topic.length < 2 || compiling) return;
    setCompiling(true);
    setCompileError(null);
    try {
      const result = await compileWiki(topic);
      setCompileOpen(false);
      setCompileTopic("");
      await load();
      setSelectedId(result.docId);
      setTab("note");
    } catch (caught) {
      setCompileError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCompiling(false);
    }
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
                setCompileError(null);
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
          ) : tab === "graph" ? (
            <WikiGraphView graph={graph} selectedId={selectedId} onSelect={select} />
          ) : note ? (
            <NoteReader note={note} onSelect={select} onTag={setActiveTag} />
          ) : (
            <div className="wiki-state">
              <Network size={20} />
              <span>选择左侧的一篇笔记。</span>
            </div>
          )}
        </div>
      </div>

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
                  <p>
                    会读取资料库中除 Wiki 生成页之外的文档，用当前对话模型写一篇带来源标注和双链的 Markdown 笔记。生成后仍会进入 RAG 索引。
                  </p>
                  {compileError ? <p className="wiki-compile-error">{compileError}</p> : null}
                </div>
                <footer className="wiki-compile-foot">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={compiling}
                    onClick={() => setCompileOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={compiling || compileTopic.trim().length < 2}
                  >
                    {compiling ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                    {compiling ? "正在编译…" : "生成"}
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

function NoteReader({
  note,
  onSelect,
  onTag
}: {
  note: WikiNoteDetail;
  onSelect: (id: string) => void;
  onTag: (tag: string) => void;
}) {
  return (
    <article className="wiki-note-view">
      <header className="wiki-note-head">
        <div className="wiki-note-kicker">
          <span>{note.slug}</span>
          <span>{formatDate(note.updatedAt)}</span>
        </div>
        <h2>{note.title}</h2>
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

function normalizeKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\.(md|markdown|mdx)$/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}