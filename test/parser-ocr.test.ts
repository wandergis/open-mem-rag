import { describe, expect, it } from "vitest";
import type {
  OcrPageResult,
  OcrProvider,
  OcrRequest,
  PdfParser
} from "../src/core/types.js";
import { createTestRag, loadFixture } from "./helpers.js";

class FakeOcrProvider implements OcrProvider {
  readonly requests: OcrRequest[] = [];

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    this.requests.push(request);
    return request.pages.map((pageNo) => ({
      pageNo,
      markdown: `## OCR 页 ${pageNo}\n\nOCR 识别内容 ${pageNo}`,
      provider: "classic"
    }));
  }
}

const parser: PdfParser = {
  name: "fake-parser",
  async parse() {
    return {
      markdown:
        "<!-- page:1 -->\n第一页有足够的内容用于检索和切片。\n\n<!-- page:2 -->\n",
      pageCount: 2,
      pages: [
        { pageNo: 1, markdown: "第一页有足够的内容用于检索和切片。" },
        { pageNo: 2, markdown: "" }
      ],
      pagesNeedingOcr: [2]
    };
  }
};

function ingestWith(rag: ReturnType<typeof createTestRag>) {
  return rag.ingest({
    filename: "scan.pdf",
    mime: "application/pdf",
    data: loadFixture("text-zh.pdf")
  });
}

describe("PDF parser page-level OCR", () => {
  it("merges OCR text for pages without a text layer", async () => {
    const ocr = new FakeOcrProvider();
    const rag = createTestRag({
      pdfParser: parser,
      onScannedPages: "ocr",
      ocrProvider: ocr
    });
    try {
      const result = await rag.ingest({
        filename: "scan.pdf",
        mime: "application/pdf",
        data: loadFixture("text-zh.pdf")
      });

      expect(result.skippedPages).toEqual([]);
      expect(ocr.requests[0]?.pages).toEqual([2]);
      expect(result.warnings.some((warning) => warning.includes("OCR"))).toBe(true);

      const sources = await rag.search("OCR 识别内容", { topK: 4 });
      expect(sources.some((source) => source.text.includes("OCR 识别内容 2"))).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("rejects low-text pages when onScannedPages=reject", async () => {
    const rag = createTestRag({
      pdfParser: parser,
      onScannedPages: "reject"
    });
    try {
      await expect(ingestWith(rag)).rejects.toMatchObject({
        code: "OCR_REQUIRED",
        pages: [2]
      });
    } finally {
      await rag.close();
    }
  });

  it("skips low-text pages when onScannedPages=skip", async () => {
    const rag = createTestRag({
      pdfParser: parser,
      onScannedPages: "skip"
    });
    try {
      const result = await ingestWith(rag);

      expect(result.skippedPages).toEqual([2]);
      expect(result.warnings.some((warning) => warning.includes("skipped scanned pages"))).toBe(
        true
      );
      const sources = await rag.search("第一页", { topK: 3 });
      expect(sources.length).toBeGreaterThan(0);
    } finally {
      await rag.close();
    }
  });
});