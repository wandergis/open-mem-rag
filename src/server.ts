import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createHonoApp } from "./adapters/hono.js";
import { LiteParseParser } from "./adapters/liteparse.js";
import { MuPdfParser } from "./adapters/mupdf.js";
import { OllamaChatModel, OllamaEmbedder } from "./adapters/ollama.js";
import { OpenAIChatModel } from "./adapters/openai.js";
import { OpenDataLoaderParser } from "./adapters/opendataloader.js";
import { createOpenDataLoaderSidecarParser } from "./adapters/opendataloader-sidecar.js";
import { createPdfInspector } from "./core/pdf.js";
import { createRagModule } from "./core/rag.js";
import type { PdfParser, PublicConfig, QueryRewriteMode } from "./core/types.js";

try {
  // Node 22 can load .env directly; ignore when the file is absent.
  (process as NodeJS.Process & { loadEnvFile?: (path?: string) => void }).loadEnvFile?.();
} catch {
  // Environment variables can also be supplied by the process manager.
}

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const maxUploadBytes = Number(process.env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024;
const maxPdfPages = Number(process.env.MAX_PDF_PAGES ?? 300);
const dimensions = Number(process.env.EMBED_DIM ?? 512);

const embedder = new OllamaEmbedder({
  baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  model: process.env.EMBED_MODEL ?? "quentinz/bge-small-zh-v1.5",
  dimensions,
  timeoutMs: Number(process.env.EMBED_TIMEOUT_MS ?? 60_000),
  batchTimeoutMs: Number(process.env.EMBED_BATCH_TIMEOUT_MS ?? 180_000),
  maxRetries: Number(process.env.EMBED_RETRIES ?? 1)
});

const chatProvider = (process.env.CHAT_PROVIDER ?? "ollama").toLowerCase();
const openAiBaseUrl = (
  process.env.OPENAI_BASE_URL ??
  process.env.MAGPIE_BASE_URL ??
  process.env.ANTHROPIC_BASE_URL ??
  "http://127.0.0.1:3425"
).replace(/\/+$/, "");
const openAiApiKey =
  process.env.OPENAI_API_KEY ??
  process.env.MAGPIE_API_KEY ??
  process.env.ANTHROPIC_AUTH_TOKEN ??
  "";
const openAiModel =
  process.env.OPENAI_MODEL ??
  process.env.MAGPIE_MODEL ??
  "qwen-token-plan/glm-5.3";

const chatModel =
  chatProvider === "openai" || chatProvider === "magpie"
    ? new OpenAIChatModel({
        baseUrl: openAiBaseUrl,
        apiKey: openAiApiKey,
        model: openAiModel,
        temperature: Number(process.env.TEMPERATURE ?? 0.2),
        maxTokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 2048),
        timeoutMs: Number(process.env.CHAT_TIMEOUT_MS ?? 240_000)
      })
    : new OllamaChatModel({
        baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
        model: process.env.CHAT_MODEL ?? "qwen2.5:7b",
        numCtx: Number(process.env.NUM_CTX ?? 8192),
        temperature: Number(process.env.TEMPERATURE ?? 0.2),
        maxTokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 1024)
      });

const memoryBackend =
  process.env.MEMORY_BACKEND === "lightweight" ? "lightweight" : "mem0";
const memoryEnabled = process.env.MEMORY_ENABLED !== "false";
const ocrAllPages = process.env.OCR_ALL_PAGES === "true";
const pdfInspector = createPdfInspector();
const requestedPdfParser = process.env.PDF_PARSER ?? "native";
const pdfParserMode = (["native", "liteparse", "opendataloader", "mupdf"] as const).includes(
  requestedPdfParser as "native" | "liteparse" | "opendataloader" | "mupdf"
)
  ? (requestedPdfParser as "native" | "liteparse" | "opendataloader" | "mupdf")
  : "native";
