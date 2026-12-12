import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RagError } from "../core/errors.js";
import { pagesToMarkdown, preparePdfMarkdown } from "../core/pdf-markdown.js";
import {
  extractPdfiumText,
  isSkiaPdf,
  type PdfiumTextPage
} from "../core/pdfium.js";
import type { PdfParseRequest, PdfParseResult, PdfParser } from "../core/types.js";

type Convert = (
  input: string | string[],
  options: Record<string, unknown>
) => Promise<unknown>;

type ExtractText = (
  data: Buffer
) => Promise<{ pageCount: number; pages: PdfiumTextPage[] }>;

export interface OpenDataLoaderParserOptions {
  /** Injected for tests. Defaults to `@opendataloader/pdf`'s `convert`. */
  convert?: Convert;
  /** Injected for tests. Defaults to PDFium's per-page text extraction. */
  extractText?: ExtractText;
  /** Use PDFium text for Chrome/Skia PDFs instead of OpenDataLoader. */
  pdfiumFallback?: boolean;
  /** Pages below this many visible characters are treated as needing OCR. */
  lowTextThreshold?: number;
  /** Turn H4–H6 into bold body text. */
  demoteHeadings?: boolean;
  /** Join hard-wrapped CJK lines. */
  mergeCjk?: boolean;
  /** OpenDataLoader table detection: default border-based or cluster. */
  tableMethod?: "default" | "cluster";
  /** Prefer the tagged PDF structure tree when the file has one. */
  useStructTree?: boolean;
  /** Extra options forwarded to the OpenDataLoader `convert` call. */
  convertOptions?: Record<string, unknown>;
}

let cachedConvert: Convert | null = null;

function loadConvert(): Convert {
  if (cachedConvert) return cachedConvert;
  try {
    const require = createRequire(import.meta.url);
    const sdk = require("@opendataloader/pdf") as { convert?: Convert };
    if (typeof sdk.convert !== "function") {
      throw new Error("the package does not export convert()");
    }
    cachedConvert = sdk.convert;
    return cachedConvert;
  } catch (error) {
    throw new RagError(
      "OCR_FAILED",
      `OpenDataLoader SDK is not available: ${
        error instanceof Error ? error.message : String(error)
      }. Install with "npm install @opendataloader/pdf" and Java 11+.`
    );
  }
}

/**
 * Optional OpenDataLoader PDF parser.
 *
 * The SDK is an external dependency (Java 11+, Apache-2.0) and is loaded
 * lazily. Markdown is generated with images disabled, page markers enabled,
 * and original line breaks preserved for CJK paragraph reconstruction.
 *
 * Chrome/Skia print-to-PDF files are routed to PDFium text first because their
 * ToUnicode maps can produce Kangxi radicals in PDFBox-based extractors.
 */
export class OpenDataLoaderParser implements PdfParser {
  readonly name = "opendataloader";
  private readonly convert?: Convert;
  private readonly extractText: ExtractText;
  private readonly pdfiumFallback: boolean;
  private readonly lowTextThreshold: number;
  private readonly demoteHeadings: boolean;
  private readonly mergeCjk: boolean;
  private readonly tableMethod?: "default" | "cluster";
  private readonly useStructTree: boolean;
  private readonly convertOptions: Record<string, unknown>;

  constructor(options: OpenDataLoaderParserOptions = {}) {
    this.convert = options.convert;
    this.extractText = options.extractText ?? extractPdfiumText;
    this.pdfiumFallback = options.pdfiumFallback ?? true;
    this.lowTextThreshold = options.lowTextThreshold ?? 20;
    this.demoteHeadings = options.demoteHeadings ?? true;
    this.mergeCjk = options.mergeCjk ?? true;
    this.tableMethod = options.tableMethod;
    this.useStructTree = options.useStructTree ?? false;
    this.convertOptions = options.convertOptions ?? {};
  }

  async parse(request: PdfParseRequest): Promise<PdfParseResult> {
    if (this.pdfiumFallback && isSkiaPdf(request.data)) {
      try {
        const extracted = await this.extractText(request.data);
        const prepared = this.prepare(
          pagesToMarkdown(
            extracted.pages.map((page) => ({
              pageNo: page.pageNo,
              markdown: page.text
            }))
          )
        );
        if (prepared.markdown.trim()) {
          return {
            markdown: prepared.markdown,
            pages: prepared.pages,
            pagesNeedingOcr: prepared.pagesNeedingOcr,
            pageCount: extracted.pageCount,
            skippedPages: [],
            warnings: ["Skia/PDF detected; used PDFium text fallback"]
          };
        }
      } catch {
        // Fall through to OpenDataLoader; it may still handle this file.
      }
    }

    const directory = await mkdtemp(join(tmpdir(), "open-mem-rag-odl-"));
    const pdfPath = join(directory, "input.pdf");
    await writeFile(pdfPath, request.data);

    try {
      const convert = this.convert ?? loadConvert();
      await convert(pdfPath, {
        outputDir: directory,
        format: ["markdown", "json"],
        markdownPageSeparator: "\n<!-- page:%page-number% -->\n",
        imageOutput: "off",
        keepLineBreaks: true,
        quiet: true,
        ...(this.tableMethod ? { tableMethod: this.tableMethod } : {}),
        ...(this.useStructTree ? { useStructTree: true } : {}),
        ...this.convertOptions
      });

      const files = await readdir(directory);
      const markdownFile = files.find(
        (file) => file.endsWith(".md") || file.endsWith(".markdown")
      );
      if (!markdownFile) {
        throw new RagError(
          "EMPTY_DOCUMENT",
          `OpenDataLoader produced no Markdown for ${request.filename}`
        );
      }

      const raw = await readFile(join(directory, markdownFile), "utf8");
      const jsonFile = files.find((file) => file.endsWith(".json"));
      const pageCount = jsonFile ? await readPageCount(join(directory, jsonFile)) : null;
      if (pageCount && pageCount > request.maxPages) {
        throw new RagError(
          "TOO_MANY_PAGES",
          `${request.filename} has ${pageCount} pages; limit is ${request.maxPages}`
        );
      }

      const prepared = this.prepare(raw);
      if (!prepared.markdown.trim()) {
        throw new RagError(
          "EMPTY_DOCUMENT",
          `OpenDataLoader returned no text for ${request.filename}`
        );
      }

      return {
        markdown: prepared.markdown,
        pages: prepared.pages,
        pagesNeedingOcr: prepared.pagesNeedingOcr,
        pageCount: pageCount ?? prepared.pages.length,
        skippedPages: [],
        warnings: []
      };
    } catch (error) {
      if (error instanceof RagError) throw error;
      throw new RagError(
        "MALFORMED_DOCUMENT",
        `OpenDataLoader failed for ${request.filename}: ${
          error instanceof Error ? error.message : String(error)
        }`.slice(0, 900)
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private prepare(raw: string) {
    return preparePdfMarkdown(raw, {
      mergeCjk: this.mergeCjk,
      demoteHeadings: this.demoteHeadings,
      lowTextThreshold: this.lowTextThreshold
    });
  }
}

async function readPageCount(path: string): Promise<number | null> {
  try {
    const json = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const value = Number(json["number of pages"]);
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
