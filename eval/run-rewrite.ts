import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OllamaChatModel, OllamaEmbedder } from "../src/adapters/ollama.js";
import { OpenAIChatModel } from "../src/adapters/openai.js";
import { BrainDatabase } from "../src/core/db.js";
import { HashEmbedder } from "../src/core/embedder.js";
import { LlmQueryRewriter, resolveQueryRewrite } from "../src/core/rewrite.js";
import { Retriever } from "../src/core/retriever.js";
import { JiebaTokenizer } from "../src/core/tokenizer.js";
import type {
  ChatMessage,
  ChatModel,
  Embedder,
  QueryRewriteMode,
  QueryRewriteResult,
  RetrievalOptions
} from "../src/core/types.js";
import {
  average,
  evaluateCase,
  indexCorpus,
  parseArgs,
  percent,
  printMetrics,
  type CaseResult,
  type Metrics
} from "./lib.js";

const EVAL_DIR = fileURLToPath(new URL(".", import.meta.url));
const DEFAULT_CORPUS = join(EVAL_DIR, "corpus");
const DEFAULT_DATASET = join(EVAL_DIR, "dataset", "rewrite.jsonl");
const DEFAULT_OUTPUT = join(EVAL_DIR, "results", "rewrite-latest.json");

interface RewriteCase {
  id: string;
  type: string;
  history: ChatMessage[];
  query: string;
  expectedRewrite: string;
  expectedDocs: string[];
  expectedPhrases: string[];
}

interface LiveResult {
  rewrite: QueryRewriteResult;
  latencyMs: number;
  result: CaseResult;
}

interface RewriteCaseResult {
  id: string;
  type: string;
  query: string;
  expectedRewrite: string;
  baseline: CaseResult;
  reference: CaseResult;
  live?: LiveResult;
}

function loadRewriteDataset(path: string): RewriteCase[] {
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.map((line, index) => {
    const parsed = JSON.parse(line) as Partial<RewriteCase>;
    if (
      !parsed.id ||
      !parsed.query ||
      !parsed.expectedRewrite ||
      !Array.isArray(parsed.expectedDocs) ||
      !Array.isArray(parsed.history)
    ) {
      throw new Error(`invalid rewrite dataset row ${index + 1}`);
    }
    const history = parsed.history.map((message, messageIndex) => {
      if (
        (message.role !== "user" && message.role !== "assistant") ||
        typeof message.content !== "string"
      ) {
        throw new Error(
          `invalid history message ${messageIndex + 1} in rewrite dataset row ${index + 1}`
        );
      }
      return { role: message.role, content: message.content };
    });
    if (history.length === 0) {
      throw new Error(`rewrite dataset row ${index + 1} needs history`);
    }
    return {
      id: parsed.id,
      type: parsed.type ?? "follow-up",
      history,
      query: parsed.query,
      expectedRewrite: parsed.expectedRewrite,
      expectedDocs: parsed.expectedDocs,
      expectedPhrases: parsed.expectedPhrases ?? []
    };
  });
}

function buildChatModel(args: Map<string, string | true>): ChatModel {
  const provider = String(args.get("chat-provider") ?? "openai").toLowerCase();
  const timeoutMs = Number(args.get("chat-timeout") ?? 60_000);
  const maxTokens = Number(args.get("chat-max-tokens") ?? 96);

  if (provider === "openai" || provider === "magpie") {
    return new OpenAIChatModel({
      baseUrl: String(
        args.get("chat-base-url") ??
          process.env.OPENAI_BASE_URL ??
          process.env.MAGPIE_BASE_URL ??
          "http://127.0.0.1:3425"
      ),
      apiKey: String(
        args.get("chat-api-key") ??
          process.env.OPENAI_API_KEY ??
          process.env.MAGPIE_API_KEY ??
          ""
      ),
      model: String(
        args.get("chat-model") ??
          process.env.OPENAI_MODEL ??
          process.env.MAGPIE_MODEL ??
          "qwen-token-plan/glm-5.3"
      ),
      temperature: 0,
      maxTokens,
      timeoutMs
    });
  }

  if (provider === "ollama") {
    return new OllamaChatModel({
      baseUrl: String(
        args.get("chat-base-url") ??
          process.env.OLLAMA_BASE_URL ??
          "http://127.0.0.1:11434"
      ),
      model: String(args.get("chat-model") ?? process.env.CHAT_MODEL ?? "qwen2.5:7b"),
      numCtx: Number(args.get("chat-num-ctx") ?? 8192),
      temperature: 0,
      maxTokens,
      timeoutMs
    });
  }

  throw new Error('--chat-provider must be "openai", "magpie", or "ollama"');
}

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index]!;
}

