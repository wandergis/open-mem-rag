import { Copy, Monitor } from "lucide-react";
import type { ReactNode } from "react";
import type { PublicConfig } from "../api";
import { THEMES, type Theme } from "../theme";
import { cx, formatBytes } from "../util";

interface SettingsViewProps {
  config: PublicConfig | null;
  userId: string;
  onUserIdChange: (value: string) => void;
  useMemory: boolean;
  onUseMemoryChange: (value: boolean) => void;
  topK: number;
  onTopKChange: (value: number) => void;
  theme: Theme;
  onThemeChange: (value: Theme) => void;
  notify: (tone: "success" | "error" | "info", message: string) => void;
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="setting-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function SettingsView({
  config,
  userId,
  onUserIdChange,
  useMemory,
  onUseMemoryChange,
  topK,
  onTopKChange,
  theme,
  onThemeChange,
  notify
}: SettingsViewProps) {
  const copyConfig = async () => {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      notify("success", "服务配置已复制");
    } catch {
      notify("error", "复制失败");
    }
  };

  return (
    <section className="view settings-view is-visible">
      <header className="view-head">
        <div>
          <p className="eyebrow">SETTINGS / 服务与偏好</p>
          <h1>设置</h1>
          <p className="lede">服务端的模型与存储来自环境变量；这里显示当前生效值，并提供本地偏好。</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void copyConfig()}>
            <Copy size={15} />
            复制配置
          </button>
        </div>
      </header>

      <div className="settings-body">
        <section className="settings-section">
          <div className="section-head">
            <span className="section-index">01</span>
            <div>
              <h2>本地偏好</h2>
              <p>只保存在这台浏览器，用来控制对话作用域和展示。</p>
            </div>
          </div>

          <div className="setting-controls">
            <label className="field">
              <span>用户 ID</span>
              <input
                id="settings-user-id"
                name="userId"
                value={userId}
                onChange={(event) => onUserIdChange(event.target.value)}
                placeholder="用于隔离长期记忆"
              />
              <small>记忆按这个 ID 隔离，切换 ID 会看到不同的记忆。</small>
            </label>

            <div className="field">
              <span>对话记忆</span>
              <button
                type="button"
                className={cx("switch", useMemory && "is-on")}
                role="switch"
                aria-checked={useMemory}
                onClick={() => onUseMemoryChange(!useMemory)}
              >
                <span />
                {useMemory ? "开启" : "关闭"}
              </button>
              <small>关闭后不会召回或写入 mem0 记忆。</small>
            </div>

            <label className="field">
              <span>引用数量</span>
              <select
                id="settings-top-k"
                name="topK"
                value={topK}
                onChange={(event) => onTopKChange(Number(event.target.value))}
              >
                {[4, 6, 8, 10].map((value) => (
                  <option key={value} value={value}>
                    Top {value}
                  </option>
                ))}
              </select>
              <small>每次对话取回的资料片段数。</small>
            </label>

            <div className="field field-wide">
              <span>界面主题</span>
              <div className="theme-grid">
                {THEMES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={cx("theme-choice", theme === option.id && "is-active")}
                    onClick={() => onThemeChange(option.id)}
                    aria-pressed={theme === option.id}
                  >
                    <span className={cx("theme-swatch", `swatch-${option.id}`)} />
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </button>
                ))}
              </div>
              <small>主题会立即应用，并保存在这台浏览器。</small>
            </div>

            <div className="field field-wide">
              <span>键盘</span>
              <div className="shortcut-grid">
                <div>
                  <kbd>⌘K</kbd>
                  <span>打开命令面板</span>
                </div>
                <div>
                  <kbd>Enter</kbd>
                  <span>发送问题</span>
                </div>
                <div>
                  <kbd>Esc</kbd>
                  <span>关闭引用浮层</span>
                </div>
              </div>
              <small>命令面板支持键盘上下选择和 Enter 执行。</small>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <div className="section-head">
            <span className="section-index">02</span>
            <div>
              <h2>服务端配置</h2>
              <p>只读，修改后需要重启服务。</p>
            </div>
          </div>

          {config ? (
            <>
              <div className="settings-grid">
                <dl className="settings-list">
                  <h3>模型</h3>
                  <Row label="对话提供方" value={config.chat.provider} />
                  <Row label="对话模型" value={<code>{config.chat.model}</code>} />
                  <Row label="嵌入提供方" value={config.embedding.provider} />
                  <Row label="嵌入模型" value={<code>{config.embedding.model}</code>} />
                  <Row label="向量维度" value={config.embedding.dimensions} />
                </dl>
                <dl className="settings-list">
                  <h3>记忆与解析</h3>
                  <Row label="记忆后端" value={config.memory.backend} />
                  <Row label="记忆状态" value={config.memory.enabled ? "启用" : "关闭"} />
                  <Row
                    label="记忆抽取"
                    value={config.memory.infer ? "LLM 抽取" : "原文存储"}
                  />
                  <Row
                    label="PDF 解析"
                    value={
                      config.pdf.parser === "liteparse"
                        ? "LiteParse / OCRia"
                        : config.pdf.inspector
                          ? "pdf-inspector"
                          : "anydoc fallback"
                    }
                  />
                  <Row label="OCR" value={config.pdf.ocr} />
                  <Row
                    label="OCR 全部页"
                    value={config.pdf.ocrAllPages ? "开启" : "关闭"}
                  />
                  <Row label="扫描页策略" value={config.pdf.onScannedPages} />
                </dl>
              </div>

              <details className="advanced-config">
                <summary>
                  <span>检索、切片与限制</span>
                  <span className="advanced-hint">需要排查召回或资源限制时展开</span>
                </summary>
                <div className="settings-grid">
                  <dl className="settings-list">
                    <h3>检索与切片</h3>
                    <Row
                      label="混合检索"
                      value={config.retrieval.hybrid ? "向量 + 关键词" : "纯向量"}
                    />
                    <Row
                      label="查询改写"
                      value={
                        config.queryRewrite?.mode === "auto"
                          ? "自动（追问时）"
                          : config.queryRewrite?.mode === "always"
                            ? "始终"
                            : "关闭"
                      }
                    />
                    <Row
                      label="改写超时"
                      value={`${config.queryRewrite?.timeoutMs ?? 0} ms`}
                    />
                    <Row label="默认 Top K" value={config.retrieval.topK} />
                    <Row label="最大距离" value={config.retrieval.maxDistance} />
                    <Row label="切片长度" value={`${config.chunking.maxChars} 字`} />
                    <Row label="重叠" value={`${config.chunking.overlapChars} 字`} />
                    <Row label="表格上限" value={`${config.chunking.maxTableChars} 字`} />
                  </dl>
                  <dl className="settings-list">
                    <h3>限制</h3>
                    <Row
                      label="上传上限"
                      value={formatBytes(config.limits.maxUploadBytes)}
                    />
                    <Row label="PDF 页数" value={config.limits.maxPdfPages} />
                    <Row label="版本" value={config.app.version} />
                    <Row label="服务" value={config.app.name} />
                  </dl>
                </div>
              </details>
            </>
          ) : (
            <div className="panel-empty">
              <Monitor size={18} />
              <strong>配置加载中</strong>
              <span>服务端没有返回 /api/config。</span>
            </div>
          )}
        </section>

        <section className="settings-section">
          <div className="section-head">
            <span className="section-index">03</span>
            <div>
              <h2>接口</h2>
              <p>示例 Hono 服务暴露的端点，集成方可以在外层加认证和租户路由。</p>
            </div>
          </div>
          <div className="endpoint-list">
            {[
              ["POST", "/api/documents/ingest"],
              ["GET", "/api/tasks/:id"],
              ["POST", "/api/chat"],
              ["GET", "/api/documents"],
              ["GET / POST / DELETE", "/api/memories"],
              ["GET", "/api/config"],
              ["GET", "/health"]
            ].map(([method, path]) => (
              <div key={path} className="endpoint-row">
                <span>{method}</span>
                <code>{path}</code>
              </div>
            ))}
          </div>
        </section>
      </div>
    </section>
  );
}