# 配置

配置分为三类：

1. 服务端环境变量：模型、存储、限制、静态服务。
2. 模块调用参数：`createRagModule()` 的 `dbPath`、`embedder`、`chatModel`、`mem0` 等。
3. 浏览器本地偏好：`userId`、记忆开关、Top K、主题，保存在 `localStorage`。

## 环境变量

复制 `.env.example` 为 `.env`。示例服务启动时会尝试读取它。

### 服务

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 端口 |
| `DB_PATH` | `./data/knowledge.db` | 知识库 SQLite 文件 |
| `APP_VERSION` | `0.11.0` | `/api/config` 里展示的版本 |
| `FILES_DIR` | `./data/files` | 原始文件存储目录，供资料库和引用查看器使用 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `PDF_PARSER` | `native` | `native`、`liteparse`、`opendataloader` 或 `mupdf` |
| `LITEPARSE_BIN` | `lit` | LiteParse CLI 路径 |
| `LITEPARSE_OCR_BACKEND` | `ocria-nano` | `ocria-nano`；`tesseract` 仅作回退/诊断 |
| `LITEPARSE_TIMEOUT_MS` | `300000` | 整份 PDF 的 LiteParse 超时 |
| `MUPDF_PYTHON` | `python3` | 安装 PyMuPDF 的 Python 可执行文件 |
| `MUPDF_TABLES` | `true` | 用 PyMuPDF `find_tables()` 提取表格 |
| `MUPDF_TIMEOUT_MS` | `300000` | 整份 PDF 的 MuPDF 超时 |
| `OPENDATALOADER_TABLE_METHOD` | `default` | `default` 或 `cluster`；复杂表格可试 cluster |
| `OPENDATALOADER_USE_STRUCT_TREE` | `false` | tagged PDF 优先使用结构树 |
| `OPENDATALOADER_URL` | 空 | 常驻 sidecar 地址，例如 `http://127.0.0.1:8084` |
| `OPENDATALOADER_TOKEN` | 空 | sidecar bearer token |
| `OPENDATALOADER_TIMEOUT_MS` | `300000` | sidecar 单次请求超时 |
| `ON_SCANNED_PAGES` | `reject` | `reject`、`skip` 或 `ocr` |
| `OCR_ALL_PAGES` | `false` | 全页 OCR，跳过原生 PDF 分类；页数用 PDFium WASM 读取 |

