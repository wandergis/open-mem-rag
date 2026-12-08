# open-mem-rag

可嵌入 Node.js 服务的单实例中文文本 RAG 模块。它把文本类文档转成 Markdown、切片、写入 SQLite + `sqlite-vec`，并提供检索、流式对话和长期记忆。长期记忆默认使用 `mem0ai/oss`，也可以切到内置 lightweight 表。

## 范围

- 非 PDF：`@firecrawl/anydoc` 转 Markdown。
- PDF：`@firecrawl/pdf-inspector` 做页级分类和 Markdown 提取；纯文本页直接入库。
- 扫描页：默认返回 `OCR_REQUIRED` 和页码，不实现 OCR。
- 存储：一个模块实例对应一个 SQLite 文件；租户、认证、配额由集成方负责。
- 记忆：默认 `mem0ai/oss`，独立 `${dbPath}.mem0.db`；`memoryBackend: "lightweight"` 可切到内置表。
- 模型：通过 `Embedder` / `ChatModel` 注入；默认适配 Ollama，另带 `OpenAIChatModel` 可接 Magpie、vLLM、LM Studio 等 OpenAI 兼容网关。

## 安装与验证

```bash
npm install
npm run typecheck
npm run web:typecheck
npm test
npm run web:build
npm run build
```

测试使用 `HashEmbedder` 和 `MockChatModel`，不需要 Ollama、GPU 或 OCR 模型。

### 用 Magpie 网关做真实 LLM 冒烟测试

`OpenAIChatModel` 适配任何 OpenAI 兼容的 `/v1/chat/completions`，包括 Magpie 网关：

```bash
export MAGPIE_BASE_URL=http://127.0.0.1:3425
export MAGPIE_API_KEY=...
# 也可以复用 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN
# MAGPIE_MODEL 默认 qwen-token-plan/glm-5.3

npm run smoke:magpie
```

脚本会用 HashEmbedder 建一个临时知识库，上传中文文本 PDF，然后通过 Magpie 的 LLM 做引用问答；成功时打印回答和 sources 数。

### 完整 E2E（bge-m3 + Magpie + mem0）

先确保 Ollama 有 `bge-m3`：

```bash
ollama pull bge-m3
export MAGPIE_BASE_URL=http://127.0.0.1:3425
export MAGPIE_API_KEY=...
npm run smoke:full
```

这条链路会用真实 `bge-m3` 做文档和 mem0 的向量召回，用 Magpie LLM 做回答和 mem0 抽取，验证：

- 中文文本 PDF 入库和语义检索
- 带引用编号的 SSE 回答
- 第一轮偏好自动写入 mem0
- 新 session 仅靠 mem0 记忆回答偏好

## Web 界面

仓库自带一个可直接使用的本地知识工作台，包含对话、资料库、记忆和设置四个页面。

```bash
npm run web:build
npm run dev
```

打开 `http://localhost:3000`。界面的主要能力：

- 对话：流式回答、引用编号、资料片段与召回分数、记忆标签页。
- 资料库：拖拽上传、任务进度、文档切片数、删除确认。
- 记忆：按 `userId` 查看、手动新增、删除 mem0 记忆。
- 设置：服务端模型/存储只读配置、用户 ID、记忆开关、Top K、亮色/暗色主题。
- 移动端：底部导航；引用面板改为可开合的浮层。

前端开发时开两个终端：

```bash
npm run dev       # API + 静态文件服务，端口 3000
npm run web:dev   # Vite 开发服务器，端口 5173，/api 代理到 3000
```

### 用 Magpie 做对话模型

```bash
export CHAT_PROVIDER=openai
export OPENAI_BASE_URL=http://127.0.0.1:3425
export OPENAI_API_KEY=...
export OPENAI_MODEL=qwen-token-plan/glm-5.3
export OLLAMA_BASE_URL=http://127.0.0.1:11434
export EMBED_MODEL=bge-m3
export MEMORY_BACKEND=mem0
npm run dev
```

`CHAT_PROVIDER=ollama` 时使用本地 `qwen2.5:7b`。embedding 始终走 Ollama 的 `bge-m3`，mem0 的 embedding 和 LLM 可以分别通过 `MEM0_EMBED_BASE_URL`、`MEM0_LLM_BASE_URL` 覆盖。

## 模块用法

```ts
import {
  createRagModule,
  OllamaEmbedder,
  OllamaChatModel
} from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder: new OllamaEmbedder({
    baseUrl: "http://localhost:11434",
    model: "bge-m3",
    dimensions: 1024
  }),
  chatModel: new OllamaChatModel({
    baseUrl: "http://localhost:11434",
    model: "qwen2.5:7b",
    numCtx: 8192
  }),
  onScannedPages: "reject",
  memory: true,
  memoryBackend: "mem0",
  mem0: {
    baseUrl: "http://localhost:11434",
    embedModel: "bge-m3",
    chatModel: "qwen2.5:7b",
    infer: true
  }
});

const result = await rag.ingest({
  filename: "manual.pdf",
  data: pdfBuffer
});

for await (const event of rag.chat({
  query: "退款政策是什么？",
  sessionId: "session-1",
  userId: "user-1"
})) {
  if (event.type === "sources") console.log(event.sources);
  if (event.type === "token") process.stdout.write(event.token);
  if (event.type === "done") console.log(event.citations);
  if (event.type === "error") console.error(event.code, event.message);
}

await rag.close();
```

`ingest()` 返回 `{ docId, pages, chunks, warnings, skippedPages, deduped }`。重复上传同一内容会按 SHA-256 去重。

## 示例 HTTP 服务

