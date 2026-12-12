import type { PDFiumLibrary } from "@hyzyla/pdfium";
import { encode as encodeJpeg } from "jpeg-js";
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

export interface PdfiumRenderedPage {
  pageNo: number;
  width: number;
  height: number;
  data: Buffer;
}

export interface PdfiumRenderOptions {
  /** Output resolution. 150 DPI is the VLM default. */
  dpi?: number;
  /** JPEG quality, 1–100. */
  quality?: number;
  /** Cap the longest side to keep image tokens bounded. */
  maxDimension?: number;
}

/**
 * Render selected PDF pages to JPEG images for a vision model.
 *
 * Pages are rendered sequentially because PDFium keeps a single document
 * handle; the caller can send the resulting images to a model concurrently.
 */
export async function renderPdfPagesToJpeg(
  buffer: Buffer,
  pages: number[],
  options: PdfiumRenderOptions = {}
): Promise<PdfiumRenderedPage[]> {
  const dpi = options.dpi ?? 150;
  const quality = options.quality ?? 85;
  const maxDimension = options.maxDimension ?? 1800;
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>> | null = null;

  try {
    const library = await getLibrary();
    document = await library.loadDocument(buffer);
    const pageCount = document.getPageCount();
    const results: PdfiumRenderedPage[] = [];

    for (const pageNo of pages) {
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > pageCount) {
        throw new RagError(
          "OCR_FAILED",
          `Cannot render page ${pageNo}: document has ${pageCount} pages`,
          { pages: [pageNo] }
        );
      }
      const page = document.getPage(pageNo - 1);
      try {
        const size = page.getOriginalSize();
        let scale = dpi / 72;
        const longest = Math.max(size.originalWidth, size.originalHeight) * scale;
        if (longest > maxDimension) scale *= maxDimension / longest;
        const rendered = await page.render({ scale, colorSpace: "RGBA" });
        const image = encodeJpeg(
          {
            data: Buffer.from(rendered.data),
            width: rendered.width,
            height: rendered.height
          },
          quality
        );
        results.push({
          pageNo,
          width: image.width,
          height: image.height,
          data: image.data
        });
      } finally {
        page.close();
      }
    }
    return results;
  } catch (error) {
    if (error instanceof RagError) throw error;
    throw new RagError(
      "MALFORMED_DOCUMENT",
      `PDFium could not render PDF pages: ${
        error instanceof Error ? error.message : String(error)
      }`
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
