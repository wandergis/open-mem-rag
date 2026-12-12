import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  VlmOcrProvider,
  type VlmPageEvent
} from "../src/adapters/vlm-ocr.js";
import { extractPdfiumText } from "../src/core/pdfium.js";

interface ManifestEntry {
  pdf: string;
  page: number;
  label?: string;
}

interface BenchRow {
  label: string;
  pdf: string;
  page: number;
  status: "ok" | "failed";
  elapsedMs: number;
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  vlmChars: number;
  pdfiumChars: number;
  tableRows: number;
  headings: number;
  error?: string;
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function countTableRows(markdown: string): number {
  return markdown.split("\n").filter((line) => line.trim().startsWith("|")).length;
}

function countHeadings(markdown: string): number {
  return markdown.split("\n").filter((line) => /^#{1,6}\s/.test(line)).length;
}

async function main(): Promise<void> {
  const [manifestPath, outputDirArg] = process.argv.slice(2);
  if (!manifestPath || !outputDirArg) {
    console.error("usage: tsx scripts/vlm-bench.ts <manifest.json> <output-dir>");
    process.exitCode = 1;
    return;
  }

  const baseUrl = env("VLM_BASE_URL");
  const model = env("VLM_MODEL");
  if (!baseUrl || !model) {
    console.error("Set VLM_BASE_URL and VLM_MODEL before running the benchmark.");
    process.exitCode = 1;
    return;
  }

  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as ManifestEntry[];
  const outputDir = resolve(outputDirArg);
  await mkdir(outputDir, { recursive: true });

  const events: VlmPageEvent[] = [];
  const provider = new VlmOcrProvider({
    baseUrl,
    apiKey: env("VLM_API_KEY"),
    model,
    dpi: Number(env("VLM_DPI") ?? 150),
    maxDimension: Number(env("VLM_MAX_DIMENSION") ?? 1800),
    maxTokens: Number(env("VLM_MAX_TOKENS") ?? 8192),
    reasoningEffort: (env("VLM_REASONING_EFFORT") ?? "low") as
      | "none"
      | "low"
      | "medium"
      | "high"
      | "max",
    concurrency: Number(env("VLM_CONCURRENCY") ?? 1),
    timeoutMs: Number(env("VLM_TIMEOUT_MS") ?? 120_000),
    maxRetries: Number(env("VLM_MAX_RETRIES") ?? 1),
    onPage: (event) => {
      events.push(event);
    }
  });

  const rows: BenchRow[] = [];
  for (const entry of manifest) {
    const label = entry.label ?? `${entry.pdf.split("/").pop()}-p${entry.page}`;
    const pdf = await readFile(entry.pdf);
    const pdfium = await extractPdfiumText(pdf).catch(() => null);
    const pdfiumPage = pdfium?.pages.find((page) => page.pageNo === entry.page);
    events.length = 0;
    const started = Date.now();

    try {
      const [result] = await provider.ocrPages({ pdf, pages: [entry.page] });
      const markdown = result?.markdown ?? "";
      const event = events[0];
      await writeFile(join(outputDir, `${label}.md`), markdown);
      if (pdfiumPage) {
        await writeFile(join(outputDir, `${label}.pdfium.txt`), pdfiumPage.text);
      }
      rows.push({
        label,
        pdf: entry.pdf,
        page: entry.page,
        status: "ok",
        elapsedMs: Date.now() - started,
        promptTokens: event?.usage?.promptTokens,
        completionTokens: event?.usage?.completionTokens,
        reasoningTokens: event?.usage?.reasoningTokens,
        vlmChars: markdown.length,
        pdfiumChars: pdfiumPage?.text.length ?? 0,
        tableRows: countTableRows(markdown),
        headings: countHeadings(markdown)
      });
      console.log(
        `${label}\tOK\t${Date.now() - started}ms\t${markdown.length} chars\t${countTableRows(markdown)} table rows`
      );
    } catch (error) {
      rows.push({
        label,
        pdf: entry.pdf,
        page: entry.page,
        status: "failed",
        elapsedMs: Date.now() - started,
        vlmChars: 0,
        pdfiumChars: pdfiumPage?.text.length ?? 0,
        tableRows: 0,
        headings: 0,
        error: error instanceof Error ? error.message : String(error)
      });
      console.log(`${label}\tFAIL\t${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const resultsPath = join(outputDir, "results.json");
  await writeFile(resultsPath, JSON.stringify(rows, null, 2));

  const ok = rows.filter((row) => row.status === "ok");
  const totalMs = rows.reduce((sum, row) => sum + row.elapsedMs, 0);
  const promptTokens = rows.reduce((sum, row) => sum + (row.promptTokens ?? 0), 0);
  const completionTokens = rows.reduce((sum, row) => sum + (row.completionTokens ?? 0), 0);
  console.log(
    JSON.stringify({
      pages: rows.length,
      ok: ok.length,
      failed: rows.length - ok.length,
      totalSeconds: Number((totalMs / 1000).toFixed(1)),
      avgSeconds: Number((totalMs / 1000 / Math.max(1, rows.length)).toFixed(1)),
      promptTokens,
      completionTokens,
      results: resultsPath
    })
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});