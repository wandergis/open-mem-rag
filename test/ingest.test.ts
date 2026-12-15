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

  it("ingests Markdown and plain text without a converter", async () => {
    const rag = createTestRag();
    try {
      const markdown = await rag.ingest({
        filename: "refund.md",
        mime: "text/markdown",
        data: Buffer.from("# 退款政策\n\n签收后 7 天内可以申请无理由退款。", "utf8")
      });
      const text = await rag.ingest({
        filename: "logistics.txt",
        mime: "text/plain",
        data: Buffer.from("物流时效\n\n华东地区 1 到 2 个工作日送达。", "utf8")
      });

      expect(markdown.chunks).toBeGreaterThan(0);
      expect(text.chunks).toBeGreaterThan(0);

      const refund = await rag.search("退款政策", { topK: 3 });
      expect(refund.some((source) => source.docName === "refund.md")).toBe(true);
      const logistics = await rag.search("物流时效", { topK: 3 });
      expect(logistics.some((source) => source.docName === "logistics.txt")).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("decodes UTF-16LE text with a BOM", async () => {
    const rag = createTestRag();
    try {
      const result = await rag.ingest({
        filename: "notes.txt",
        mime: "text/plain",
        data: Buffer.from("\uFEFF售后说明\n\n返修需要先寄回设备。", "utf16le")
      });
      expect(result.chunks).toBeGreaterThan(0);
      const sources = await rag.search("返修", { topK: 3 });
      expect(sources.some((source) => source.text.includes("寄回设备"))).toBe(true);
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

  it("sniffs PDF content even when the filename says text", async () => {
    const rag = createTestRag();
    try {
      const result = await rag.ingest({
        filename: "manual.txt",
        mime: "text/plain",
        data: loadFixture("text-zh.pdf")
      });

      expect(result.chunks).toBeGreaterThan(0);
      const sources = await rag.search("退款政策", { topK: 3 });
      expect(
        sources.some((source) => source.docName === "manual.txt")
      ).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("rejects text renamed as PDF and binaries renamed as text", async () => {
    const rag = createTestRag();
    try {
      await expect(
        rag.ingest({
          filename: "notes.pdf",
          mime: "application/pdf",
          data: Buffer.from("# 这不是 PDF\n\n只是 Markdown 文本。")
        })
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });

      await expect(
        rag.ingest({
          filename: "archive.txt",
          mime: "text/plain",
          data: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), Buffer.alloc(64)])
        })
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    } finally {
      await rag.close();
    }
  });

  it("rejects unsupported and oversized files", async () => {
    const rag = createTestRag({ maxUploadBytes: 10 });
    try {
      await expect(
        rag.ingest({ filename: "note.xyz", data: Buffer.from("hello") })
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