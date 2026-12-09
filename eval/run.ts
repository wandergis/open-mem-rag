import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OllamaEmbedder } from "../src/adapters/ollama.js";
import { chunkMarkdown } from "../src/core/chunker.js";
import { BrainDatabase } from "../src/core/db.js";
import { HashEmbedder } from "../src/core/embedder.js";
import { sha256 } from "../src/core/hash.js";
import { JiebaTokenizer } from "../src/core/tokenizer.js";
import { Retriever } from "../src/core/retriever.js";
import type { Embedder, RetrievalOptions, Source } from "../src/core/types.js";

const EVAL_DIR = fileURLToPath(new URL(".", import.meta.url));
const DEFAULT_CORPUS = join(EVAL_DIR, "corpus");
const DEFAULT_DATASET = join(EVAL_DIR, "dataset", "retrieval.jsonl");
const DEFAULT_OUTPUT = join(EVAL_DIR, "results", "latest.json");

interface EvalCase {
  id: string;
  type: string;
  query: string;
  expectedDocs: string[];
  expectedPhrases: string[];
}

interface CaseResult {
  id: string;
  type: string;
  query: string;
  expectedDocs: string[];
  retrievedDocs: string[];
  firstRelevantRank: number | null;
  docRecall: number;
  mrr: number;
  ndcg: number;
  phraseHit: boolean;
  missingDocs: string[];
  missingPhrases: string[];
}

interface Metrics {
  count: number;
  docRecall: number;
  mrr: number;
  ndcg: number;
  phraseHit: number;
}

function parseArgs(argv: string[]) {
  const args = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=", 2);
    if (inline !== undefined) {
      args.set(key!, inline);
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args.set(key!, next);
      index++;
    } else {
      args.set(key!, true);
    }
  }
  return args;
}

function loadDataset(path: string): EvalCase[] {
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.map((line, index) => {
    const parsed = JSON.parse(line) as Partial<EvalCase>;
    if (!parsed.id || !parsed.query || !Array.isArray(parsed.expectedDocs)) {
      throw new Error(`invalid dataset row ${index + 1}`);
    }
    return {
      id: parsed.id,
      type: parsed.type ?? "semantic",
      query: parsed.query,
      expectedDocs: parsed.expectedDocs,
      expectedPhrases: parsed.expectedPhrases ?? []
    };
  });
}

async function indexCorpus(
  db: BrainDatabase,
  embedder: Embedder,
  tokenizer: JiebaTokenizer,
  corpusDir: string
): Promise<number> {
  const files = readdirSync(corpusDir)
    .filter((file) => file.endsWith(".md"))
    .sort();

  let chunks = 0;
  for (const file of files) {
    const markdown = readFileSync(join(corpusDir, file), "utf8");
    const docChunks = chunkMarkdown(file, markdown, {
      maxChars: 500,
      overlapChars: 80,
      maxTableChars: 1200
    });
    const vectors = await embedder.embedBatch(docChunks.map((chunk) => chunk.embedText));
    const ftsTexts = docChunks.map((chunk) =>
      tokenizer.tokenize([chunk.headingPath ?? "", chunk.text].filter(Boolean).join("\n")).join(" ")
    );

    db.insertDocument(
      {
        id: file,
        name: file,
        mime: "text/markdown",
        size: Buffer.byteLength(markdown),
        hash: sha256(markdown),
        pageCount: null
      },
      docChunks.map((chunk) => ({
        docId: file,
        pageNo: chunk.pageNo,
        chunkIndex: chunk.index,
        headingPath: chunk.headingPath,
        text: chunk.text,
        embedText: chunk.embedText,
        hash: sha256(chunk.text),
        tokenCount: Math.ceil(chunk.text.length / 1.5)
      })),
      vectors,
      ftsTexts
    );
    chunks += docChunks.length;
  }

  return chunks;
}

function uniqueDocs(sources: Source[]): string[] {
  const seen = new Set<string>();
  const docs: string[] = [];
  for (const source of sources) {
    if (seen.has(source.docName)) continue;
    seen.add(source.docName);
    docs.push(source.docName);
  }
  return docs;
}

function evaluateCase(test: EvalCase, sources: Source[], topK: number): CaseResult {
  const expected = new Set(test.expectedDocs);
  const retrievedDocs = uniqueDocs(sources).slice(0, topK);
  const firstRelevant = retrievedDocs.findIndex((doc) => expected.has(doc));
  const firstRelevantRank = firstRelevant >= 0 ? firstRelevant + 1 : null;
  const missingDocs = test.expectedDocs.filter((doc) => !retrievedDocs.includes(doc));

  const docRecall =
    test.expectedDocs.length === 0
      ? 1
      : (test.expectedDocs.length - missingDocs.length) / test.expectedDocs.length;

  const relevance = retrievedDocs.map((doc) => (expected.has(doc) ? 1 : 0));
  const dcg = relevance.reduce<number>(
    (sum, rel, index) => sum + rel / Math.log2(index + 2),
    0
  );
  const idealCount = Math.min(test.expectedDocs.length, topK);
  const idcg = Array.from({ length: idealCount }, (_, index) => 1 / Math.log2(index + 2)).reduce(
    (sum, value) => sum + value,
    0
  );

  const missingPhrases = test.expectedPhrases.filter(
    (phrase) => !sources.some((source) => source.text.includes(phrase))
  );

  return {
    id: test.id,
    type: test.type,
    query: test.query,
    expectedDocs: test.expectedDocs,
    retrievedDocs,
    firstRelevantRank,
    docRecall,
    mrr: firstRelevantRank ? 1 / firstRelevantRank : 0,
    ndcg: idcg > 0 ? dcg / idcg : 1,
    phraseHit: missingPhrases.length === 0,
    missingDocs,
    missingPhrases
  };
}

function average(results: CaseResult[]): Metrics {
  if (results.length === 0) {
    return { count: 0, docRecall: 0, mrr: 0, ndcg: 0, phraseHit: 0 };
  }
  const sum = (value: (result: CaseResult) => number) =>
    results.reduce((total, result) => total + value(result), 0);
  return {
    count: results.length,
    docRecall: sum((result) => result.docRecall) / results.length,
    mrr: sum((result) => result.mrr) / results.length,
    ndcg: sum((result) => result.ndcg) / results.length,
    phraseHit: sum((result) => (result.phraseHit ? 1 : 0)) / results.length
  };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function printMetrics(label: string, metrics: Metrics): void {
  console.log(
    `${label.padEnd(14)} n=${String(metrics.count).padStart(2)}  recall ${percent(
      metrics.docRecall
    )}  mrr ${percent(metrics.mrr)}  ndcg ${percent(metrics.ndcg)}  phrase ${percent(
      metrics.phraseHit
    )}`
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