### OCR

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OCR_PROVIDER` | `none` | `none`、`auto`、`classic`、`vl` 或 `vlm` |
| `OCR_CLASSIC_URL` | 空 | classic OCR sidecar 的 `/ocr` 地址 |
| `OCR_VL_URL` | 空 | PaddleOCR-VL sidecar 的 `/ocr` 地址 |
| `OCR_TIMEOUT_MS` | `120000` | 单次 OCR 请求超时 |
| `OCR_MAX_PAGES_PER_REQUEST` | `4` | 每次请求最多页数 |
| `OCR_CLASSIC_CONCURRENCY` | `1` | classic 出站并发 |
| `OCR_VL_CONCURRENCY` | `1` | VL 出站并发 |
| `OCR_MAX_QUEUE` | `64` | 每类 provider 的最大等待队列 |
| `OCR_FALLBACK_TO_VL` | `true` | classic 失败时回退 VL |
| `OCR_ROUTE_COMPLEX_PAGES` | `false` | 文本页含表格/复杂版面时也送 OCR |
| `OCR_AUTO_VLM` | `complex` | `auto` 模式下 VLM 策略：`complex`、`fallback` 或 `off` |
| `VLM_BASE_URL` | 空 | OpenAI 兼容 VLM 地址；openai/magpie 模式下留空则复用 `OPENAI_BASE_URL` |
| `VLM_API_KEY` | 空 | VLM API key；留空则复用 `OPENAI_API_KEY` |
| `VLM_MODEL` | 空 | 视觉模型 ID；留空则复用 `OPENAI_MODEL`/`MAGPIE_MODEL`，该模型必须支持 image |
| `VLM_DPI` | `150` | 页面渲染分辨率 |
| `VLM_MAX_DIMENSION` | `1800` | 图片最长边上限 |
| `VLM_MAX_TOKENS` | `8192` | 单页输出上限；密集页可给 12288 |
| `VLM_REASONING_EFFORT` | `low` | `low`、`high`、`max` 或 `none` |
| `VLM_CONCURRENCY` | `2` | 页级 VLM 并发 |
| `VLM_TIMEOUT_MS` | `120000` | 单页请求超时 |
| `VLM_MAX_RETRIES` | `1` | 空输出/截断/网络错误重试次数 |

`auto` 会按页路由：简单扫描页走 classic，表格、公式和复杂版面走 VL。没有 sidecar 时保持 `none`。

自动路由的完整分工：

| 页面情况 | 默认链路 |
| --- | --- |
| 数字文本页，无复杂版面 | 不送 OCR，保留文本层 |
| 简单扫描页 | classic |
| 表格、公式、复杂版面 | VL |
| classic 失败 | VL，再 VLM（如果配置） |
| VL 失败 | VLM，再 classic |
| 只有 VLM 可用 | VLM |

`OCR_AUTO_VLM=complex`（默认）时表格/公式/复杂页优先 VLM；`fallback` 让 VLM 只做失败回退；`off` 时 `auto` 不使用 VLM。

不同链路的性价比：

| 链路 | 适合 | 速度/成本 | 依赖 |
| --- | --- | --- | --- |
| 文本层 | 数字版正文、标题、表格文本 | 毫秒级，结果确定 | 无 |
| classic OCR | 简单扫描件、票据、打印体 | 2 vCPU 实测约 40–65 秒/页；无按页 API 费用 | classic sidecar、模型下载 |
| VL OCR | 表格、公式、复杂版面 | 取决于 llama-server/GPU，通常比 CPU classic 快 | PaddleOCR-VL sidecar/model |
| VLM OCR | 图表、手写、复杂版式，或没有 VL OCR 时 | 5–20 秒/页，DeepSeek Flash 约 `$0.00175/页` | 任意 OpenAI 兼容多模态模型，可复用主问答模型 |

VLM 端点会收到页面图片；端点在本机还是远程由部署决定。

没有 PaddleOCR-VL 时，VLM 是最容易接入的复杂页方案。`CHAT_PROVIDER=openai|magpie` 且 `OPENAI_MODEL`/`MAGPIE_MODEL` 支持 `image` 输入时，`VLM_*` 留空会自动复用同一个 base URL、key 和 model；主问答模型是纯文本时单独设置 `VLM_MODEL`。

CPU-only 且没有 VL sidecar 时，VLM 往往比 classic 更快，也不需要额外部署 OCR 模型；代价是按图片/输出 token 计费。有 GPU 或已部署 VL 时，VL 通常更便宜。

`OCR_ROUTE_COMPLEX_PAGES=true` 会让带文本层的表格页也进入 OCR 路由。OpenDataLoader 和 MuPDF 会从 JSON 里提供 `hasTable`/`hasFormula` 页级信号；`pdf-inspector` 路径使用 `pagesWithTables`/`isComplex`。

`OCR_ALL_PAGES=true` 时不使用 `pdf-inspector` 分类，直接用 `@hyzyla/pdfium` 的 WASM 页数把整本 PDF 送入 OCR。Node 需要 22+。

使用 `PDF_PARSER=liteparse|opendataloader|mupdf` 且未设置 `ON_SCANNED_PAGES` 时，默认 `skip`，避免空白封面或整页图表让整份文档被拒；需要识别无文本页时显式设置 `ocr`。

### VLM 整页 OCR

`OCR_PROVIDER=vlm` 用视觉模型直接读整页。更推荐把它接进 `auto`，让 VLM 只处理复杂页或失败回退：

```bash
OCR_PROVIDER=auto
OCR_AUTO_VLM=complex      # complex | fallback | off
OCR_ROUTE_COMPLEX_PAGES=true

