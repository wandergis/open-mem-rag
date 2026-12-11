import type { PDFiumLibrary } from "@hyzyla/pdfium";
import { RagError } from "./errors.js";

let libraryPromise: Promise<PDFiumLibrary> | null = null;

async function getLibrary(): Promise<PDFiumLibrary> {
  if (!libraryPromise) {
    libraryPromise = import("@hyzyla/pdfium").then(({ PDFiumLibrary }) =>
      PDFiumLibrary.init()
    );
  }
  return libraryPromise;
}

/**
 * PDFium's WASM build is used only for page counting when `ocrAllPages` is on.
 *
 * It lets a scanned PDF go straight to an OCR sidecar on platforms where the
 * native `pdf-inspector` package has no prebuilt binary, such as macOS x64.
 */
export async function getPdfPageCount(buffer: Buffer): Promise<number> {
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>> | null = null;
  try {
    const library = await getLibrary();
    document = await library.loadDocument(buffer);
    const count = document.getPageCount();
    if (!Number.isInteger(count) || count < 1) {
      throw new Error(`invalid page count: ${count}`);
    }
    return count;
  } catch (error) {
    throw new RagError(
      "MALFORMED_DOCUMENT",
      `PDFium could not read the PDF page count: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    document?.destroy();
  }
}

export interface PdfiumTextPage {
  pageNo: number;
  text: string;
}

/**
 * Extract plain text per page with PDFium.
 *
 * Used as a fallback for Chrome/Skia PDFs whose ToUnicode maps produce CJK
 * compatibility characters in other extractors, and for page-level text
 * coverage checks before OCR.
 */
export async function extractPdfiumText(
  buffer: Buffer
): Promise<{ pageCount: number; pages: PdfiumTextPage[] }> {
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>> | null = null;
  try {
    const library = await getLibrary();
    document = await library.loadDocument(buffer);
    const pages: PdfiumTextPage[] = [];
    let pageNo = 0;
    for (const page of document.pages()) {
      pageNo += 1;
      try {
        pages.push({ pageNo, text: page.getText() });
      } finally {
        page.close();
      }
    }
    return { pageCount: document.getPageCount(), pages };
  } catch (error) {
    throw new RagError(
      "MALFORMED_DOCUMENT",
      `PDFium could not extract PDF text: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    document?.destroy();
  }
}

/**
 * Detect Chrome/Skia print-to-PDF files.
 *
 * Skia writes ToUnicode entries that make some China-localized text extract as
 * Kangxi radicals or control characters. Routing those files through PDFium or
 * anydoc avoids the issue without a fragile character-remapping table.
 */
export function isSkiaPdf(buffer: Buffer): boolean {
  const head = buffer.subarray(0, Math.min(buffer.length, 512 * 1024)).toString("latin1");
  const tailStart = Math.max(0, buffer.length - 128 * 1024);
  const tail = buffer.subarray(tailStart).toString("latin1");
  const metadata = `${head}\n${tail}`;
  return (
    /\/Producer\s*\(Skia\/PDF/i.test(metadata) ||
    /\/Creator\s*\([^)]*HeadlessChrome/i.test(metadata) ||
    /Skia\/PDF m\d+/i.test(metadata)
  );
}