if (requestedPdfParser !== pdfParserMode) {
  console.warn(
    `[warn] Unknown PDF_PARSER="${requestedPdfParser}"; using native. Expected native, liteparse, opendataloader, or mupdf.`
  );
}
const configuredOnScannedPages = process.env.ON_SCANNED_PAGES;
const onScannedPages =
  configuredOnScannedPages === "skip"
    ? "skip"
    : configuredOnScannedPages === "ocr"
      ? "ocr"
      : configuredOnScannedPages === "reject"
        ? "reject"
        : pdfParserMode === "native"
          ? "reject"
          : "skip";
if (!configuredOnScannedPages && pdfParserMode !== "native") {
  console.warn(
    "[warn] PDF_PARSER is set; defaulting ON_SCANNED_PAGES to skip. Set ON_SCANNED_PAGES=ocr to OCR pages without text."
  );
}
const liteparseBackend =
  process.env.LITEPARSE_OCR_BACKEND === "tesseract" ? "tesseract" : "ocria-nano";
let pdfParserLabel: string = pdfParserMode;
let pdfParser: PdfParser | null = null;
if (pdfParserMode === "liteparse") {
  pdfParser = new LiteParseParser({
    bin: process.env.LITEPARSE_BIN || "lit",
    ocrBackend: liteparseBackend,
    timeoutMs: Number(process.env.LITEPARSE_TIMEOUT_MS ?? 300_000)
  });
} else if (pdfParserMode === "opendataloader") {
  const tableMethod =
    process.env.OPENDATALOADER_TABLE_METHOD === "cluster" ? "cluster" : undefined;
  const useStructTree = process.env.OPENDATALOADER_USE_STRUCT_TREE === "true";
  const sidecarUrl = process.env.OPENDATALOADER_URL?.trim();
  if (sidecarUrl) {
    pdfParser = createOpenDataLoaderSidecarParser({
      url: sidecarUrl,
      token: process.env.OPENDATALOADER_TOKEN || undefined,
      timeoutMs: Number(process.env.OPENDATALOADER_TIMEOUT_MS ?? 300_000),
      tableMethod,
      useStructTree
    });
    pdfParserLabel = "opendataloader-sidecar";
    console.warn(`[info] OpenDataLoader sidecar: ${sidecarUrl}`);
  } else {
    pdfParser = new OpenDataLoaderParser({
      tableMethod,
      useStructTree
    });
    console.warn(
      "[warn] PDF_PARSER=opendataloader requires Java 11+ and @opendataloader/pdf; install both separately."
    );
  }
} else if (pdfParserMode === "mupdf") {
  pdfParser = new MuPdfParser({
    pythonBin: process.env.MUPDF_PYTHON || "python3",
    tables: process.env.MUPDF_TABLES !== "false",
    timeoutMs: Number(process.env.MUPDF_TIMEOUT_MS ?? 300_000)
  });
  console.warn(
    "[warn] PDF_PARSER=mupdf uses PyMuPDF (AGPL-3.0 or commercial). It is an optional external dependency and is not bundled."
  );
}
if (
  process.env.OPENDATALOADER_URL &&
  pdfParserMode !== "opendataloader"
) {
  console.warn(
    "[warn] OPENDATALOADER_URL is set but PDF_PARSER is not opendataloader; ignoring it."
  );
}
if (pdfParser && liteparseBackend === "tesseract") {
  console.warn(
    "[warn] LiteParse is using Tesseract; for Chinese scans and tables prefer OCR_PROVIDER=classic (PaddleOCR PP-StructureV3) or OCRia-nano on a supported platform."
  );
}
if (pdfParser && ocrAllPages) {
  console.warn(
    "[warn] OCR_ALL_PAGES is ignored when PDF_PARSER is set; the PDF parser handles the whole document and reports pages that need OCR."
  );
}
const ocrProviderMode = ["auto", "classic", "vl", "vlm", "none"].includes(
  String(process.env.OCR_PROVIDER ?? "none")
)
  ? String(process.env.OCR_PROVIDER ?? "none")
  : "none";