VLM_BASE_URL=http://127.0.0.1:3425/v1
VLM_API_KEY=magpie
VLM_MODEL=qwen-token-plan/deepseek-v4.1-flash-1017
VLM_DPI=150
VLM_MAX_TOKENS=8192
VLM_REASONING_EFFORT=low

ON_SCANNED_PAGES=ocr
# 整本都走 VLM 时改用 OCR_PROVIDER=vlm + OCR_ALL_PAGES=true
```

复用主问答的多模态模型：

```bash
CHAT_PROVIDER=openai
OPENAI_BASE_URL=http://127.0.0.1:3425/v1
OPENAI_API_KEY=magpie
OPENAI_MODEL=your-multimodal-model   # 必须支持 image

OCR_PROVIDER=auto
OCR_AUTO_VLM=complex
ON_SCANNED_PAGES=ocr
# VLM_BASE_URL / VLM_API_KEY / VLM_MODEL 留空，自动复用上面的 OPENAI_*
```

行为：

- `auto` 路由：简单扫描页 classic，表格/公式/复杂页 VL；`OCR_AUTO_VLM=complex` 时复杂页优先 VLM，`fallback` 时 classic/VL 失败后再用 VLM。
- `OCR_PROVIDER=vlm` 时整页都走 VLM；只渲染 `pagesNeedingOcr`，或 `OCR_ALL_PAGES=true` 时渲染整本。
- `max_tokens` 低于 8192 时，密集表格页可能把预算花在 reasoning 上并返回空/截断。遇到 `finish_reason=length` 会自动翻倍到 16384 重试一次。
- 显式 `vlm` 模式配置了 `OCR_CLASSIC_URL` 或 `OCR_VL_URL` 时，失败页回退到 classic/VL；`auto` 模式由路由器统一编排回退链。
- `VLM_BASE_URL` 支持任意 OpenAI 兼容端点，包括本机 Ollama/LM Studio 和远程网关。
- 实测 DeepSeek V4.1 Flash 1017：简单页约 5 秒、表格页约 11 秒、双栏论文约 12 秒、图表页约 20 秒；24 页平均 13.3 秒/页，约 `$0.00175/页`。详见 [vlm-ocr-spike.md](vlm-ocr-spike.md)。
- 这是生成式转录，不是确定性 OCR。需要固定模型和 prompt，并对数字、表格关系做抽查。

### LiteParse / OCRia

`PDF_PARSER=liteparse` 会让整份 PDF 走外部 LiteParse CLI，跳过 pdf-inspector 和 OCR provider 路由。先安装 CLI 并拉取模型：

```bash
npm install -g @llamaindex/liteparse
lit models pull ocria-nano
PDF_PARSER=liteparse
```

- LiteParse 代码是 Apache-2.0；OCRia-nano 权重是修改版 OpenRAIL，年收入/融资超过 200 万美元或用于竞争的文档解析产品需要商业许可。
- 权重不随仓库分发；Intel macOS 当前没有 OCRia 的 ONNX Runtime 构建，Linux、Apple Silicon 和 Windows 可用。
- 高精度表格/公式仍建议保持 `PDF_PARSER=native` 并走 PaddleOCR-VL。

classic sidecar 在 `sidecars/classic-ocr/`，使用 PaddleOCR PP-StructureV3，默认单 worker 和 `MAX_CONCURRENCY=1`。Node 侧 `OCR_CLASSIC_CONCURRENCY` 控制出站队列，sidecar 内 `MAX_CONCURRENCY` 控制推理并发。

### OpenDataLoader

`PDF_PARSER=opendataloader` 使用 OpenDataLoader 做版面分析。它是可选外部依赖，不随仓库安装：

```bash
npm install @opendataloader/pdf
# 另需系统 Java 11+
PDF_PARSER=opendataloader
```

行为：

- 关闭图片输出，保留页码、阅读顺序和标题。
- 标题只保留 H1–H3，H4–H6 降级为正文，避免切片标题路径过碎。
- 中文硬换行会合并，表格和列表保持原样。
- `Producer: Skia/PDF` 的 Chrome 打印件走 PDFium 文本兜底，避免 CJK 兼容字符；需要表格结构时可改用 `PDF_PARSER=native`（anydoc，代价是没有页码）或 `PDF_PARSER=mupdf`（AGPL/商业依赖）。
- 小于 20 个可见字符的页会标记为需要 OCR，交给 `ON_SCANNED_PAGES` 和现有 OCR provider 处理；整份无文本时所有页都会标记，不静默返回空文档。
- `OPENDATALOADER_TABLE_METHOD=cluster` 可尝试无边框/复杂表格；默认 `default` 更快。
- tagged PDF 可设 `OPENDATALOADER_USE_STRUCT_TREE=true`，优先使用 PDF 自带结构树；结构树质量差时保持默认。
- 入库时按文件单独转换；批量离线转换可用 `npm run odl:batch -- <目录> <输出目录>`，共用一次 JVM。示例服务的上传仍按请求转换。
- 需要常驻 JVM 时使用 `sidecars/opendataloader/`，设置 `OPENDATALOADER_URL` 后 Node 走 HTTP，不再在每次转换时启动 JVM。
- sidecar 用 `ODL_SIDECAR_TOKEN` 鉴权；Node 侧设置相同的 `OPENDATALOADER_TOKEN`。
- sidecar 单 worker 串行处理，多个副本用于并发；OpenDataLoader Java API 不保证同一 JVM 内并发安全。

常驻 sidecar：

```bash
cd sidecars/opendataloader
docker compose up --build

