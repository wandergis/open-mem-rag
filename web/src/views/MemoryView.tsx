import { Brain, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  addMemory,
  deleteMemory,
  listMemories,
  type MemoryItem
} from "../api";
import { formatDate, shortId } from "../util";

interface MemoryViewProps {
  userId: string;
  notify: (tone: "success" | "error" | "info", message: string) => void;
}

export function MemoryView({ userId, notify }: MemoryViewProps) {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId.trim()) {
      setMemories([]);
      return;
    }
    setLoading(true);
    try {
      setMemories(await listMemories(userId.trim()));
    } catch (caught) {
      notify("error", caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [notify, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    const value = text.trim();
    if (!value || saving) return;
    setSaving(true);
    try {
      await addMemory(userId.trim(), value);
      setText("");
      await load();
      notify("success", "记忆已写入");
    } catch (caught) {
      notify("error", caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (memory: MemoryItem) => {
    try {
      await deleteMemory(userId.trim(), memory.id);
      setConfirmId(null);
      await load();
      notify("success", "记忆已删除");
    } catch (caught) {
      notify("error", caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <section className="view memory-view is-visible">
      <header className="view-head">
        <div>
          <p className="eyebrow">MEMORY / 长期偏好</p>
          <h1>记忆</h1>
          <p className="lede">
            当前作用域是 <code>{userId || "未设置 userId"}</code>。对话里的偏好句会自动写入，
            也可以在这里手动补充。
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>
            <RefreshCw size={15} />
            刷新
          </button>
        </div>
      </header>

      <div className="memory-body">
        <div className="memory-compose">
          <label htmlFor="memory-text">新增一条记忆</label>
          <div className="memory-input-row">
            <input
              id="memory-text"
              value={text}
              placeholder="例如：回答保持简洁，先给结论"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void save();
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!text.trim() || saving || !userId.trim()}
              onClick={() => void save()}
            >
              {saving ? <RefreshCw size={15} className="spin" /> : <Plus size={15} />}
              记住
            </button>
          </div>
        </div>

        <div className="block-head">
          <h2>记忆条目</h2>
          <span className="block-note">{loading ? "读取中" : `${memories.length} 条`}</span>
        </div>

        {memories.length === 0 ? (
          <div className="panel-empty memory-empty">
            <Brain size={20} />
            <strong>还没有记忆</strong>
            <span>在对话里说“请记住我喜欢简洁回答”，或者在上方手动添加。</span>
          </div>
        ) : (
          <div className="memory-table">
            {memories.map((memory) => (
              <div key={memory.id} className="memory-table-row">
                <span className="memory-id">{shortId(memory.id)}</span>
                <p>{memory.text}</p>
                <span className="memory-time">{formatDate(memory.createdAt)}</span>
                {confirmId === memory.id ? (
                  <div className="confirm-actions">
                    <button
                      type="button"
                      className="btn btn-danger btn-small"
                      onClick={() => void remove(memory)}
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => setConfirmId(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="删除记忆"
                    onClick={() => setConfirmId(memory.id)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}