# Open Mem RAG

可嵌入 Node.js 的本地知识库与长期记忆模块，带一个可直接使用的 Web 工作台。

文本 PDF、Office、EPUB、CSV、Markdown 和 TXT 会转成 Markdown，切片后写入 SQLite + `sqlite-vec`。问答先并行召回资料和 mem0 记忆，再交给本地 Ollama 或 OpenAI 兼容网关生成带引用的流式回答。

> 状态：`0.x`。核心模块和 API 已经可用，但接口、存储结构和默认 embedding 配置在 `1.0` 前仍可能调整。

[![CI](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-1f1d1a)
![UI](https://img.shields.io/badge/UI-React%2019%20%2B%20Vite-b8332b)

<img src="docs/assets/ui-chat-light.png" alt="Open Mem RAG 对话工作台" width="100%" />

## 为什么做这个

- **本地优先**：文档、向量、会话和记忆都在本机 SQLite 与 Ollama 中，适合私有部署。
- **PDF 分层处理**：`pdf-inspector` 先做页级分类和 Markdown 提取；扫描页和复杂版面可路由到 classic OCR 或 PaddleOCR-VL，未配置 OCR 时明确返回 `OCR_REQUIRED` 和页码。
- **双轨召回**：资料检索和长期记忆并行执行，引用与记忆分开展示，避免把偏好当成事实。
- **混合检索**：bge-m3 语义召回负责同义表达，jieba FTS5 负责型号、编号和专有词，RRF 融合两路结果。
- **追问改写**：多轮追问复用同一个对话模型补全成独立检索问题，失败或超时自动回退，不新增模型服务。
- **可嵌入模块**：核心是 `createRagModule()`，Hono 只是示例适配器；认证、租户、配额由集成方负责。
- **自带工作台**：对话、资料库、记忆、设置四个页面，青瓷（默认）、纸白、墨黑、炭火四套主题，命令面板与移动端布局。

## 功能

- 纯文本：Markdown、MDX、TXT、LOG 直接按 UTF-8 或 UTF-16 解码，不经过 anydoc。
- Office / EPUB / CSV：`@firecrawl/anydoc` 转 GitHub Flavored Markdown。
- PDF：`@firecrawl/pdf-inspector` 页级分类、表格/分栏 Markdown、扫描页检测。
- 中文切片：标题面包屑、表格保护、递归切分、80 字重叠、页码标记。
- OCR 路由：`OcrProvider` 接口，支持 classic OCR 与 PaddleOCR-VL 双后端，按页路由并在失败时回退；`OCR_ALL_PAGES` 可用 PDFium WASM 绕过分类处理纯扫描件。
- OCR 并发：Node 侧 `p-queue` 与 sidecar 内信号量双层限流，队列上限可配置。
- 检索：`better-sqlite3` + `sqlite-vec`，默认混合检索：bge-m3 向量 + jieba-wasm FTS5 + RRF 融合。适合语义问题和型号/编号这类精确词。
- 查询改写：`auto` 模式只在有历史且像追问时调用对话模型，改写结果仅用于检索；原始问题保留在会话里，失败时回退原文。
- 对话：SSE 流式输出、引用编号、资料片段与召回分数、停止与重试。
- 原文查看：上传的原文件按 `FILES_DIR` 保存；资料库可直接打开 PDF（EmbedPDF 懒加载）或 Markdown/TXT 预览，引用面板还能按页码跳转并搜索高亮命中片段。
- Wiki：Markdown frontmatter、`[[双链]]`、反向链接、标签筛选和本地图谱；带双链的笔记会同时进入 RAG 索引。原稿页保存每次入库后的规范 Markdown，可选择来源后用对话模型编译带来源标注的页面，先预览再保存。笔记支持新建、删除撤销、Markdown 编辑、原地重建索引、版本历史和差异恢复；改名会自动保留旧标题别名，已有双链不断。升级前已入库的 Markdown 可以运行 `npm run wiki:backfill` 补建笔记。
- 记忆：`mem0ai/oss` 默认，支持独立 embedding/LLM 网关、按 `userId` 隔离。
- 适配器：Ollama Embedder、Ollama Chat、OpenAI 兼容 Chat（Magpie、vLLM、LM Studio）。
- 可选：`memoryBackend: "lightweight"` 使用内置表，便于离线测试。

## 界面

<table>
  <tr>
    <td width="50%"><img src="docs/assets/ui-chat-light.png" alt="对话工作台" /><br /><sub>对话：流式回答与引用面板（青瓷）</sub></td>
    <td width="50%"><img src="docs/assets/ui-library.png" alt="资料库" /><br /><sub>资料库：上传、索引、原文查看与删除</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/ui-memory.png" alt="记忆" /><br /><sub>记忆：按用户查看和编辑</sub></td>
    <td width="50%"><img src="docs/assets/ui-settings.png" alt="设置" /><br /><sub>设置：服务端配置与本地偏好</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/assets/ui-wiki.png" alt="Wiki 双链与图谱" /><br /><sub>Wiki：双链、反向链接、本地图谱与 LLM 生成页</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/ui-chat-dark.png" alt="暗色主题" width="70%" />
  <br />
  <sub>墨黑主题</sub>
</p>

<p align="center">
  <img src="docs/assets/ui-mobile.png" alt="移动端" width="300" />
  <br />
  <sub>移动端：底部导航与可开合引用面板</sub>
</p>

## 快速开始

### 环境

- Node.js 22+
- [Ollama](https://ollama.com)，用于嵌入和可选的本地对话模型
- 可选：任意 OpenAI 兼容网关，例如 vLLM、LM Studio、Magpie

```bash
ollama pull quentinz/bge-small-zh-v1.5
ollama pull qwen2.5:7b
```

`bge-small-zh-v1.5` 是 CPU 友好的 512 维默认示例；`qwen2.5:7b` 只在 `CHAT_PROVIDER=ollama` 时需要。质量优先或有多余算力时可改用 `bge-m3` + `EMBED_DIM=1024`。

### 安装与启动

```bash
git clone https://github.com/wandergis/open-mem-rag.git
cd open-mem-rag

npm install
cp .env.example .env

npm run web:build
npm run dev
```

打开 <http://localhost:3000>。

`.env.example` 默认使用 `bge-small-zh-v1.5`（512 维）和 `qwen2.5:7b`。如果使用 OpenAI 兼容网关：

```bash
CHAT_PROVIDER=openai
OPENAI_BASE_URL=http://127.0.0.1:8000/v1
OPENAI_API_KEY=...
OPENAI_MODEL=your-chat-model
EMBED_MODEL=quentinz/bge-small-zh-v1.5
MEMORY_BACKEND=mem0
```

质量优先或有多余算力时，可以换用 1024 维的 `bge-m3`；切换向量维度后旧库不能直接复用：

```bash
ollama pull bge-m3
EMBED_MODEL=bge-m3
EMBED_DIM=1024
DB_PATH=./data/knowledge-m3.db
```

查询改写默认开启 `auto`，复用上面的对话模型：

```bash
QUERY_REWRITE=auto              # off | auto | always
QUERY_REWRITE_TIMEOUT_MS=3000
```

完整环境变量见 [docs/configuration.md](docs/configuration.md)。

### OCR provider

默认不启动 OCR。需要扫描页或复杂版面时：

```bash
# 简单扫描件，CPU batch 路径
docker compose -f sidecars/classic-ocr/docker-compose.yml up --build

# 复杂表格、公式、双栏
docker compose -f sidecars/paddleocr-vl/docker-compose.yml up --build

ON_SCANNED_PAGES=ocr
OCR_PROVIDER=auto
OCR_CLASSIC_URL=http://127.0.0.1:8081/ocr
OCR_VL_URL=http://127.0.0.1:8082/ocr
OCR_CLASSIC_CONCURRENCY=1
```

`auto` 会把简单扫描页交给 classic OCR，把表格、公式和复杂版面交给 VL。没有部署 sidecar 时保持 `OCR_PROVIDER=none`，扫描页会返回 `OCR_REQUIRED`。classic sidecar 见 [sidecars/classic-ocr/README.md](sidecars/classic-ocr/README.md)，VL sidecar 见 [sidecars/paddleocr-vl/README.md](sidecars/paddleocr-vl/README.md)。

纯扫描 PDF 可以跳过原生 PDF 分类：

```bash
ON_SCANNED_PAGES=ocr
OCR_ALL_PAGES=true
OCR_PROVIDER=classic
```

页数由 `@hyzyla/pdfium` 的 WASM 版本读取，适合 macOS x64 等没有 `pdf-inspector` 原生包的平台。Node 版本要求 22+。

### 可选：LiteParse / OCRia CPU 快速路径

[LiteParse](https://github.com/run-llama/liteparse) 是另一个 PDF 解析器，可以用 32M 参数的 OCRia-nano 在 CPU 上处理扫描件、表格和版面：

```bash
npm install -g @llamaindex/liteparse
lit models pull ocria-nano
PDF_PARSER=liteparse
LITEPARSE_OCR_BACKEND=ocria-nano
```

这时 PDF 会整体交给 LiteParse，跳过 pdf-inspector 和 OCR provider 路由。想继续用 PaddleOCR-VL 处理复杂版面时保持 `PDF_PARSER=native`。

LiteParse 的 Tesseract 回退只适合无模型环境做冒烟，中文扫描件和表格不要用它。质量优先的中文 CPU 路径是 `PDF_PARSER=native` + `OCR_PROVIDER=classic`（PaddleOCR PP-StructureV3）；复杂版面再切 `OCR_PROVIDER=vl`。

许可证需要单独注意：LiteParse 代码是 Apache-2.0，OCRia 权重是修改版 OpenRAIL，超过收入/融资阈值或用于竞争的文档解析产品需要商业许可；权重不随本仓库分发。当前 LiteParse 2.23 在 Intel macOS 上没有 OCRia 的 ONNX Runtime 构建，`lit models pull ocria-nano` 会失败，Linux、Apple Silicon 和 Windows 可用。可以先在目标机器上跑：

```bash
npm run smoke:liteparse -- path/to/chinese-scan.pdf
```

在 2 vCPU/7.8 GB 的测试环境里，classic OCR 热请求约 44 到 54 秒/页，内存约 3.3 GB；公式识别默认关闭，当前 CPU 配置不适合开启。

### 前端开发

```bash
npm run dev       # API 与静态文件，端口 3000
npm run web:dev   # Vite 开发服务器，端口 5173，代理 /api
```

## 模块用法

```ts
import {
  createRagModule,
  OllamaEmbedder,
  OpenAIChatModel
} from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder: new OllamaEmbedder({
    baseUrl: "http://localhost:11434",
    model: "bge-m3",
    dimensions: 1024
  }),
  chatModel: new OpenAIChatModel({
    baseUrl: "http://127.0.0.1:3425",
    apiKey: process.env.MAGPIE_API_KEY,
    model: "qwen-token-plan/glm-5.3"
  }),
  memoryBackend: "mem0",
  mem0: {
    embedBaseUrl: "http://localhost:11434",
    llmBaseUrl: "http://127.0.0.1:3425",
    llmApiKey: process.env.MAGPIE_API_KEY,
    embedModel: "bge-m3",
    chatModel: "qwen-token-plan/glm-5.3",
    infer: true
  },
  queryRewrite: { mode: "auto", timeoutMs: 3000 }
});

await rag.ingest({ filename: "manual.pdf", data: pdfBuffer });

for await (const event of rag.chat({
  query: "退款政策是什么？",
  sessionId: "session-1",
  userId: "user-1"
})) {
  if (event.type === "sources") console.log(event.sources, event.memories);
  if (event.type === "token") process.stdout.write(event.token);
  if (event.type === "done") console.log(event.citations);
  if (event.type === "error") console.error(event.code, event.message);
}

await rag.close();
```

一个模块实例对应一个逻辑租户或知识库。`dbPath` 由调用方传入；模块不读取租户请求头，也不创建全局单例。

## 架构

```mermaid
flowchart LR
  Upload[上传文件] --> Router{格式路由}
  Router -->|PDF| Inspector[pdf-inspector 页级分类]
  Router -->|Office / EPUB / CSV| AnyDoc[anydoc 转 Markdown]
  Router -->|Markdown / TXT| Plain[UTF-8 / UTF-16 直接读取]
  Plain --> Normalize
  Inspector -->|文本页| Normalize[Markdown 清洗]
  Inspector -->|扫描页| OCR[OcrProvider 按页路由]
  Scanned[纯扫描 PDF] -. OCR_ALL_PAGES .-> PDFium[PDFium WASM 页数] --> OCR
  OCR -->|简单版面| Classic[Classic OCR sidecar]
  OCR -->|表格 / 公式 / 复杂版面| VL[PaddleOCR-VL + llama-server]
  Classic --> Normalize
  VL --> Normalize
  AnyDoc --> Normalize
  Normalize --> Chunker[中文切片]
  Chunker --> Embed[bge-m3]
  Embed --> DB[(SQLite + sqlite-vec)]
  Chunker --> FTS[(FTS5 + jieba)]

  Query[用户问题] --> Rewrite[追问改写<br/>复用对话模型]
  Rewrite --> Recall[并行召回]
  DB --> Recall
  FTS --> Recall
  mem0[(mem0 OSS)] --> Recall
  Recall --> RRF[RRF 融合]
  RRF --> Prompt[System Prompt + 引用校验]
  Prompt --> LLM[Ollama / OpenAI 兼容]
  LLM --> SSE[SSE 回答 + 引用]
  SSE -.偏好写入.-> mem0
```

更细的模块边界、PDF 路由、OCR 分流、查询改写、数据模型和记忆链路见 [docs/architecture.md](docs/architecture.md)。

## HTTP API

示例 Hono 服务：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/documents/ingest` | 上传文件，返回任务 ID |
| `GET` | `/api/tasks/:id` | 查询入库任务 |
| `POST` | `/api/chat` | SSE 流式问答 |
| `GET` | `/api/documents` | 文档列表，含 `fileAvailable` |
| `GET` | `/api/documents/:id/file` | 原始文件，供资料库和引用查看器使用 |
| `DELETE` | `/api/documents/:id` | 删除文档与向量 |
| `GET` | `/api/wiki` | Wiki 笔记列表 |
| `POST` | `/api/wiki` | 新建 Wiki 笔记 |
| `GET` | `/api/wiki/:id` | 笔记正文、出链和反向链接 |
| `PUT` | `/api/wiki/:id` | 保存 Markdown 并重建该笔记索引 |
| `GET` | `/api/wiki/:id/revisions` | 版本历史列表 |
| `GET` | `/api/wiki/:id/revisions/:revisionId` | 单个历史版本 |
| `GET` | `/api/wiki/graph` | 双链图节点和边 |
| `GET` | `/api/sources` | 已保存的原稿 Markdown 列表 |
| `GET` | `/api/sources/:id` | 单篇原稿 Markdown |
| `POST` | `/api/wiki/compile` | 从选中的原稿生成预览草稿 |
| `POST` | `/api/wiki/apply` | 保存确认后的 Wiki 页面 |
| `GET` | `/api/memories?userId=` | 记忆列表 |
| `POST` | `/api/memories` | 新增记忆 |
| `DELETE` | `/api/memories/:id?userId=` | 删除记忆 |
| `GET` | `/api/config` | 公开配置，不含密钥 |
| `GET` | `/health` | 健康检查 |

SSE 事件、请求体和错误码见 [docs/api.md](docs/api.md)。

## 测试

```bash
npm run typecheck
npm run web:typecheck
npm test
npm run eval:ci
npm run web:build
npm run build
```

离线测试使用 `HashEmbedder` 和 `MockChatModel`，不需要 GPU 或模型。

检索评估：

```bash
npm run eval            # HashEmbedder + 混合检索
npm run eval:vector     # 纯向量对照
npm run eval:real       # 真实 bge-m3，需要 Ollama
npm run eval:rewrite    # 40 条多轮追问，reference 对照，CI 使用
npm run eval:rewrite:real # bge-m3 + 真实改写模型，需要 Magpie
```

当前基线：HashEmbedder 混合检索 `recall 97.2% / ndcg 95.4%`，bge-m3 混合检索 `recall 97.9% / ndcg 97.3%`。多轮追问集 40 条：原追问 `recall 97.5% / mrr 84.6% / ndcg 87.9%`，auto 改写后 `100% / 98.8% / 99.1%`，平均改写耗时约 1.1 秒。指标定义、人工抽查结论和用例见 [docs/evaluation.md](docs/evaluation.md)。

真实链路：

```bash
# Magpie + 本地 bge-m3 + mem0
MAGPIE_API_KEY=... npm run smoke:full
```

`pdf-inspector` 在 Linux 上使用真实原生包；macOS x64 没有预编译包，模块会自动回退到 anydoc 处理文本 PDF。

## 项目结构

```text
src/
  core/        # db、tokenizer、chunker、normalize、ingest、pdf、pdfium、ocr、retriever、memory、mem0、chat
  adapters/    # ollama、openai、hono
  server.ts    # 示例 HTTP 服务
web/           # React + Vite 工作台
sidecars/      # classic OCR 与 PaddleOCR-VL sidecar
test/          # 离线测试与 fixtures
eval/          # 中文检索评估集与运行器
docs/          # 架构、配置、API、开发与实施计划
scripts/       # Magpie 冒烟与完整 E2E
```

## 文档

- [架构与数据模型](docs/architecture.md)
- [配置与环境变量](docs/configuration.md)
- [HTTP API 与 SSE](docs/api.md)
- [开发、测试与调试](docs/development.md)
- [检索评估集](docs/evaluation.md)
- [Classic OCR 实测](docs/ocr-acceptance.md)
- [路线图与优化项](docs/ROADMAP.md)
- [实施计划](docs/PLAN.md)
- [AGENTS.md](AGENTS.md)：给 AI 编码代理的仓库说明
- [CONTRIBUTING.md](CONTRIBUTING.md)：贡献指南
- [SECURITY.md](SECURITY.md)：漏洞报告与安全边界
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)：社区行为准则
- [CHANGELOG.md](CHANGELOG.md)：版本记录

## 限制

- 扫描件 OCR 需要单独部署 sidecar；未部署或 `OCR_PROVIDER=none` 时返回 `OCR_REQUIRED` 和页码。仓库提供 classic、PaddleOCR-VL 和 `OCR_ALL_PAGES` 路径。
- 不做多租户连接池、认证、计费、审计；这些属于集成方。
- SQLite 单实例；多副本需要按租户分片或替换共享存储。
- 示例上传会读入内存，任务状态存在进程内；生产需要持久队列和流式上传。
- 示例服务的原文文件端点没有认证；接入产品时需要在外层加鉴权和文档级权限。文件按整文件读入内存，生产建议改为流式或 Range 响应。
- 当前默认是混合检索；设置 `HYBRID_SEARCH=false` 可退回纯向量召回。
- mem0 没有公开 `close()`；一个进程内的模块实例数量需要有界。

## 贡献

欢迎 issue 和 pull request。提交前请跑 `npm run typecheck`、`npm run web:typecheck`、`npm test`、`npm run web:build`。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

安全问题请走私密报告，不要开 public issue；范围与依赖说明见 [SECURITY.md](SECURITY.md)。

## License

[MIT](LICENSE)

主要依赖许可证：anydoc MIT、pdf-inspector MIT、jieba-wasm MIT、@hyzyla/pdfium MIT（PDFium BSD）、mem0ai Apache-2.0、sqlite-vec MIT OR Apache-2.0、Hono MIT、EmbedPDF Apache-2.0（PDFium BSD）、LiteParse Apache-2.0。OCRia-nano 权重使用独立的修改版 OpenRAIL，不属于 MIT，也不随仓库分发；模型权重按其各自许可证使用。