PDF_PARSER=opendataloader
OPENDATALOADER_URL=http://127.0.0.1:8084
OPENDATALOADER_TOKEN=change-me
```

44 页白皮书首次请求约 1.8 秒，热请求约 0.9 秒；不设置 `OPENDATALOADER_URL` 时仍走 Node SDK，每次转换启动 JVM。

许可证：OpenDataLoader 代码 Apache-2.0；Java 运行时另装。

### MuPDF / PyMuPDF

`PDF_PARSER=mupdf` 通过 Python 调用 PyMuPDF，保留页码并可用 `find_tables()` 提取表格：

```bash
pip install pymupdf
PDF_PARSER=mupdf
MUPDF_PYTHON=python3
MUPDF_TABLES=true
```

行为：

- 每页提取文本和表格，表格会从正文块中移除后追加为 pipe table。
- 中文硬换行会合并；空文本页标记为需要 OCR。
- `MUPDF_TABLES=false` 可关闭表格检测，适合只需要快速文本的文档。
- 184 页年报开启表格检测约 60 秒；普通文本页会快很多。

许可证：PyMuPDF 是 **AGPL-3.0 或 Artifex 商业许可**，不属于本仓库的 MIT 许可，也不随仓库分发。用于网络服务前请确认 AGPL 义务，或购买商业许可。

### 向量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Ollama 地址 |
| `EMBED_MODEL` | `quentinz/bge-small-zh-v1.5` | 示例默认，CPU 友好 |
| `EMBED_DIM` | `512` | 向量维度，必须与模型一致；`bge-m3` 用 1024 |
| `EMBED_TIMEOUT_MS` | `60000` | 单条 query embedding 超时 |
| `EMBED_BATCH_TIMEOUT_MS` | `180000` | 入库批量 embedding 超时，覆盖 CPU 上的大文件 |
| `EMBED_RETRIES` | `1` | 网络错误或 5xx 时的重试次数 |

当前示例服务固定使用 `OllamaEmbedder`。需要其他 embedding 服务时，在模块调用层注入自定义 `Embedder`。

### CPU 部署建议

示例配置默认使用 512 维的 `quentinz/bge-small-zh-v1.5`。`bge-m3` 在 Intel CPU 上单条 500 字文本约 20 秒，39 KB、150 个切片的文档会进入十分钟级别的总耗时，并触发 embedding 超时。质量优先或有多余算力时再切换：

```bash
ollama pull bge-m3