```bash
cp .env.example .env
# 按需修改 OLLAMA_BASE_URL / 模型名
npm run dev
```

接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/documents/ingest` | `multipart/form-data`，字段名 `file`；返回 `202 { taskId }` |
| `GET` | `/api/tasks/:id` | 查询入库任务状态 |
| `GET` | `/api/documents` | 文档列表 |
| `DELETE` | `/api/documents/:id` | 删除文档及其向量 |
| `POST` | `/api/chat` | `{ query, sessionId?, userId?, topK?, useMemory? }`，SSE 事件流 |
| `GET` | `/api/memories?userId=` | 列出用户的 mem0 记忆 |
| `POST` | `/api/memories` | `{ userId, text }` 新增记忆 |
| `DELETE` | `/api/memories/:id?userId=` | 删除记忆 |
| `GET` | `/api/config` | 当前服务端公开配置，不包含密钥 |
| `GET` | `/health` | 健康检查 |

SSE 事件：

- `sources`：`{ sources, memories, sessionId }`
- `token`：`{ token }`
- `done`：`{ sessionId, messageId, citations: { valid, invalid } }`
- `error`：`{ code, message }`

示例适配器不包含认证和租户路由。集成方需要在网关或外层 Hono 中完成 API key/JWT 校验，并把租户映射到不同的 `dbPath`。

## PDF 与 OCR

`@firecrawl/pdf-inspector` 只做 native 文本分类/提取，不加载 OCR 模型。对于扫描页：

- `onScannedPages: "reject"`（默认）抛 `OcrRequiredError`，`pages` 是 1-indexed。
- `onScannedPages: "skip"` 跳过扫描页，保留文本页，并在 `warnings` / `skippedPages` 中说明。
- 没有 OCR 时，扫描件不会被静默当成空文档；集成方可以捕获 `OCR_REQUIRED` 并路由到自己的 OCR 服务。

平台说明：`@firecrawl/pdf-inspector` 1.27.2 提供 Linux x64/arm64（glibc/musl）、macOS arm64、Windows x64 的预编译包。macOS x64（Intel）没有预编译包，模块会自动回退到 anydoc 处理文本 PDF；扫描页检测在回退路径下不可用。生产部署建议 Linux x64/arm64。

## 数据与记忆

- SQLite 开启 WAL、`synchronous=NORMAL`、`busy_timeout=5000`。
- `sqlite-vec` 的 `vec0` 表使用 cosine 距离；写入主键使用 `BigInt`。
- 一个模块实例对应一个逻辑租户；不要跨租户共享同一个 `dbPath`。
- 长期记忆默认使用 mem0 OSS，落在 `${dbPath}.mem0.db`；mem0 使用 OpenAI 兼容的 Ollama embedder/LLM，并强制关闭匿名遥测。
- mem0 的 embedding 和 LLM 可以分开配置：`embedBaseUrl` / `embedApiKey` 指向 Ollama，`llmBaseUrl` / `llmApiKey` 指向 Magpie 或其他网关。
- mem0 默认 `infer: true`，由 LLM 抽取/合并记忆；qwen2.5:7b 的结构化输出需要实测，失败时可设 `MEM0_INFER=false`，退回直接存储原文。
- `memoryBackend: "lightweight"` 使用模块内置的 `memories` / `vec_memories` 表，适合离线测试或不引入 mem0 的部署。
- 记忆按 `user_id` 隔离，支持 `remember()` / `recall()` / `list()` / `forget()`；偏好句会在对话结束后异步写入。
- mem0 默认用中文指令抽取记忆；抽取语言仍可能受模型影响。
- Web 界面会同时显示本轮召回记忆和该 `userId` 的全部记忆，后者用于管理。
- mem0 没有公开 `close()`；一个进程内不要创建无上限的 mem0 模块实例。
- 会话历史按 `sessionId` 保存，默认最近 12 条、6000 字符，并受 `maxContextChars` 约束。

## 错误码

`OCR_REQUIRED`、`UNSUPPORTED_FORMAT`、`ENCRYPTED_DOCUMENT`、`MALFORMED_DOCUMENT`、`RESOURCE_LIMIT`、`DOCUMENT_TOO_LARGE`、`TOO_MANY_PAGES`、`EMPTY_DOCUMENT`、`INVALID_INPUT`、`NOT_FOUND`、`EMBEDDING_FAILED`、`CHAT_MODEL_FAILED`。

## 限制

- 不做扫描件 OCR。
- 不做多租户连接池、认证、计费、审计；这些属于集成方。
- Hono 示例的入库任务存在进程内存里，重启会丢失；生产应换持久队列。
- 示例上传会把文件读入内存；大文件场景建议流式解析或对象存储。
- SQLite 单实例；多副本需要集成方按租户分片或替换为共享存储。
- `pdf-inspector` 的 Markdown 可能包含 `<u>` 或拆分标题，`normalizeMarkdown` 覆盖了常见情况，仍建议用真实文档做回归。
- 没有内置 hybrid search/reranker；当前是向量召回，后续可以加 FTS5 + RRF。

## 目录

```text
src/
  index.ts
  server.ts
  core/        # db、chunker、normalize、ingest、retriever、memory、mem0、chat
  adapters/    # ollama、openai、hono
test/          # 离线测试与 fixtures
web/           # React + Vite 知识工作台
```

## 许可证

项目本身标记为 `UNLICENSED`。依赖许可证：anydoc MIT、pdf-inspector MIT、Hono MIT、better-sqlite3 MIT、sqlite-vec MIT OR Apache-2.0、mem0ai Apache-2.0、Ollama MIT；模型权重按其各自许可证使用。