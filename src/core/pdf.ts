import { createRequire } from "node:module";
import type { PdfClassification, PdfExtraction, PdfInspector } from "./types.js";
import type { Logger } from "./logger.js";

const require = createRequire(import.meta.url);

let cached: PdfInspector | null | undefined;

interface RawPdfInspector {
  classifyPdfAsync?: (buffer: Buffer) => Promise<{
    pdfType: string;
    pageCount: number;
    pagesNeedingOcr: number[];
    confidence: number;
  }>;
  extractPagesMarkdownAsync?: (buffer: Buffer) => Promise<{
    pages: Array<{
      page: number;
      markdown: string;
      needsOcr: boolean;
      ocrReason?: string;
    }>;
    pagesNeedingOcr: number[];
    pagesWithTables: number[];
    isComplex: boolean;
  }>;
}

/**
 * Load `@firecrawl/pdf-inspector` lazily.
 *
 * The package throws at require time when no native binary exists for the
 * platform (for example macOS x64). Callers fall back to anydoc for text PDFs.
 */
export function createPdfInspector(logger?: Logger): PdfInspector | null {
  if (cached !== undefined) return cached;

  try {
    const raw = require("@firecrawl/pdf-inspector") as RawPdfInspector;
    if (typeof raw.classifyPdfAsync !== "function" || typeof raw.extractPagesMarkdownAsync !== "function") {
      throw new Error("pdf-inspector does not expose the expected async API");
    }

    cached = {
      async classify(buffer: Buffer): Promise<PdfClassification> {
        const result = await raw.classifyPdfAsync!(buffer);
        return {
          pdfType: result.pdfType,
          pageCount: Number(result.pageCount),
          // classifyPdf reports 0-indexed OCR pages; expose 1-indexed pages.
          pagesNeedingOcr: result.pagesNeedingOcr.map((page) => page + 1),
          confidence: Number(result.confidence)
        };
      },
      async extractPagesMarkdown(buffer: Buffer): Promise<PdfExtraction> {
        const result = await raw.extractPagesMarkdownAsync!(buffer);
        return {
          pages: result.pages.map((page) => ({
            pageNo: page.page + 1,
            markdown: page.markdown,
            needsOcr: page.needsOcr,
            ocrReason: page.ocrReason
          })),
          pagesNeedingOcr: result.pagesNeedingOcr,
          pagesWithTables: result.pagesWithTables,
          isComplex: result.isComplex
        };
      }
    };
    return cached;
  } catch (error) {
    logger?.warn("pdf-inspector native binding is unavailable; PDFs will fall back to anydoc", {
      error: error instanceof Error ? error.message : String(error)
    });
    cached = null;
    return null;
  }
}