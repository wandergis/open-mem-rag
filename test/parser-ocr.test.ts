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

const complexParser: PdfParser = {
  name: "fake-complex-parser",
  async parse() {
    return {
      markdown: "<!-- page:1 -->\n这一页有文本层，但包含复杂表格。",
      pageCount: 1,
      pages: [
        {
          pageNo: 1,
          markdown: "这一页有文本层，但包含复杂表格。"
        }
      ],
      pagesNeedingOcr: [],
      pageSignals: [
        { pageNo: 1, needsOcr: false, hasTable: true, textQuality: "good" }
      ]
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

  it("routes complex text pages to OCR only when routeComplexPages=true", async () => {
    const withoutRouting = new FakeOcrProvider();
    const ragWithout = createTestRag({
      pdfParser: complexParser,
      onScannedPages: "ocr",
      ocrProvider: withoutRouting
    });
    try {
      await ingestWith(ragWithout);
      expect(withoutRouting.requests).toHaveLength(0);
    } finally {
      await ragWithout.close();
    }

    const ocr = new FakeOcrProvider();
    const rag = createTestRag({
      pdfParser: complexParser,
      onScannedPages: "ocr",
      ocrProvider: ocr,
      ocr: { routeComplexPages: true }
    });
    try {
      const result = await ingestWith(rag);

      expect(ocr.requests[0]?.pages).toEqual([1]);
      expect(ocr.requests[0]?.signals?.[0]).toMatchObject({
        pageNo: 1,
        needsOcr: false,
        hasTable: true,
        textQuality: "good"
      });
      expect(result.skippedPages).toEqual([]);
      const sources = await rag.search("OCR 识别内容 1", { topK: 3 });
      expect(sources.length).toBeGreaterThan(0);
    } finally {
      await rag.close();
    }
  });
});