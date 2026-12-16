# open-mem-rag 轻量文本 RAG 模块实施计划

> 状态：主体已实现。本文保留最初的实施计划和验收项；当前行为、目录和已知限制以 [README](../README.md) 与 [architecture.md](architecture.md) 为准。

## 1. 目标

构建一个可嵌入 Node.js 服务的单实例 RAG 模块，支持常见文档格式，并对中文文本做了分词和检索优化：

- Markdown 和纯文本（md/markdown/mdx/txt/text/log）直接按 UTF-8 或 UTF-16 解码，不经过转换器。
- 其他非 PDF 文档（docx/xlsx/pptx/odt/rtf/epub/csv 等）使用 `@firecrawl/anydoc` 转 Markdown。
- PDF 使用 `@firecrawl/pdf-inspector` 做页级分类和 Markdown 提取。
- 文本页直接入库；扫描页/图片页可通过 `OcrProvider` 路由到 classic OCR 或 PaddleOCR-VL，未配置时返回 `OCR_REQUIRED`。
- SQLite + `sqlite-vec` 做本地向量检索，FTS5 + jieba 做关键词混合检索。
- 提供可注入的 Embedder / ChatModel 接口，默认适配 Ollama。
- 提供会话历史、引用溯源、长期记忆；记忆默认使用 mem0 OSS，可切换为内置 lightweight 表。
- 租户、认证、配额、审计由集成方负责。模块自身不读取租户请求头，不拼接租户路径。

## 2. 明确不做

- 核心进程不加载 PaddleOCR-VL、llama-server、native PDFium、Poppler、MuPDF、Ghostscript；`OCR_ALL_PAGES` 只用 PDFium WASM 读取页数。
- OCR 通过 sidecar 提供；没有 provider 时只负责识别并返回扫描页页码。
- 不实现多租户连接池、LRU、`tenant_{id}.db`、`x-tenant-id` 中间件。
- 不做多租户管理后台、计费、RBAC、审计；仓库内的 Web 工作台是单实例示例。
- 不保证多副本部署；SQLite 单实例是当前边界。

## 3. 技术栈

| 用途 | 选型 | 许可证 |
| --- | --- | --- |
| PDF 分类/页级 Markdown | `@firecrawl/pdf-inspector` | MIT |
| 非 PDF 转 Markdown | `@firecrawl/anydoc` | MIT |
| HTTP（仅示例适配器） | `hono` + `@hono/node-server` | MIT |
| 存储 | `better-sqlite3` + `sqlite-vec` | MIT / MIT OR Apache-2.0 |
| 中文分词 | `jieba-wasm` + SQLite FTS5 | MIT |
| 本地模型 | Ollama（`bge-m3`, `qwen2.5:7b`） | MIT / 模型各自许可证 |
| 对话网关 | OpenAI 兼容 `OpenAIChatModel`（Magpie/vLLM/LM Studio） | 无 |
| Web 界面 | React 19 + Vite | MIT |
| 长期记忆 | `mem0ai/oss`（默认），内置 lightweight 表（可选） | Apache-2.0 |
| 并发控制 | 嵌入按批调用（Embedder 内部批处理） | 无 |

Node.js 22+。

## 4. 目录结构

