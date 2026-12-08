import { describe, expect, it } from "vitest";
import { OcrRequiredError } from "../src/core/errors.js";
import { createTestRag, loadFixture, MockPdfInspector, tempDbPath } from "./helpers.js";

describe("document ingestion", () => {
  it("ingests a Chinese text PDF through the anydoc fallback", async () => {
    const rag = createTestRag();
    try {
      const result = await rag.ingest({
        filename: "text-zh.pdf",
        data: loadFixture("text-zh.pdf")
      });

      expect(result.deduped).toBe(false);
      expect(result.chunks).toBeGreaterThan(0);
      expect(result.warnings.join(" ")).toContain("anydoc PDF fallback");

      const sources = await rag.search("退款政策", { topK: 3 });
      expect(sources.length).toBeGreaterThan(0);
      expect(sources[0]?.text).toContain("退款");
      expect(sources[0]?.docName).toBe("text-zh.pdf");
    } finally {
      await rag.close();
    }
  });

  it("deduplicates the same file by content hash", async () => {
    const rag = createTestRag();
    try {
      const data = loadFixture("text-zh.pdf");
      const first = await rag.ingest({ filename: "text-zh.pdf", data });
      const second = await rag.ingest({ filename: "copy.pdf", data });

      expect(second.deduped).toBe(true);
      expect(second.docId).toBe(first.docId);
      expect(second.chunks).toBe(first.chunks);
    } finally {
      await rag.close();
    }
  });

  it("ingests a CSV through anydoc", async () => {
    const rag = createTestRag();
    try {
      const result = await rag.ingest({
        filename: "sample.csv",
        mime: "text/csv",
        data: loadFixture("sample.csv")
      });

      expect(result.chunks).toBeGreaterThan(0);
      const sources = await rag.search("专业版", { topK: 3 });
      expect(sources.some((source) => source.text.includes("专业版"))).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("rejects scanned pages with 1-indexed page numbers", async () => {
    const rag = createTestRag({
      pdfInspector: new MockPdfInspector([
        { pageNo: 1, markdown: "# 第一页\n正文", needsOcr: false },
        { pageNo: 2, markdown: "", needsOcr: true },
        { pageNo: 3, markdown: "", needsOcr: true }
      ])
    });
    try {
      await expect(
        rag.ingest({ filename: "scan.pdf", data: loadFixture("text-zh.pdf") })
      ).rejects.toMatchObject({
        code: "OCR_REQUIRED",
        pages: [2, 3]
      });
    } finally {
      await rag.close();
    }
  });

  it("can skip scanned pages and keep text pages", async () => {
    const rag = createTestRag({
      onScannedPages: "skip",
      pdfInspector: new MockPdfInspector([
        { pageNo: 1, markdown: "# 退款政策\n7 天内可退款。", needsOcr: false },
        { pageNo: 2, markdown: "", needsOcr: true }
      ])
    });
    try {
      const result = await rag.ingest({
        filename: "mixed.pdf",
        data: loadFixture("text-zh.pdf")
      });
      expect(result.skippedPages).toEqual([2]);
      expect(result.chunks).toBeGreaterThan(0);
      expect(result.warnings.join(" ")).toContain("skipped scanned pages: 2");
    } finally {
      await rag.close();
    }
  });

  it("keeps page numbers and page markers from pdf-inspector pages", async () => {
    const rag = createTestRag({
      pdfInspector: new MockPdfInspector([
        { pageNo: 1, markdown: "# 员工手册\n## 一、退款政策\n7 天内可退款。", needsOcr: false }
      ])
    });
    try {
      await rag.ingest({ filename: "manual.pdf", data: loadFixture("text-zh.pdf") });
      const sources = await rag.search("退款政策", { topK: 3 });
      expect(sources[0]?.pageNo).toBe(1);
      expect(sources[0]?.headingPath).toContain("退款政策");
    } finally {
      await rag.close();
    }
  });

  it("rejects unsupported and oversized files", async () => {
    const rag = createTestRag({ maxUploadBytes: 10 });
    try {
      await expect(
        rag.ingest({ filename: "note.txt", data: Buffer.from("hello") })
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });

      await expect(
        rag.ingest({ filename: "big.pdf", data: Buffer.alloc(20, 1) })
      ).rejects.toMatchObject({ code: "DOCUMENT_TOO_LARGE" });
    } finally {
      await rag.close();
    }
  });

  it("isolates two module instances by dbPath", async () => {
    const first = createTestRag({ dbPath: tempDbPath("first") });
    const second = createTestRag({ dbPath: tempDbPath("second") });
    try {
      await first.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const sources = await second.search("退款政策");
      expect(sources).toEqual([]);
      expect(await second.listDocuments()).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it("deletes documents and their chunks", async () => {
    const rag = createTestRag();
    try {
      const result = await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      expect(await rag.deleteDocument(result.docId)).toBe(true);
      expect(await rag.search("退款")).toEqual([]);
      expect(await rag.listDocuments()).toEqual([]);
    } finally {
      await rag.close();
    }
  });

  it("exposes OcrRequiredError with sorted pages", () => {
    const error = new OcrRequiredError([3, 1, 1]);
    expect(error.pages).toEqual([1, 3]);
  });
});