import { serve } from "@hono/node-server";
import { createHonoApp } from "./adapters/hono.js";
import { OllamaChatModel, OllamaEmbedder } from "./adapters/ollama.js";
import { createRagModule } from "./core/rag.js";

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
const dimensions = Number(process.env.EMBED_DIM ?? 1024);

const embedder = new OllamaEmbedder({
  baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  model: process.env.EMBED_MODEL ?? "bge-m3",
  dimensions
});

const chatModel = new OllamaChatModel({
  baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  model: process.env.CHAT_MODEL ?? "qwen2.5:7b",
  numCtx: Number(process.env.NUM_CTX ?? 8192),
  temperature: Number(process.env.TEMPERATURE ?? 0.2),
  maxTokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 1024)
});

const rag = createRagModule({
  dbPath: process.env.DB_PATH ?? "./data/knowledge.db",
  embedder,
  chatModel,
  memory: process.env.MEMORY_ENABLED !== "false",
  memoryBackend:
    process.env.MEMORY_BACKEND === "lightweight" ? "lightweight" : "mem0",
  mem0: {
    dbPath: process.env.MEM0_DB_PATH || undefined,
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    embedBaseUrl: process.env.MEM0_EMBED_BASE_URL || undefined,
    embedApiKey: process.env.MEM0_EMBED_API_KEY || undefined,
    llmBaseUrl: process.env.MEM0_LLM_BASE_URL || undefined,
    llmApiKey: process.env.MEM0_LLM_API_KEY || undefined,
    embedModel: process.env.EMBED_MODEL ?? "bge-m3",
    chatModel: process.env.CHAT_MODEL ?? "qwen2.5:7b",
    infer: process.env.MEM0_INFER !== "false",
    history: process.env.MEM0_HISTORY !== "false",
    threshold: Number(process.env.MEM0_THRESHOLD ?? 0.1)
  },
  autoRemember: process.env.AUTO_REMEMBER !== "false",
  maxUploadBytes,
  maxPdfPages,
  chunking: {
    maxChars: Number(process.env.CHUNK_MAX_CHARS ?? 500),
    overlapChars: Number(process.env.CHUNK_OVERLAP_CHARS ?? 80),
    maxTableChars: Number(process.env.CHUNK_MAX_TABLE_CHARS ?? 1200)
  },
  retrieval: {
    topK: Number(process.env.TOP_K ?? 6),
    maxDistance: Number(process.env.MAX_DISTANCE ?? 0.8)
  }
});

const app = createHonoApp(rag, { maxUploadBytes });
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