const autoVlmRaw = String(process.env.OCR_AUTO_VLM ?? "complex");
const autoVlm = (["off", "fallback", "complex"].includes(autoVlmRaw)
  ? autoVlmRaw
  : "complex") as "off" | "fallback" | "complex";
if (!process.env.ON_SCANNED_PAGES && ocrProviderMode !== "none") {
  console.warn(
    "[warn] OCR_PROVIDER is set; set ON_SCANNED_PAGES=ocr to route scanned pages to OCR."
  );
}
const vlmReasoning = String(process.env.VLM_REASONING_EFFORT ?? "low");
const chatUsesOpenAi = chatProvider === "openai" || chatProvider === "magpie";
const reusedVlmModel = process.env.OPENAI_MODEL || process.env.MAGPIE_MODEL;
const vlmBaseUrl =
  process.env.VLM_BASE_URL || (chatUsesOpenAi ? openAiBaseUrl : undefined);
const vlmModel =
  process.env.VLM_MODEL || (chatUsesOpenAi ? reusedVlmModel : undefined);
const vlmApiKey =
  process.env.VLM_API_KEY || (chatUsesOpenAi ? openAiApiKey : undefined);
const vlmEnabled =
  ocrProviderMode === "vlm" ||
  (ocrProviderMode === "auto" && autoVlm !== "off");
const vlmConfig =
  vlmEnabled && vlmBaseUrl && vlmModel
    ? {
        baseUrl: vlmBaseUrl,
        apiKey: vlmApiKey || undefined,
        model: vlmModel,
        dpi: Number(process.env.VLM_DPI ?? 150),
        maxDimension: Number(process.env.VLM_MAX_DIMENSION ?? 1800),
        maxTokens: Number(process.env.VLM_MAX_TOKENS ?? 8192),
        reasoningEffort: (["none", "low", "medium", "high", "max"].includes(
          vlmReasoning
        )
          ? vlmReasoning
          : "low") as "none" | "low" | "medium" | "high" | "max",
        temperature: 0,
        concurrency: Number(process.env.VLM_CONCURRENCY ?? 2),
        timeoutMs: Number(process.env.VLM_TIMEOUT_MS ?? 120_000),
        maxRetries: Number(process.env.VLM_MAX_RETRIES ?? 1)
      }
    : undefined;
if (ocrProviderMode === "vlm" && !vlmConfig) {
  console.warn(
    "[warn] OCR_PROVIDER=vlm requires VLM_BASE_URL/VLM_MODEL, or a multimodal OPENAI_MODEL/MAGPIE_MODEL; OCR will be disabled."
  );
}
if (vlmConfig) {
  console.warn(`[info] VLM OCR: ${vlmConfig.model} at ${vlmConfig.baseUrl}`);
}
const ocr = {
  provider: ocrProviderMode as "auto" | "classic" | "vl" | "vlm" | "none",
  classicUrl: process.env.OCR_CLASSIC_URL || undefined,
  vlUrl: process.env.OCR_VL_URL || undefined,
  timeoutMs: Number(process.env.OCR_TIMEOUT_MS ?? 120_000),
  maxPagesPerRequest: Number(process.env.OCR_MAX_PAGES_PER_REQUEST ?? 4),
  classicConcurrency: Number(process.env.OCR_CLASSIC_CONCURRENCY ?? 1),
  vlConcurrency: Number(process.env.OCR_VL_CONCURRENCY ?? 1),
  maxQueueSize: Number(process.env.OCR_MAX_QUEUE ?? 64),
  fallbackToVl: process.env.OCR_FALLBACK_TO_VL !== "false",
  routeComplexPages: process.env.OCR_ROUTE_COMPLEX_PAGES === "true",
  autoVlm,
  vlm: vlmConfig
};

const queryRewriteMode = (
  process.env.QUERY_REWRITE ?? "auto"
).toLowerCase() as QueryRewriteMode;
const queryRewrite = {
  mode: queryRewriteMode,
  timeoutMs: Number(process.env.QUERY_REWRITE_TIMEOUT_MS ?? 3000),
  maxHistoryTurns: Number(process.env.QUERY_REWRITE_HISTORY_TURNS ?? 4)
};