EMBED_MODEL=bge-m3
EMBED_DIM=1024
DB_PATH=./data/knowledge-m3.db
```

同一台机器上，8 条 400 字文本约 3.3 秒，39 KB / 150 切片文件约 50 秒完成。向量维度变化后必须使用新的 `DB_PATH`，旧库不能直接读取。检索评估中 bge-small 的 recall 仍为 97.9%，NDCG 从 97.3% 降到 95.7%。

### 对话

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CHAT_PROVIDER` | `ollama` | `ollama` / `openai` / `magpie` |
| `CHAT_MODEL` | `qwen2.5:7b` | `CHAT_PROVIDER=ollama` 时使用 |
| `NUM_CTX` | `8192` | Ollama 上下文长度 |
| `TEMPERATURE` | `0.2` | 采样温度 |
| `MAX_OUTPUT_TOKENS` | `1024` | Ollama 输出上限 |
| `CHAT_TIMEOUT_MS` | `240000` | OpenAI 兼容流总超时 |
| `OPENAI_BASE_URL` | `http://127.0.0.1:3425` | OpenAI 兼容网关 |
| `OPENAI_API_KEY` | 空 | 网关密钥 |
| `OPENAI_MODEL` | `qwen-token-plan/glm-5.3` | 网关模型名 |

`CHAT_PROVIDER=openai` 或 `magpie` 时，`OPENAI_*` 生效。`OPENAI_API_KEY` 可以复用 `MAGPIE_API_KEY` 或 `ANTHROPIC_AUTH_TOKEN`。

### 记忆

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MEMORY_ENABLED` | `true` | 是否在对话中启用记忆 |
| `MEMORY_BACKEND` | `mem0` | `mem0` 或 `lightweight` |
| `MEM0_DB_PATH` | `${DB_PATH}.mem0.db` | mem0 独立 SQLite |
| `MEM0_EMBED_BASE_URL` | `OLLAMA_BASE_URL` | mem0 embedding 网关 |
| `MEM0_EMBED_API_KEY` | `ollama` | mem0 embedding 密钥 |
| `MEM0_LLM_BASE_URL` | 对话网关或 Ollama | mem0 LLM 网关 |
| `MEM0_LLM_API_KEY` | 对话网关密钥 | mem0 LLM 密钥 |
| `MEM0_INFER` | `true` | 让 mem0 用 LLM 抽取/合并记忆 |
| `MEM0_HISTORY` | `true` | 保存 mem0 历史 |
| `MEM0_THRESHOLD` | `0.1` | mem0 检索阈值 |
| `AUTO_REMEMBER` | `true` | 偏好句自动写入记忆 |

`MEM0_TELEMETRY` 由模块强制设为 `false`。

### 入库与切片

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MAX_UPLOAD_MB` | `50` | 单文件上限 |
| `MAX_PDF_PAGES` | `300` | PDF 页数上限 |
| `TOP_K` | `6` | 默认召回片段数 |
| `MAX_DISTANCE` | `0.8` | cosine 距离上限 |
| `HYBRID_SEARCH` | `true` | 向量 + FTS5 混合检索 |
| `HYBRID_CANDIDATES` | `4` | 每路候选数倍数 |
| `RRF_K` | `60` | RRF 融合常数 |
| `CHUNK_MAX_CHARS` | `500` | 普通切片长度 |
| `CHUNK_OVERLAP_CHARS` | `80` | 切片重叠 |
| `CHUNK_MAX_TABLE_CHARS` | `1200` | 表格保护上限 |

