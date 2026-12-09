import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OllamaEmbedder } from "../src/adapters/ollama.js";
import { BrainDatabase } from "../src/core/db.js";
import { HashEmbedder } from "../src/core/embedder.js";
import { Retriever } from "../src/core/retriever.js";
import { JiebaTokenizer } from "../src/core/tokenizer.js";
import type { Embedder, RetrievalOptions } from "../src/core/types.js";
import {
  average,
  evaluateCase,
  indexCorpus,
  loadDataset,
  parseArgs,
  percent,
  printMetrics,
  type CaseResult
} from "./lib.js";

const EVAL_DIR = fileURLToPath(new URL(".", import.meta.url));
const DEFAULT_CORPUS = join(EVAL_DIR, "corpus");
const DEFAULT_DATASET = join(EVAL_DIR, "dataset", "retrieval.jsonl");
const DEFAULT_OUTPUT = join(EVAL_DIR, "results", "latest.json");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpusDir = String(args.get("corpus") ?? DEFAULT_CORPUS);
  const datasetPath = String(args.get("dataset") ?? DEFAULT_DATASET);
  const topK = Number(args.get("top-k") ?? 6);
  const hybrid = !args.has("no-hybrid");
  const embedderName = String(args.get("embedder") ?? "hash");
  const maxDistance = Number(args.get("max-distance") ?? (embedderName === "hash" ? 0.9 : 0.8));
  const minRecall = args.has("min-recall") ? Number(args.get("min-recall")) : null;
  const minNdcg = args.has("min-ndcg") ? Number(args.get("min-ndcg")) : null;
  const outputPath = args.has("no-write") ? null : String(args.get("output") ?? DEFAULT_OUTPUT);

  if (!Number.isInteger(topK) || topK < 1 || topK > 50) {
    throw new Error("--top-k must be an integer between 1 and 50");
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
  const cases = loadDataset(datasetPath);

  console.log(
    `embedder=${embedderName} hybrid=${hybrid} topK=${topK} corpus=${basename(
      corpusDir
    )} cases=${cases.length}`
  );
  const chunkCount = await indexCorpus(db, embedder, tokenizer, corpusDir);
  console.log(`indexed ${chunkCount} chunks`);

  const results: CaseResult[] = [];
  for (const test of cases) {
    const sources = await retriever.search(test.query, { topK });
    results.push(evaluateCase(test, sources, topK));
  }

  const overall = average(results);
  printMetrics("overall", overall);

  const types = [...new Set(results.map((result) => result.type))].sort();
  for (const type of types) {
    printMetrics(type, average(results.filter((result) => result.type === type)));
  }

  const failures = results.filter(
    (result) => result.docRecall < 1 || !result.phraseHit || result.firstRelevantRank === null
  );
  if (failures.length > 0) {
    console.log("\nmisses:");
    for (const result of failures) {
      console.log(
        `- ${result.id} [${result.type}] ${result.query}\n  expected=${result.expectedDocs.join(
          ", "
        )} retrieved=${result.retrievedDocs.join(", ") || "(none)"}\n  missingDocs=${
          result.missingDocs.join(", ") || "-"
        } missingPhrases=${result.missingPhrases.join(", ") || "-"}`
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
          wordCount: results.length,
          overall,
          byType: Object.fromEntries(
            types.map((type) => [type, average(results.filter((result) => result.type === type))])
          ),
          results
        },
        null,
        2
      )
    );
    console.log(`\nwrote ${outputPath}`);
  }

  let failed = false;
  if (minRecall !== null && overall.docRecall < minRecall) {
    console.error(`recall ${percent(overall.docRecall)} < ${percent(minRecall)}`);
    failed = true;
  }
  if (minNdcg !== null && overall.ndcg < minNdcg) {
    console.error(`ndcg ${percent(overall.ndcg)} < ${percent(minNdcg)}`);
    failed = true;
  }

  db.close();
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});