const retrieval = {
  topK: Number(process.env.TOP_K ?? 6),
  maxDistance: Number(process.env.MAX_DISTANCE ?? 0.8),
  hybrid: process.env.HYBRID_SEARCH !== "false",
  candidateMultiplier: Number(process.env.HYBRID_CANDIDATES ?? 4),
  rrfK: Number(process.env.RRF_K ?? 60)
};
const chunking = {
  maxChars: Number(process.env.CHUNK_MAX_CHARS ?? 500),
  overlapChars: Number(process.env.CHUNK_OVERLAP_CHARS ?? 80),
  maxTableChars: Number(process.env.CHUNK_MAX_TABLE_CHARS ?? 1200)
};

const rag = createRagModule({
  dbPath: process.env.DB_PATH ?? "./data/knowledge.db",
  embedder,
  chatModel,
  pdfInspector,
  pdfParser,
  onScannedPages,
  ocrAllPages,
  ocr,
  memory: memoryEnabled,
  memoryBackend,
  mem0: {
    dbPath: process.env.MEM0_DB_PATH || undefined,
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    embedBaseUrl: process.env.MEM0_EMBED_BASE_URL || undefined,
    embedApiKey: process.env.MEM0_EMBED_API_KEY || undefined,
    llmBaseUrl:
      process.env.MEM0_LLM_BASE_URL ||
      (chatProvider === "openai" || chatProvider === "magpie" ? openAiBaseUrl : undefined),
    llmApiKey:
      process.env.MEM0_LLM_API_KEY ||
      (chatProvider === "openai" || chatProvider === "magpie" ? openAiApiKey : undefined),
    embedModel: process.env.EMBED_MODEL ?? "bge-m3",
    chatModel:
      process.env.MEM0_CHAT_MODEL ??
      (chatProvider === "openai" || chatProvider === "magpie"
        ? openAiModel
        : process.env.CHAT_MODEL),
    infer: process.env.MEM0_INFER !== "false",
    history: process.env.MEM0_HISTORY !== "false",
    threshold: Number(process.env.MEM0_THRESHOLD ?? 0.1)
  },
  autoRemember: process.env.AUTO_REMEMBER !== "false",
  maxUploadBytes,
  maxPdfPages,
  chunking,
  retrieval,
  queryRewrite
});

const publicConfig: PublicConfig = {
  app: { name: "open-mem-rag", version: process.env.APP_VERSION ?? "0.11.0" },
  chat: {
    provider: chatProvider,
    model:
      chatProvider === "openai" || chatProvider === "magpie"
        ? openAiModel
        : process.env.CHAT_MODEL ?? "qwen2.5:7b"
  },
  embedding: {
    provider: "ollama",
    model: process.env.EMBED_MODEL ?? "bge-m3",
    dimensions
  },
  memory: {
    backend: memoryBackend,
    enabled: memoryEnabled,
    infer: process.env.MEM0_INFER !== "false"
  },
  pdf: {
    inspector: Boolean(pdfInspector),
    parser: pdfParserLabel,
    onScannedPages,
    ocr: ocrProviderMode,
    ocrAllPages
  },
  limits: { maxUploadBytes, maxPdfPages },
  retrieval: {
    topK: retrieval.topK,
    maxDistance: retrieval.maxDistance,
    hybrid: retrieval.hybrid
  },
  queryRewrite: {
    mode: queryRewriteMode,
    timeoutMs: queryRewrite.timeoutMs
  },
  chunking
};

const filesDir = process.env.FILES_DIR ?? "./data/files";
const app = createHonoApp(rag, { maxUploadBytes, config: publicConfig, filesDir });
app.all("/api/*", (c) => c.json({ error: "not found" }, 404));
app.use("/assets/*", serveStatic({ root: "./web/dist" }));
app.get("*", serveStatic({ path: "./web/dist/index.html" }));
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`open-mem-rag listening on http://localhost:${info.port}`);
});

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}; shutting down`);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  await rag.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