### 查询改写

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QUERY_REWRITE` | `auto` | `off`、`auto` 或 `always`；复用对话模型，无新增服务 |
| `QUERY_REWRITE_TIMEOUT_MS` | `3000` | 改写超时，超时后使用原问题 |
| `QUERY_REWRITE_HISTORY_TURNS` | `4` | 改写时参考的最近轮数 |

`auto` 只在有历史且问题像追问时触发，单轮问题和独立问题不增加模型调用。

## 配置示例

### 全部本地 Ollama

```bash
CHAT_PROVIDER=ollama
CHAT_MODEL=qwen2.5:7b
NUM_CTX=8192
OLLAMA_BASE_URL=http://127.0.0.1:11434
EMBED_MODEL=quentinz/bge-small-zh-v1.5
EMBED_DIM=512
MEMORY_BACKEND=mem0
MEM0_INFER=true
```

### OpenAI 兼容网关 + 本地嵌入

```bash
CHAT_PROVIDER=openai
OPENAI_BASE_URL=http://127.0.0.1:8000/v1
OPENAI_API_KEY=...
OPENAI_MODEL=your-chat-model

OLLAMA_BASE_URL=http://127.0.0.1:11434
EMBED_MODEL=quentinz/bge-small-zh-v1.5
EMBED_DIM=512

MEMORY_BACKEND=mem0
MEM0_EMBED_BASE_URL=http://127.0.0.1:11434
MEM0_EMBED_API_KEY=ollama
MEM0_LLM_BASE_URL=http://127.0.0.1:3425
MEM0_LLM_API_KEY=...
MEM0_INFER=true
```

### 完全离线测试

`npm test` 使用 `HashEmbedder` 和 `MockChatModel`，不会访问 Ollama 或 Magpie。

需要在运行时完全避开 mem0：

```ts
const rag = createRagModule({
  dbPath: ":memory:",
  embedder: new HashEmbedder(1024),
  chatModel: new MockChatModel(),
  memoryBackend: "lightweight",
  pdfInspector: null
});
```

## 模块参数

```ts
createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder,             // 必填
  chatModel,            // 必填
  pdfInspector: null,   // null 禁用；undefined 自动加载
  onScannedPages: "reject",
  ocrAllPages: false,   // true 时跳过 pdf-inspector，整本 PDF 走 OCR
  ocr: {
    provider: "auto",
    classicUrl: "http://127.0.0.1:8081/ocr",
    vlUrl: "http://127.0.0.1:8082/ocr",
    classicConcurrency: 1,
    vlConcurrency: 1,
    maxQueueSize: 64,
    fallbackToVl: true,
    routeComplexPages: false
  },
  memoryBackend: "mem0",
  mem0: { /* 见 src/core/types.ts */ },
  memoryStore,          // 注入自定义 MemoryBackend
  chunking: { maxChars: 500, overlapChars: 80, maxTableChars: 1200 },
  retrieval: { topK: 6, maxDistance: 0.8, hybrid: true, candidateMultiplier: 4, rrfK: 60 },
  queryRewrite: { mode: "auto", timeoutMs: 3000, maxHistoryTurns: 4 },
  chat: {
    maxHistoryMessages: 12,
    maxHistoryChars: 6000,
    maxContextChars: 12000,
    maxSources: 6,
    maxMemories: 5,
    temperature: 0.2,
    maxTokens: 1024,
    strictGrounding: true
  },
  maxUploadBytes: 50 * 1024 * 1024,
  maxPdfPages: 300
});
```

## 公开配置接口

`GET /api/config` 返回不含密钥的当前配置，供 Web 设置页展示：

```json
{
  "app": { "name": "open-mem-rag", "version": "0.10.0" },
  "chat": { "provider": "openai", "model": "qwen-token-plan/glm-5.3" },
  "embedding": { "provider": "ollama", "model": "quentinz/bge-small-zh-v1.5", "dimensions": 512 },
  "memory": { "backend": "mem0", "enabled": true, "infer": true },
  "pdf": {
    "inspector": false,
    "parser": "native",
    "onScannedPages": "reject",
    "ocr": "none",
    "ocrAllPages": false
  },
  "limits": { "maxUploadBytes": 52428800, "maxPdfPages": 300 },
  "retrieval": { "topK": 6, "maxDistance": 0.8, "hybrid": true },
  "queryRewrite": { "mode": "auto", "timeoutMs": 3000 },
  "chunking": { "maxChars": 500, "overlapChars": 80, "maxTableChars": 1200 }
}
```

修改环境变量后需要重启服务。