```text
open-mem-rag/
├── README.md
├── LICENSE
├── AGENTS.md
├── CONTRIBUTING.md
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── .env.example
├── .gitignore
├── docs/
│   ├── PLAN.md
│   ├── architecture.md
│   ├── configuration.md
│   ├── api.md
│   ├── development.md
│   ├── evaluation.md
│   ├── ROADMAP.md
│   └── ocr-acceptance.md
├── src/
│   ├── index.ts                 # 公共导出
│   ├── server.ts                # 示例 HTTP 服务入口
│   ├── core/
│   │   ├── types.ts
│   │   ├── errors.ts
│   │   ├── db.ts                # SQLite WAL + sqlite-vec + schema
│   │   ├── normalize.ts         # PDF Markdown 清洗
│   │   ├── chunker.ts           # 中文结构感知切片
│   │   ├── embedder.ts          # Embedder 接口 + HashEmbedder
│   │   ├── chat-model.ts        # ChatModel 接口 + MockChatModel
│   │   ├── pdf.ts               # pdf-inspector 适配 + 能力检测
│   │   ├── pdfium.ts            # PDFium WASM 页数读取（OCR_ALL_PAGES）
│   │   ├── ocr.ts               # OCR provider、HTTP sidecar、classic/VL 路由与队列
│   │   ├── ingest.ts            # 格式路由、PDF 分类、入库
│   │   ├── retriever.ts         # 向量 + FTS5 + RRF 混合检索
│   │   ├── tokenizer.ts         # jieba-wasm 中文分词
│   │   ├── memory.ts            # lightweight 记忆（可选）
│   │   ├── mem0.ts              # mem0 OSS 记忆适配器（默认）
│   │   ├── chat.ts              # 召回、Prompt、流式生成、引用
│   │   └── rag.ts               # createRagModule 工厂
│   └── adapters/
│       ├── ollama.ts            # Ollama Embedder/ChatModel
│       ├── openai.ts            # OpenAI 兼容 ChatModel（Magpie/vLLM/LM Studio）
│       └── hono.ts              # 示例 HTTP 适配器
├── web/                         # React + Vite 知识工作台
│   ├── src/
│   ├── index.html
│   └── vite.config.ts
├── sidecars/
│   ├── classic-ocr/             # PaddleOCR PP-StructureV3
│   └── paddleocr-vl/            # PaddleOCR-VL + llama-server
├── eval/                        # 中文检索评估集与运行器
└── test/
    ├── fixtures/
    └── *.test.ts
```

## 5. 模块接口

```ts
import { createRagModule } from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/knowledge.db",
  embedder: new OllamaEmbedder({ baseUrl: "http://localhost:11434", model: "bge-m3", dimensions: 1024 }),
  chatModel: new OllamaChatModel({ baseUrl: "http://localhost:11434", model: "qwen2.5:7b", numCtx: 8192 }),
  onScannedPages: "reject", // 或 "skip"
  memory: true,
  memoryBackend: "mem0", // 或 "lightweight"
  mem0: {
    baseUrl: "http://localhost:11434",
    embedModel: "bge-m3",
    chatModel: "qwen2.5:7b",
    infer: true
  }
});

await rag.ingest({ filename: "manual.pdf", data: buffer });

for await (const event of rag.chat({ query: "退款政策是什么？", sessionId, userId })) {
  // sources / token / done / error
}

await rag.close();
```

约束：

- 一个模块实例对应一个逻辑租户/知识库；`dbPath` 由调用方传入。
- 模块不读取 `process.env`、不信任 `x-tenant-id`、不创建全局单例。
- 所有外部模型通过 `Embedder` / `ChatModel` 注入。
- `close()` 释放模块自己的 SQLite 连接；mem0 没有公开 close，模块实例数量需要有界。

## 6. PDF 路由

```text
Buffer
  ├─ anydoc.formatFromBytes / formatFromExtension
  ├─ 非 PDF → anydoc.toMarkdownBytes → chunk
  └─ PDF
       ├─ OCR_ALL_PAGES=true 且 onScannedPages="ocr"
       │    └─ PDFium WASM 页数 → OcrProvider 全页 OCR → normalize → chunk
       ├─ pdf-inspector.classifyPdfAsync
       │    ├─ 无扫描页 → extractPagesMarkdownAsync → normalize → chunk
       │    └─ 有扫描页
       │         ├─ onScannedPages = "reject" → OcrRequiredError(pages)
       │         ├─ onScannedPages = "skip"   → 提取文本页 + warnings
       │         └─ onScannedPages = "ocr"    → OcrProvider 按页替换 → normalize → chunk
       └─ pdf-inspector 不可用（如 macOS x64）
            └─ anydoc.toMarkdownBytes 兜底；需要 OCR 时用 OCR_ALL_PAGES
```

注意：

