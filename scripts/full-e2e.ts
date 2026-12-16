import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OllamaEmbedder,
  OpenAIChatModel,
  createRagModule
} from "../src/index.js";
import { silentLogger } from "../src/core/logger.js";
import type { MemoryItem } from "../src/core/types.js";

const ollamaBase = (process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
const gatewayBase = (
  process.env.OPENAI_BASE_URL ??
  process.env.MAGPIE_BASE_URL ??
  process.env.ANTHROPIC_BASE_URL ??
  "https://api.openai.com/v1"
).replace(/\/+$/, "");
const gatewayKey =
  process.env.OPENAI_API_KEY ??
  process.env.MAGPIE_API_KEY ??
  process.env.ANTHROPIC_AUTH_TOKEN ??
  "";
const modelName = process.env.OPENAI_MODEL ?? process.env.MAGPIE_MODEL;

if (!gatewayKey) {
  throw new Error(
    "Set OPENAI_API_KEY (or MAGPIE_API_KEY) to run the full E2E test"
  );
}
if (!modelName) {
  throw new Error("Set OPENAI_MODEL (or MAGPIE_MODEL) to run the full E2E test");
}

const directory = mkdtempSync(join(tmpdir(), "open-mem-rag-full-"));
const embedder = new OllamaEmbedder({
  baseUrl: ollamaBase,
  model: process.env.EMBED_MODEL ?? "bge-m3",
  dimensions: 1024
});
const chatModel = new OpenAIChatModel({
  baseUrl: gatewayBase,
  apiKey: gatewayKey,
  model: modelName,
  temperature: 0.1,
  maxTokens: 2048,
  timeoutMs: 240_000
});

const rag = createRagModule({
  dbPath: join(directory, "knowledge.db"),
  embedder,
  chatModel,
  pdfInspector: null,
  logger: silentLogger,
  memory: true,
  memoryBackend: "mem0",
  mem0: {
    dbPath: join(directory, "mem0.db"),
    dimensions: 1024,
    embedBaseUrl: ollamaBase,
    embedApiKey: "ollama",
    llmBaseUrl: gatewayBase,
    llmApiKey: gatewayKey,
    embedModel: process.env.EMBED_MODEL ?? "bge-m3",
    chatModel: modelName,
    infer: process.env.MEM0_INFER !== "false",
    history: false,
    threshold: 0.1
  }
});

interface TurnResult {
  answer: string;
  sourceCount: number;
  memoryCount: number;
}

async function turn(query: string, sessionId: string): Promise<TurnResult> {
  let answer = "";
  let sourceCount = 0;
  let memoryCount = 0;

  for await (const event of rag.chat({ query, sessionId, userId: "e2e-user" })) {
    if (event.type === "sources") {
      sourceCount = event.sources.length;
      memoryCount = event.memories.length;
    } else if (event.type === "token") {
      answer += event.token;
    } else if (event.type === "error") {
      throw new Error(`${event.code}: ${event.message}`);
    }
  }

  return { answer, sourceCount, memoryCount };
}

async function recallPreference(): Promise<MemoryItem[]> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const memories = await rag.recall({
      userId: "e2e-user",
      query: "用户喜欢什么回答风格",
      topK: 5
    });
    if (memories.length > 0) return memories;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return [];
}

try {
  const pdf = readFileSync(new URL("../test/fixtures/text-zh.pdf", import.meta.url));
  const ingested = await rag.ingest({ filename: "text-zh.pdf", data: pdf });
  console.log("ingested", { chunks: ingested.chunks, warnings: ingested.warnings });

  const first = await turn(
    "我喜欢简洁回答。退款政策是什么？只根据资料回答，并标注引用编号。",
    "e2e-session-1"
  );
  console.log("first", {
    sources: first.sourceCount,
    answer: first.answer
  });

  if (first.sourceCount === 0) throw new Error("no document sources on first turn");
  if (!first.answer.includes("退款")) throw new Error("first answer is not grounded");

  const memories = await recallPreference();
  console.log("mem0", memories.map((memory) => memory.text));
  if (memories.length === 0) throw new Error("mem0 recall returned no memory");
  if (!memories.some((memory) => /简洁|concise|brief/i.test(memory.text))) {
    throw new Error("mem0 did not store the preference");
  }

  // A new session has no chat history, so the answer can only come from mem0.
  const second = await turn(
    "用户喜欢什么回答风格？请结合长期记忆回答。",
    "e2e-session-2"
  );
  console.log("second", {
    memories: second.memoryCount,
    answer: second.answer
  });

  if (second.memoryCount === 0) throw new Error("second turn did not recall mem0 memory");
  if (!/简洁|concise|brief|简短/i.test(second.answer)) {
    throw new Error("second answer did not use the remembered preference");
  }

  console.log("FULL E2E OK");
} finally {
  await rag.close();
}