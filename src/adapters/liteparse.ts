import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { RagError } from "../core/errors.js";
import type { PdfParseRequest, PdfParseResult, PdfParser } from "../core/types.js";

const execFileAsync = promisify(execFile);

export type LiteParseOcrBackend = "ocria-nano" | "tesseract";

export interface LiteParseParserOptions {
  /** The `lit` executable. Defaults to `lit` on PATH. */
  bin?: string;
  /** OCR backend used by LiteParse. */
  ocrBackend?: LiteParseOcrBackend;
  timeoutMs?: number;
  maxBuffer?: number;
}

interface LiteParseJsonPage {
  pageNum?: number;
  page?: number;
  markdown?: string;
  text?: string;
}

interface LiteParseJsonResult {
  totalPages?: number;
  pages?: LiteParseJsonPage[];
  pageErrors?: Array<{ pageNum?: number; message?: string }>;
}

interface LiteParseEnvelope extends LiteParseJsonResult {
  result?: LiteParseJsonResult;
}

/**
 * Full-document PDF parser backed by the LiteParse CLI.
 *
 * LiteParse code is Apache-2.0; OCRia-nano weights have their own OpenRAIL
 * license and are not bundled here. Install the CLI and pull the model first.
 */
export class LiteParseParser implements PdfParser {
  readonly name = "liteparse";
  private readonly bin: string;
  private readonly ocrBackend: LiteParseOcrBackend;
  private readonly timeoutMs: number;
  private readonly maxBuffer: number;

  constructor(options: LiteParseParserOptions = {}) {
    this.bin = options.bin ?? "lit";
    this.ocrBackend = options.ocrBackend ?? "ocria-nano";
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.maxBuffer = options.maxBuffer ?? 64 * 1024 * 1024;
  }

  async parse(request: PdfParseRequest): Promise<PdfParseResult> {
    const directory = await mkdtemp(join(tmpdir(), "open-mem-rag-liteparse-"));
    const pdfPath = join(directory, "input.pdf");
    await writeFile(pdfPath, request.data);

    try {
      const { stdout, stderr } = await execFileAsync(
        this.bin,
        [
          "parse",
          pdfPath,
          "--format",
          "json",
          "--ocr-backend",
          this.ocrBackend,
          "--max-pages",
          String(request.maxPages),
          "--image-mode",
          "off",
          "--quiet"
        ],
        {
          timeout: this.timeoutMs,
          maxBuffer: this.maxBuffer,
          signal: request.signal,
          env: { ...process.env, NO_COLOR: "1" }
        }
      );

      return parseLiteParseJson(stdout, stderr, request.filename);
    } catch (error) {
      const caught = error as Error & { code?: string; killed?: boolean; stderr?: string };
      if (caught.code === "ENOENT") {
        throw new RagError(
          "OCR_FAILED",
          `LiteParse CLI not found (${this.bin}); install @llamaindex/liteparse and run "lit models pull ocria-nano"`
        );
      }
      const detail = caught.stderr || caught.message;
      throw new RagError(
        "OCR_FAILED",
        `LiteParse failed${caught.killed ? " (timeout)" : ""}: ${detail.slice(0, 800)}`
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export function parseLiteParseJson(
  stdout: string,
  stderr = "",
  filename = "document.pdf"
): PdfParseResult {
  let parsed: LiteParseEnvelope;
  try {
    parsed = JSON.parse(stdout) as LiteParseEnvelope;
  } catch {
    throw new RagError(
      "OCR_FAILED",
      `LiteParse returned invalid JSON for ${filename}: ${(stderr || stdout).slice(0, 300)}`
    );
  }

  const result = parsed.result ?? parsed;
  const pages = result.pages ?? [];
  if (pages.length === 0) {
    throw new RagError("OCR_FAILED", `LiteParse returned no pages for ${filename}`);
  }

  const markdown = pages
    .map((page, index) => {
      const pageNo = Number(page.pageNum ?? page.page ?? index + 1);
      const body = (page.markdown || page.text || "").trim();
      return body ? `<!-- page:${pageNo} -->\n${body}` : "";
    })
    .filter(Boolean)
    .join("\n\n");

  if (!markdown.trim()) {
    throw new RagError("OCR_FAILED", `LiteParse returned empty text for ${filename}`);
  }

  const warnings = (result.pageErrors ?? [])
    .map((error) => `page ${error.pageNum ?? "?"}: ${error.message ?? "parse error"}`)
    .filter(Boolean);

  return {
    markdown,
    pageCount: result.totalPages ?? pages.length,
    skippedPages: [],
    warnings
  };
}