- `classifyPdf().pagesNeedingOcr` 是 0-indexed；`extractPagesMarkdown().pagesNeedingOcr` 是 1-indexed；模块对外统一 1-indexed。
- `extractPagesMarkdownAsync` 走 libuv 线程池，不使用同步版本。
- 只调用 pdf-inspector 的 native 分类/提取，不调用 `processPdfWithOcr`；全页 OCR 只用 PDFium WASM 读页数，不加载 native PDFium 或 OCR 模型。
- `@firecrawl/pdf-inspector` 当前预编译包覆盖 Linux x64/arm64（glibc/musl）、macOS arm64、Windows x64；macOS x64 需要 Docker/Linux 或源码构建。

## 7. 数据模型

```sql
docs(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  page_count INTEGER,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

doc_chunks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  page_no INTEGER,
  chunk_index INTEGER NOT NULL,
  heading_path TEXT,
  text TEXT NOT NULL,
  embed_text TEXT NOT NULL,
  hash TEXT NOT NULL,
  token_count INTEGER,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE vec_chunks USING vec0(
  chunk_id INTEGER PRIMARY KEY,
  embedding FLOAT[1024] distance_metric=cosine
);

messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  user_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

memories(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, hash)
);

CREATE VIRTUAL TABLE vec_memories USING vec0(
  memory_id INTEGER PRIMARY KEY,
  embedding FLOAT[1024] distance_metric=cosine
);
```

实现注意：

- `better-sqlite3` 把 JS number 绑成 REAL；写 `vec0` 主键必须用 `BigInt`。
- `vec0` 没有外键；删除文档/记忆时手动删向量行。
- `db.transaction()` 回调是同步的，嵌入请求在事务外完成。
- 距离统一用 cosine；对外 `score = 1 - distance`。

## 8. 切片策略

- 按 Markdown 标题维护标题栈，生成 `headingPath`（如 `一 > 1.2`）。
- 切片正文保留干净 `text`；送嵌入的 `embedText` 前缀面包屑。
- 表格识别连续 `|...|` 行，1200 字以内整表保留；超长表格按行拆分并重复表头。
- 普通段落超过 500 字时，按 `\n\n` → `。` → `；` → `\n` 递归切分，保留 80 字重叠。
- 识别 `<!-- page:N -->` 页码标记，写入 `page_no`。
- 代码围栏内的 `#` 不作为标题。

## 9. 对话与记忆

- `chat()` 先并行召回文档和记忆，再推送 `sources`，随后逐 token 推送。
- Prompt 使用 JSON 包裹参考文档和用户记忆，明确“仅依据 reference_docs 回答，不足则说明”。
- 会话历史按 `session_id` 读取最近 N 条，并按字符预算截断。
- 生成结束后写入 user/assistant 消息。
- 记忆默认使用 `mem0ai/oss`：显式 `remember()` / `recall()` / `forget()`，偏好句在对话结束后自动 `add`，按 `user_id` 过滤。
- mem0 使用自己的 SQLite 文件（默认 `${dbPath}.mem0.db`），显式配置 OpenAI 兼容的 Ollama embedder/LLM；`MEM0_TELEMETRY=false`。
- mem0 的 embedding 与 LLM 可分别配置：`embedBaseUrl` 指向 Ollama，`llmBaseUrl` 指向 Magpie 等兼容网关。
- mem0 默认 `infer: true`，由 LLM 抽取值；qwen2.5:7b 的 JSON 输出需要实测，失败时用 `infer: false` 直接存原文。
- `memoryBackend: "lightweight"` 可切到内置 `memories` / `vec_memories` 表，用于离线测试或不引入 mem0 的部署。
- mem0 没有公开 `close()`；一个模块实例常驻一个 mem0 实例，模块数量需要有界。
- 引用校验：解析 `[n]`，返回 valid/invalid 列表。

## 10. 错误码