function printRewrite(
  result: RewriteCaseResult,
  mode: QueryRewriteMode
): void {
  if (!result.live) return;
  const live = result.live;
  const marker = live.rewrite.changed ? "rewrote" : live.rewrite.reason;
  console.log(
    `- ${result.id} [${mode}] ${result.query} -> ${
      live.rewrite.changed ? live.rewrite.query : result.query
    } (${marker}, ${Math.round(live.latencyMs)} ms)`
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpusDir = String(args.get("corpus") ?? DEFAULT_CORPUS);
  const datasetPath = String(args.get("dataset") ?? DEFAULT_DATASET);
  const topK = Number(args.get("top-k") ?? 6);
  const hybrid = !args.has("no-hybrid");
  const embedderName = String(args.get("embedder") ?? "hash");
  const maxDistance = Number(args.get("max-distance") ?? (embedderName === "hash" ? 0.9 : 0.8));
  const live = args.has("live");
  const rewriteMode = String(args.get("rewrite-mode") ?? "auto") as QueryRewriteMode;
  const rewriteTimeout = Number(args.get("rewrite-timeout") ?? 3000);
  const minReferenceRecall = args.has("min-reference-recall")
    ? Number(args.get("min-reference-recall"))
    : null;
  const minReferenceNdcg = args.has("min-reference-ndcg")
    ? Number(args.get("min-reference-ndcg"))
    : null;
  const outputPath = args.has("no-write")
    ? null
    : String(args.get("output") ?? DEFAULT_OUTPUT);

  if (!Number.isInteger(topK) || topK < 1 || topK > 50) {
    throw new Error("--top-k must be an integer between 1 and 50");
  }
  if (rewriteMode !== "off" && rewriteMode !== "auto" && rewriteMode !== "always") {
    throw new Error('--rewrite-mode must be "off", "auto", or "always"');
  }

  const embedder: Embedder =
    embedderName === "ollama"
      ? new OllamaEmbedder({
          baseUrl: String(args.get("ollama-url") ?? "http://127.0.0.1:11434"),
          model: String(args.get("embed-model") ?? "bge-m3"),
          dimensions: Number(args.get("dimensions") ?? 1024),
          batchSize: Number(args.get("embed-batch") ?? 16),
          timeoutMs: Number(args.get("embed-timeout") ?? 120_000)
        })
      : new HashEmbedder(1024);

  const tokenizer = new JiebaTokenizer();
  const db = new BrainDatabase(":memory:", embedder.dimensions);
  const retrieval: RetrievalOptions = {
    topK,
    maxDistance,
    hybrid,
    candidateMultiplier: Number(args.get("candidates") ?? 4),
    rrfK: Number(args.get("rrf-k") ?? 60)
  };
  const retriever = new Retriever(db, embedder, tokenizer, retrieval);
  const cases = loadRewriteDataset(datasetPath);

  console.log(
    `embedder=${embedderName} hybrid=${hybrid} topK=${topK} corpus=${basename(
      corpusDir
    )} cases=${cases.length} live=${live}`
  );
  const chunkCount = await indexCorpus(db, embedder, tokenizer, corpusDir);
  console.log(`indexed ${chunkCount} chunks`);

  const rewriter = live
    ? new LlmQueryRewriter(
        buildChatModel(args),
        resolveQueryRewrite({ mode: rewriteMode, timeoutMs: rewriteTimeout })
      )
    : null;

  const results: RewriteCaseResult[] = [];
  for (const test of cases) {
    const baselineSources = await retriever.search(test.query, { topK });
    const baseline = evaluateCase(test, baselineSources, topK);

    const referenceTest = { ...test, query: test.expectedRewrite };
    const referenceSources = await retriever.search(test.expectedRewrite, { topK });
    const reference = evaluateCase(referenceTest, referenceSources, topK);

    let liveResult: LiveResult | undefined;
    if (rewriter) {
      const started = performance.now();
      const rewrite = await rewriter.rewrite({
        query: test.query,
        history: test.history
      });
      const latencyMs = performance.now() - started;
      const effectiveQuery = rewrite.changed ? rewrite.query : test.query;
      const liveSources = await retriever.search(effectiveQuery, { topK });
      liveResult = {
        rewrite,
        latencyMs,
        result: evaluateCase({ ...test, query: effectiveQuery }, liveSources, topK)
      };
    }

    results.push({
      id: test.id,
      type: test.type,
      query: test.query,
      expectedRewrite: test.expectedRewrite,
      baseline,
      reference,
      live: liveResult
    });
  }

  const baselineMetrics = average(results.map((result) => result.baseline));
  const referenceMetrics = average(results.map((result) => result.reference));
  printMetrics("baseline", baselineMetrics);
  printMetrics("reference", referenceMetrics);

  let liveMetrics: Metrics | null = null;
  let triggerRate = 0;
  let averageLatency = 0;
  let p95Latency = 0;
  if (live) {
    liveMetrics = average(
      results.flatMap((result) => (result.live ? [result.live.result] : []))
    );
    const latencies = results.flatMap((result) =>
      result.live ? [result.live.latencyMs] : []
    );
    triggerRate =
      results.filter((result) => result.live?.rewrite.changed).length / results.length;
    averageLatency =
      latencies.length > 0 ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length : 0;
    p95Latency = p95(latencies);
    printMetrics(`live-${rewriteMode}`, liveMetrics);
    console.log(
      `rewrite trigger ${percent(triggerRate)}  latency avg ${Math.round(
        averageLatency
      )} ms  p95 ${Math.round(p95Latency)} ms`
    );
    console.log("\nrewrites:");
    for (const result of results) printRewrite(result, rewriteMode);
  }

  const gains = results.filter(
    (result) =>
      result.reference.docRecall > result.baseline.docRecall ||
      result.reference.ndcg > result.baseline.ndcg
  );
  if (gains.length > 0) {
    console.log("\nreference gains:");
    for (const result of gains) {
      console.log(
        `- ${result.id} ${result.query} -> ${result.expectedRewrite}  ` +
          `recall ${percent(result.baseline.docRecall)} -> ${percent(
            result.reference.docRecall
          )}, ndcg ${percent(result.baseline.ndcg)} -> ${percent(result.reference.ndcg)}`
      );
    }
  }

  const baselineMisses = results.filter(
    (result) =>
      result.baseline.docRecall < 1 ||
      !result.baseline.phraseHit ||
      result.baseline.firstRelevantRank === null
  );
  if (baselineMisses.length > 0) {
    console.log("\nbaseline misses:");
    for (const result of baselineMisses) {
      console.log(
        `- ${result.id} ${result.query}  expected=${result.baseline.expectedDocs.join(
          ", "
        )} retrieved=${result.baseline.retrievedDocs.join(", ") || "(none)"}`
      );
    }
  }

  if (outputPath) {
    mkdirSync(join(EVAL_DIR, "results"), { recursive: true });
    writeFileSync(
      outputPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          embedder: embedderName,
          hybrid,
          topK,
          maxDistance,
          live,
          rewriteMode: live ? rewriteMode : null,
          rewriteTimeoutMs: live ? rewriteTimeout : null,
          caseCount: results.length,
          baseline: baselineMetrics,
          reference: referenceMetrics,
          liveMetrics,
          triggerRate: live ? triggerRate : null,
          latencyMs: live
            ? { average: Math.round(averageLatency), p95: Math.round(p95Latency) }
            : null,
          results
        },
        null,
        2
      )
    );
    console.log(`\nwrote ${outputPath}`);
  }

  let failed = false;
  if (minReferenceRecall !== null && referenceMetrics.docRecall < minReferenceRecall) {
    console.error(
      `reference recall ${percent(referenceMetrics.docRecall)} < ${percent(minReferenceRecall)}`
    );
    failed = true;
  }
  if (minReferenceNdcg !== null && referenceMetrics.ndcg < minReferenceNdcg) {
    console.error(
      `reference ndcg ${percent(referenceMetrics.ndcg)} < ${percent(minReferenceNdcg)}`
    );
    failed = true;
  }

  db.close();
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});