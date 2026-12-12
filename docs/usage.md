# 模块用法

Open Mem RAG 的核心是一个 npm 包入口导出的 `createRagModule()`。示例 HTTP 服务和工作台都建立在它之上；你可以只引入核心模块，把 HTTP、认证和租户路由留在自己的应用里。

## 安装

仓库当前以源码方式使用，尚未发布到 npm：

```bash
npm install
npm run build
```

构建后从 `dist/` 引入，或在另一个项目中用 `npm link` 指向本仓库。包入口导出 `createRagModule`、Ollama/OpenAI 适配器、`HashEmbedder`、`MockChatModel` 以及相关类型。

## 最小实例

用本地 Ollama 做嵌入和对话：

```ts
import {
  createRagModule,
  OllamaEmbedder,
  OllamaChatModel
} from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/knowledge.db",
  embedder: new OllamaEmbedder({
    baseUrl: "http://localhost:11434",
    model: "quentinz/bge-small-zh-v1.5",
    dimensions: 512
  }),
  chatModel: new OllamaChatModel({
    baseUrl: "http://localhost:11434",
    model: "qwen2.5:7b"
  }),
  queryRewrite: { mode: "auto", timeoutMs: 3000 }
});
```

`dbPath` 必须由调用方传入。一个实例对应一个逻辑租户或知识库；模块不读取租户请求头，也不创建全局单例。

## 入库与检索

```ts
import { readFile } from "node:fs/promises";

const data = await readFile("manual.pdf");
const result = await rag.ingest({ filename: "manual.pdf", data });
console.log(result.docId, result.chunks, result.warnings);

const sources = await rag.search("退款政策是什么？", { topK: 6 });
```

`ingest` 接收 `Buffer` 或 `Uint8Array`，根据扩展名和内容路由解析器。重复文件会返回 `deduped: true`。扫描页在未配置 OCR 时按 `onScannedPages` 处理，默认返回带页码的 `OCR_REQUIRED` 错误。

## 对话

```ts
for await (const event of rag.chat({
  query: "那物流呢？",
  sessionId: "session-1",
  userId: "user-1",
  topK: 6,
  useMemory: true
})) {
  switch (event.type) {
    case "sources":
      console.log(event.sources, event.memories, event.rewrite);
      break;
    case "token":
      process.stdout.write(event.token);
      break;
    case "done":
      console.log(event.citations);
      break;
    case "error":
      console.error(event.code, event.message);
      break;
  }
}
```

事件顺序固定为 `sources` → 多个 `token` → `done`，出错时以 `error` 结束。`sources` 里的 `rewrite` 只在追问被改写时出现。

## 记忆

默认使用 mem0 OSS，也可以切换到内置轻量后端：

```ts
const rag = createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder,
  chatModel,
  memoryBackend: "mem0",
  mem0: {
    embedBaseUrl: "http://localhost:11434",
    embedModel: "quentinz/bge-small-zh-v1.5",
    dimensions: 512,
    llmBaseUrl: "http://127.0.0.1:8000/v1",
    llmApiKey: process.env.LLM_API_KEY,
    chatModel: "your-chat-model",
    infer: true
  }
});

await rag.remember({ userId: "user-1", text: "偏好顺丰发货" });
const memories = await rag.recall({ userId: "user-1", query: "物流", topK: 5 });
await rag.forget({ userId: "user-1", memoryId: memories[0]?.id });
```

完全离线或测试时用 `memoryBackend: "lightweight"`，配合 `HashEmbedder` 和 `MockChatModel` 不需要任何模型服务。

## 可选 PDF 解析器

默认 PDF 链路是 `pdf-inspector + anydoc`。需要更强的版面分析时，可以注入整份 PDF 解析器：

```ts
import {
  createRagModule,
  OpenDataLoaderParser,
  MuPdfParser
} from "open-mem-rag";

const opendataloader = new OpenDataLoaderParser();
const mupdf = new MuPdfParser({ tables: true });
```

- `OpenDataLoaderParser`：需要 `npm install @opendataloader/pdf` 和 Java 11+。保留页码、标题和阅读顺序；图片输出关闭；Chrome/Skia PDF 自动走 PDFium 文本兜底；空文本页会标记为需要 OCR。
- `MuPdfParser`：需要 Python 3 和 `pip install pymupdf`。保留页码，可用 `find_tables()` 提取表格；PyMuPDF 是 AGPL-3.0 或 Artifex 商业许可，属于外部依赖，不随仓库分发。
- 两者都会把少于 20 个可见字符的页放进 `pagesNeedingOcr`；配合 `onScannedPages: "ocr"` 和 `OcrProvider`，会按页 OCR 后合并。`reject` 抛 `OCR_REQUIRED`，`skip` 丢掉空页。

`PDF_PARSER=opendataloader|mupdf` 是示例服务的环境变量入口；作为模块使用时直接注入 `pdfParser`。完整配置见 [配置](configuration.md)。

需要常驻 JVM 时用 sidecar 工厂：

