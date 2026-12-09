import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chunkMarkdown } from "../src/core/chunker.js";
import type { BrainDatabase } from "../src/core/db.js";
import { sha256 } from "../src/core/hash.js";
import type { JiebaTokenizer } from "../src/core/tokenizer.js";
import type { Embedder, Source } from "../src/core/types.js";

export interface EvalCase {
  id: string;
  type: string;
  query: string;
  expectedDocs: string[];
  expectedPhrases: string[];
}

export interface CaseResult {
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

export interface Metrics {
  count: number;
  docRecall: number;
  mrr: number;
  ndcg: number;
  phraseHit: number;
}

export function parseArgs(argv: string[]): Map<string, string | true> {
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

export function loadDataset(path: string): EvalCase[] {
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

export async function indexCorpus(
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

export function evaluateCase(test: EvalCase, sources: Source[], topK: number): CaseResult {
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

export function average(results: CaseResult[]): Metrics {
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

export function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function printMetrics(label: string, metrics: Metrics): void {
  console.log(
    `${label.padEnd(14)} n=${String(metrics.count).padStart(2)}  recall ${percent(
      metrics.docRecall
    )}  mrr ${percent(metrics.mrr)}  ndcg ${percent(metrics.ndcg)}  phrase ${percent(
      metrics.phraseHit
    )}`
  );
}