import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HashEmbedder,
  OpenAIChatModel,
  createRagModule
} from "../src/index.js";

const baseUrl =
  process.env.MAGPIE_BASE_URL ??
  process.env.ANTHROPIC_BASE_URL ??
  "http://127.0.0.1:3425";
const apiKey = process.env.MAGPIE_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN ?? "";
const modelName = process.env.MAGPIE_MODEL ?? "qwen-token-plan/glm-5.3";

if (!apiKey) {
  throw new Error(
    "Set MAGPIE_API_KEY (or ANTHROPIC_AUTH_TOKEN) to run the Magpie smoke test"
  );
}

const directory = mkdtempSync(join(tmpdir(), "open-mem-rag-magpie-"));
const chatModel = new OpenAIChatModel({
  baseUrl,
  apiKey,
  model: modelName,
  temperature: 0.1,
  maxTokens: 1024,
  timeoutMs: 180_000
});

const rag = createRagModule({
  dbPath: join(directory, "knowledge.db"),
  embedder: new HashEmbedder(1024),
  chatModel,
  pdfInspector: null,
  memoryBackend: "lightweight"
});

try {
  const pdf = readFileSync(new URL("../test/fixtures/text-zh.pdf", import.meta.url));
  await rag.ingest({ filename: "text-zh.pdf", data: pdf });

  let answer = "";
  let sources = 0;
  for await (const event of rag.chat({
    query: "退款政策是什么？只根据资料回答，并标注引用编号。",
    sessionId: "magpie-smoke",
    userId: "magpie-smoke"
  })) {
    if (event.type === "sources") sources = event.sources.length;
    if (event.type === "token") answer += event.token;
    if (event.type === "error") throw new Error(`${event.code}: ${event.message}`);
  }

  if (sources === 0) throw new Error("no sources were retrieved");
  if (!answer.trim()) throw new Error("the model returned an empty answer");
  if (!answer.includes("退款") && !answer.includes("7")) {
    throw new Error(`answer does not look grounded: ${answer.slice(0, 200)}`);
  }

  console.log(`OK: ${modelName}, sources=${sources}`);
  console.log(answer);
} finally {
  await rag.close();
}