```ts
import { createOpenDataLoaderSidecarParser } from "open-mem-rag";

const parser = createOpenDataLoaderSidecarParser({
  url: "http://127.0.0.1:8084",
  token: process.env.OPENDATALOADER_TOKEN,
  tableMethod: "cluster"
});
```

sidecar 的构建和 HTTPS 契约见 `sidecars/opendataloader/README.md`。它只返回原始 Markdown 和页数，后续页面拆分、标题降级、CJK 合并和 OCR 检测与本地解析器共用。

## VLM 整页 OCR

`VlmOcrProvider` 实现 `OcrProvider`，把指定页面渲染成 JPEG 交给 OpenAI 兼容视觉模型：

```ts
import { VlmOcrProvider } from "open-mem-rag";

const ocrProvider = new VlmOcrProvider({
  baseUrl: "http://127.0.0.1:3425/v1",
  apiKey: process.env.VLM_API_KEY,
  model: "qwen-token-plan/deepseek-v4.1-flash-1017",
  dpi: 150,
  maxTokens: 8192,
  reasoningEffort: "low",
  concurrency: 2
});

const rag = createRagModule({
  dbPath: "./data/knowledge.db",
  embedder,
  chatModel,
  ocrProvider,
  onScannedPages: "ocr"
});
```

- 只处理 `pagesNeedingOcr`；整本走 VLM 时设 `ocrAllPages: true`。
- `maxTokens` 至少 8192；密集表格页 4096 容易被 reasoning 截断。
- 配置 `classic`/`vl` provider 时，VLM 失败页会回退；没有回退才抛 `OCR_FAILED`。
- 单页 5–20 秒，按页并发受模型端限制；测试数据见 [vlm-ocr-spike.md](vlm-ocr-spike.md)。

需要按需求路由时，把 VLM 接进 `auto`：

```ts
const rag = createRagModule({
  dbPath: "./data/knowledge.db",
  embedder,
  chatModel,
  onScannedPages: "ocr",
  ocr: {
    provider: "auto",
    autoVlm: "complex",        // complex | fallback | off
    routeComplexPages: true,
    classicUrl: process.env.OCR_CLASSIC_URL,
    vlUrl: process.env.OCR_VL_URL,
    vlm: {
      baseUrl: process.env.VLM_BASE_URL!,
      apiKey: process.env.VLM_API_KEY,
      model: process.env.VLM_MODEL!,
      reasoningEffort: "low"
    }
  }
});
```

`complex`（默认）让表格/公式/复杂页优先走 VLM；`fallback` 让 VLM 只做失败回退；`off` 保持 classic/VL。

没有单独的 VLM 配置时，`CHAT_PROVIDER=openai|magpie` 会复用主问答的 base URL、key 和 model。主模型必须支持 image 输入；纯文本模型仍然需要单独设置 `VLM_MODEL`。

## OpenAI 兼容网关

任何实现 `/v1/chat/completions` 流式响应的服务都可以替换对话模型，例如 vLLM、LM Studio 或自建网关：

```ts
import { OpenAIChatModel } from "open-mem-rag";

const chatModel = new OpenAIChatModel({
  baseUrl: "http://127.0.0.1:8000/v1",
  apiKey: process.env.LLM_API_KEY,
  model: "your-chat-model",
  maxTokens: 1024
});
```

嵌入仍走 Ollama，或注入自定义 `Embedder`。嵌入维度和数据库绑定，切换模型后需要使用新的 `dbPath`。

## Wiki

```ts
const notes = await rag.listWikiNotes();
const detail = await rag.getWikiNote(notes[0].docId);
const graph = await rag.wikiGraph();

const created = await rag.createWikiNote("部署说明");
await rag.updateWikiNote(created.docId, "# 部署说明\n\n参考 [[回滚流程]]。");
await rag.listWikiRevisions(created.docId);

const draft = await rag.previewWiki("部署流程");
await rag.compileWiki({ title: draft.title, markdown: draft.markdown, sources: draft.sources });
```

Wiki 笔记会像普通文档一样切片、嵌入并进入问答检索。`updateWikiNote` 会在同一个事务里重建索引并保存历史版本（每篇保留最近 50 版）。原稿列表通过 `listSourceNotes()` 和 `getSourceNote(docId)` 读取。

## 自定义适配器

实现两个小接口即可接入其他模型服务：

```ts
import type { ChatModel, Embedder } from "open-mem-rag";

class MyEmbedder implements Embedder {
  readonly dimensions = 1024;
  async embed(text: string) { /* return Float32Array */ }
  async embedBatch(texts: string[]) { /* return Float32Array[] */ }
}

class MyChatModel implements ChatModel {
  async *stream(messages) { /* yield text deltas */ }
}
```

`Embedder.embed` 返回值长度必须等于 `dimensions`。`ChatModel.stream` 只需要逐个产出文本增量，不要在核心模块外处理引用和提示词。

## 生命周期

```ts
await rag.close();
```

`close()` 会关闭 SQLite 连接和可关闭的记忆后端。进程退出前调用它。mem0 没有公开的 `close()`，一个进程内的模块实例数量需要有界。

完整的构造参数、检索参数和错误码见 [配置](configuration.md) 与 [API](api.md)。