| 错误码 | 含义 |
| --- | --- |
| `OCR_REQUIRED` | PDF 包含扫描页/图片页，`pages` 为 1-indexed |
| `UNSUPPORTED_FORMAT` | 不支持的文件格式 |
| `ENCRYPTED_DOCUMENT` | 加密文档 |
| `MALFORMED_DOCUMENT` | 结构损坏 |
| `RESOURCE_LIMIT` | 超出解析安全限制 |
| `DOCUMENT_TOO_LARGE` | 超过大小限制 |
| `TOO_MANY_PAGES` | 超过页数限制 |
| `EMPTY_DOCUMENT` | 没有可入库文本 |
| `INVALID_INPUT` | 参数校验失败 |
| `NOT_FOUND` | 文档/记忆不存在 |
| `EMBEDDING_FAILED` | 嵌入服务失败 |
| `CHAT_MODEL_FAILED` | 对话模型失败 |

## 11. 里程碑

### M1：文本 RAG 核心

- 工程骨架、`createRagModule`、SQLite/sqlite-vec、anydoc + pdf-inspector、normalizer、chunker。
- HashEmbedder / MockChatModel，保证离线测试。
- 文本 PDF、CSV、Markdown、TXT 入库；混合检索；流式回答；引用。
- 扫描 PDF 在未配置 OCR 时返回 `OCR_REQUIRED`；混合 PDF 支持 reject/skip/ocr。

验收：

- `npm run typecheck`、`npm test`、`npm run build` 通过。
- 中文文本 PDF 可入库并召回；`chat` 先 `sources` 后 `token`。
- 扫描 PDF 返回正确页码；两个不同 `dbPath` 互不读取。
- Node 依赖树中没有 PDFium/sharp/llama-server；PaddleOCR 只在可选 sidecar 中。

### M2：真实模型与会话

- Ollama `bge-m3` / `qwen2.5:7b` 适配器。
- `num_ctx=8192`、字符预算、query rewrite（auto）、引用校验。
- 会话历史、长期记忆；`num_ctx` 和上下文预算可配置。

验收：

- 配置 Ollama 后可完成真实问答。
- 第二轮对话能引用第一轮内容，并体现用户偏好。
- Ollama 不可用时返回 `EMBEDDING_FAILED` / `CHAT_MODEL_FAILED`，不挂起。

### M3：示例 HTTP 适配器

- `adapters/hono.ts`：`POST /api/documents/ingest`、`GET /api/tasks/:id`、`POST /api/chat`（SSE）、`GET /health`。
- 上传大小限制、任务状态、SSE 取消。
- 不包含租户/认证；README 说明集成方需要包一层。

验收：

- `curl` 上传文本 PDF → 轮询任务 → SSE 对话 → 第二轮验证记忆。
- 上传扫描 PDF 返回 `OCR_REQUIRED`。
- 客户端断开时上游请求取消。

### M4：Web 知识工作台

- `web/` React + Vite 前端，由 Hono 静态托管。
- 对话页：SSE 流、引用编号、资料/记忆侧栏、停止与重试。
- 资料库：拖拽上传、任务进度、文档列表、乐观删除与撤销。
- 记忆页：按 `userId` 查看、新增、删除 mem0 记忆。
- 设置页：服务端只读配置、用户 ID、记忆开关、Top K、纸白/墨黑/青瓷/炭火主题。
- 移动端底部导航与可开合引用面板；`⌘K` 命令面板。

验收：

- 桌面和 375px 宽度都能完成上传、问答、查看引用、管理记忆。
- 关闭记忆后对话不再召回 mem0；重新开启后恢复。
- 四套主题下文字对比度与布局正常。

## 12. 已知限制

- 扫描件 OCR 需要单独部署 classic 或 PaddleOCR-VL sidecar；未部署时返回 `OCR_REQUIRED`。
- `pdf-inspector` 的 Markdown 可能带 `<u>` 标签或拆分标题，normalizer 只覆盖常见情况；需要用真实文档回归。
- macOS x64 无法直接加载 `pdf-inspector` 预编译包；本地用 anydoc 兜底，Linux CI 测 pdf-inspector。
- SQLite 单实例；多副本、跨节点共享需要集成方自行分片或替换存储。
- 记忆默认是 mem0 OSS；没有接 mem0 的图谱/额外托管能力。mem0 没有公开 close，模块实例数量要有界；需要完全无 mem0 依赖时用 `memoryBackend: "lightweight"`。

后续优化项见 [ROADMAP.md](ROADMAP.md)。
