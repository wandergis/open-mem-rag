import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RagError } from "../core/errors.js";
import { pagesToMarkdown, preparePdfMarkdown } from "../core/pdf-markdown.js";
import {
  extractPdfiumText,
  getPdfPageCount,
  isSkiaPdf,
  type PdfiumTextPage
} from "../core/pdfium.js";
import type {
  OcrPageSignal,
  PdfParsedPage,
  PdfParseRequest,
  PdfParseResult,
  PdfParser
} from "../core/types.js";

export type OpenDataLoaderConvert = (
  input: string | string[],
  options: Record<string, unknown>
) => Promise<unknown>;

type ExtractText = (
  data: Buffer
) => Promise<{ pageCount: number; pages: PdfiumTextPage[] }>;

export interface OpenDataLoaderParserOptions {
  /** Injected for tests or for a sidecar transport. */
  convert?: OpenDataLoaderConvert;
  /** Short label stored in source-note metadata. */
  parserName?: string;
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

let cachedConvert: OpenDataLoaderConvert | null = null;

function loadConvert(): OpenDataLoaderConvert {
  if (cachedConvert) return cachedConvert;
  try {
    const require = createRequire(import.meta.url);
    const sdk = require("@opendataloader/pdf") as { convert?: OpenDataLoaderConvert };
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
  readonly name: string;
  private readonly convert?: OpenDataLoaderConvert;
  private readonly extractText: ExtractText;
  private readonly pdfiumFallback: boolean;
  private readonly lowTextThreshold: number;
  private readonly demoteHeadings: boolean;
  private readonly mergeCjk: boolean;
  private readonly tableMethod?: "default" | "cluster";
  private readonly useStructTree: boolean;
  private readonly convertOptions: Record<string, unknown>;

  constructor(options: OpenDataLoaderParserOptions = {}) {
    this.name = options.parserName ?? "opendataloader";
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
            pageSignals: signalsForPages(prepared.pages, prepared.pagesNeedingOcr),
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
      const metadata = jsonFile
        ? await readOdlMetadata(join(directory, jsonFile))
        : { pageCount: null, signals: [] };
      const pageCount = metadata.pageCount;
      if (pageCount && pageCount > request.maxPages) {
        throw new RagError(
          "TOO_MANY_PAGES",
          `${request.filename} has ${pageCount} pages; limit is ${request.maxPages}`
        );
      }

      const prepared = this.prepare(raw);
      if (!prepared.markdown.trim()) {
        const count =
          pageCount ?? (await getPdfPageCount(request.data).catch(() => 1));
        const pages = Array.from({ length: Math.max(1, count) }, (_, index) => ({
          pageNo: index + 1,
          markdown: ""
        }));
        return {
          markdown: "",
          pages,
          pagesNeedingOcr: pages.map((page) => page.pageNo),
          pageSignals: signalsForPages(
            pages,
            pages.map((page) => page.pageNo),
            metadata.signals
          ),
          pageCount: count || pages.length,
          skippedPages: [],
          warnings: ["OpenDataLoader returned no text; all pages need OCR"]
        };
      }

      return {
        markdown: prepared.markdown,
        pages: prepared.pages,
        pagesNeedingOcr: prepared.pagesNeedingOcr,
        pageSignals: signalsForPages(
          prepared.pages,
          prepared.pagesNeedingOcr,
          metadata.signals
        ),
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

interface OdlJsonElement {
  type?: string;
  "page number"?: number;
}

interface OdlJson {
  "number of pages"?: number;
  kids?: OdlJsonElement[];
  pageSignals?: Array<{
    pageNo?: number;
    hasTable?: boolean;
    hasFormula?: boolean;
  }>;
}

async function readOdlMetadata(
  path: string
): Promise<{ pageCount: number | null; signals: OcrPageSignal[] }> {
  try {
    const json = JSON.parse(await readFile(path, "utf8")) as OdlJson;
    const value = Number(json["number of pages"]);
    const pageCount = Number.isInteger(value) && value > 0 ? value : null;
    const signals = new Map<number, OcrPageSignal>();

    for (const signal of json.pageSignals ?? []) {
      const pageNo = Number(signal.pageNo);
      if (!Number.isInteger(pageNo) || pageNo < 1) continue;
      const current = signals.get(pageNo) ?? { pageNo, needsOcr: false };
      if (signal.hasTable) current.hasTable = true;
      if (signal.hasFormula) current.hasFormula = true;
      signals.set(pageNo, current);
    }

    for (const element of json.kids ?? []) {
      const pageNo = Number(element["page number"]);
      if (!Number.isInteger(pageNo) || pageNo < 1) continue;
      const signal = signals.get(pageNo) ?? { pageNo, needsOcr: false };
      if (element.type === "table") signal.hasTable = true;
      if (element.type === "formula") signal.hasFormula = true;
      signals.set(pageNo, signal);
    }
    return {
      pageCount,
      signals: [...signals.values()].sort((a, b) => a.pageNo - b.pageNo)
    };
  } catch {
    return { pageCount: null, signals: [] };
  }
}

function signalsForPages(
  pages: PdfParsedPage[],
  lowPages: number[],
  extra: OcrPageSignal[] = []
): OcrPageSignal[] {
  const low = new Set(lowPages);
  const extraByPage = new Map(extra.map((signal) => [signal.pageNo, signal]));
  return pages
    .filter((page) => low.has(page.pageNo) || extraByPage.has(page.pageNo))
    .map((page) => ({
      ...(extraByPage.get(page.pageNo) ?? { pageNo: page.pageNo }),
      pageNo: page.pageNo,
      needsOcr: low.has(page.pageNo),
      textQuality: low.has(page.pageNo) ? "low" : "good"
    }));
}
