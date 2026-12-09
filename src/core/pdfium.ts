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