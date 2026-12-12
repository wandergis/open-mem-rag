import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HttpOcrProvider,
  RoutingOcrProvider
} from "../src/core/ocr.js";
import type {
  OcrPageResult,
  OcrProvider,
  OcrRequest,
  PdfInspector
} from "../src/core/types.js";
import { createTestRag, loadFixture } from "./helpers.js";

class FakeOcrProvider implements OcrProvider {
  readonly requests: OcrRequest[] = [];
  private readonly label: string;
  private readonly fail: boolean;

  constructor(label: string, options?: { fail?: boolean }) {
    this.label = label;
    this.fail = options?.fail ?? false;
  }

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    this.requests.push(request);
    if (this.fail) throw new Error(`${this.label} down`);
    return request.pages.map((pageNo) => ({
      pageNo,
      markdown: `## ${this.label} page ${pageNo}\n\nOCR 识别内容 ${pageNo}`,
      provider:
        this.label === "vl" ? "vl" : this.label === "vlm" ? "vlm" : "classic"
    }));
  }
}

class TableInspector implements PdfInspector {
  async classify() {
    return { pdfType: "TextBased", pageCount: 1, pagesNeedingOcr: [], confidence: 1 };
  }

  async extractPagesMarkdown() {
    return {
      pages: [
        {
          pageNo: 1,
          markdown: "# 原生文本\n\n这一页有文本层，但也有复杂表格。",
          needsOcr: false
        }
      ],
      pagesNeedingOcr: [],
      pagesWithTables: [1],
      isComplex: true
    };
  }
}

describe("OCR provider layer", () => {
  it("routes simple pages to classic and complex pages to VL", async () => {
    const classic = new FakeOcrProvider("classic");
    const vl = new FakeOcrProvider("vl");
    const provider = new RoutingOcrProvider({ classic, vl });

    const results = await provider.ocrPages({
      pdf: Buffer.from("pdf"),
      pages: [1, 2],
      signals: [
        { pageNo: 1, needsOcr: true, textQuality: "low" },
        { pageNo: 2, needsOcr: true, hasTable: true, textQuality: "low" }
      ]
    });

    expect(classic.requests[0]?.pages).toEqual([1]);
    expect(vl.requests[0]?.pages).toEqual([2]);
    expect(results.map((result) => result.provider)).toEqual(["classic", "vl"]);
  });

  it("falls back from classic to VL", async () => {
    const classic = new FakeOcrProvider("classic", { fail: true });
    const vl = new FakeOcrProvider("vl");
    const provider = new RoutingOcrProvider({ classic, vl, fallbackToVl: true });

    const results = await provider.ocrPages({
      pdf: Buffer.from("pdf"),
      pages: [1],
      signals: [{ pageNo: 1, needsOcr: true }]
    });

    expect(classic.requests).toHaveLength(1);
    expect(vl.requests[0]?.pages).toEqual([1]);
    expect(results[0]?.provider).toBe("vl");
  });

  it("routes complex pages to VLM when autoVlm=complex", async () => {
    const classic = new FakeOcrProvider("classic");
    const vl = new FakeOcrProvider("vl");
    const vlm = new FakeOcrProvider("vlm");
    const provider = new RoutingOcrProvider({
      classic,
      vl,
      vlm,
      vlmPolicy: "complex"
    });

    const results = await provider.ocrPages({
      pdf: Buffer.from("pdf"),
      pages: [1, 2],
      signals: [
        { pageNo: 1, needsOcr: true },
        { pageNo: 2, needsOcr: true, hasTable: true }
      ]
    });

    expect(classic.requests[0]?.pages).toEqual([1]);
    expect(vl.requests).toHaveLength(0);
    expect(vlm.requests[0]?.pages).toEqual([2]);
    expect(results.map((result) => result.provider)).toEqual(["classic", "vlm"]);
  });

  it("falls complex pages over from VL to VLM", async () => {
    const classic = new FakeOcrProvider("classic");
    const vl = new FakeOcrProvider("vl", { fail: true });
    const vlm = new FakeOcrProvider("vlm");
    const provider = new RoutingOcrProvider({ classic, vl, vlm, vlmPolicy: "fallback" });

    const results = await provider.ocrPages({
      pdf: Buffer.from("pdf"),
      pages: [2],
      signals: [{ pageNo: 2, needsOcr: true, hasTable: true }]
    });

    expect(vl.requests[0]?.pages).toEqual([2]);
    expect(vlm.requests[0]?.pages).toEqual([2]);
    expect(results[0]?.provider).toBe("vlm");
  });

  it("uses VLM when it is the only backend", async () => {
    const vlm = new FakeOcrProvider("vlm");
    const provider = new RoutingOcrProvider({ vlm });

    const results = await provider.ocrPages({
      pdf: Buffer.from("pdf"),
      pages: [1],
      signals: [{ pageNo: 1, needsOcr: true }]
    });

    expect(vlm.requests[0]?.pages).toEqual([1]);
    expect(results[0]?.provider).toBe("vlm");
  });

  it("uses OCR for scanning pages during ingest", async () => {
    const ocr = new FakeOcrProvider("classic");
    const inspector: PdfInspector = {
      async classify() {
        return { pdfType: "Mixed", pageCount: 2, pagesNeedingOcr: [2], confidence: 1 };
      },
      async extractPagesMarkdown() {
        return {
          pages: [
            { pageNo: 1, markdown: "# 文本页\n\n正常内容", needsOcr: false },
            { pageNo: 2, markdown: "", needsOcr: true }
          ],
          pagesNeedingOcr: [2],
          pagesWithTables: [],
          isComplex: false
        };
      }
    };

    const rag = createTestRag({
      pdfInspector: inspector,
      onScannedPages: "ocr",
      ocrProvider: ocr
    });
    try {
      const result = await rag.ingest({ filename: "scan.pdf", data: loadFixture("text-zh.pdf") });
      expect(result.chunks).toBeGreaterThan(0);
      expect(ocr.requests[0]?.pages).toEqual([2]);
      const sources = await rag.search("OCR 识别内容", { topK: 5 });
      expect(sources.some((source) => source.text.includes("OCR 识别内容"))).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("can route table pages through OCR even with a text layer", async () => {
    const ocr = new FakeOcrProvider("vl");
    const rag = createTestRag({
      pdfInspector: new TableInspector(),
      onScannedPages: "ocr",
      ocrProvider: ocr,
      ocr: { routeComplexPages: true }
    });
    try {
      await rag.ingest({ filename: "table.pdf", data: loadFixture("text-zh.pdf") });
      expect(ocr.requests[0]?.pages).toEqual([1]);
    } finally {
      await rag.close();
    }
  });

  it("can force OCR for every page without pdf-inspector", async () => {
    const ocr = new FakeOcrProvider("classic");
    const rag = createTestRag({
      pdfInspector: null,
      onScannedPages: "ocr",
      ocrAllPages: true,
      ocrProvider: ocr
    });
    try {
      const result = await rag.ingest({
        filename: "scanned.pdf",
        data: loadFixture("text-zh.pdf")
      });
      expect(result.pages).toBe(1);
      expect(result.warnings.join(" ")).toContain("OCR all pages");
      expect(ocr.requests[0]?.pages).toEqual([1]);
      const sources = await rag.search("OCR 识别内容", { topK: 5 });
      expect(sources.some((source) => source.text.includes("OCR 识别内容"))).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("requires a provider when forcing OCR for every page", async () => {
    const rag = createTestRag({
      pdfInspector: null,
      onScannedPages: "ocr",
      ocrAllPages: true
    });
    try {
      await expect(
        rag.ingest({ filename: "scanned.pdf", data: loadFixture("text-zh.pdf") })
      ).rejects.toMatchObject({ code: "OCR_REQUIRED" });
    } finally {
      await rag.close();
    }
  });

  it("fails clearly when OCR is required but not configured", async () => {
    const rag = createTestRag({
      pdfInspector: {
        async classify() {
          return { pdfType: "Scanned", pageCount: 1, pagesNeedingOcr: [1], confidence: 1 };
        },
        async extractPagesMarkdown() {
          return {
            pages: [{ pageNo: 1, markdown: "", needsOcr: true }],
            pagesNeedingOcr: [1],
            pagesWithTables: [],
            isComplex: false
          };
        }
      },
      onScannedPages: "ocr"
    });
    try {
      await expect(
        rag.ingest({ filename: "scan.pdf", data: loadFixture("text-zh.pdf") })
      ).rejects.toMatchObject({ code: "OCR_REQUIRED", details: { pages: [1] } });
    } finally {
      await rag.close();
    }
  });
});

describe("HTTP OCR provider", () => {
  let server: Server;
  let baseUrl: string;
  let lastBody: Record<string, unknown> | null = null;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        lastBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        const pages = lastBody.pages as number[];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            pages: pages.map((pageNo) => ({
              pageNo,
              markdown: `# OCR ${pageNo}\n\n识别结果`,
              provider: "classic"
            }))
          })
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/ocr`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  it("posts the PDF and page range and maps the response", async () => {
    const provider = new HttpOcrProvider({
      url: baseUrl,
      mode: "classic",
      timeoutMs: 5_000,
      maxPagesPerRequest: 2
    });
    const results = await provider.ocrPages({
      pdf: Buffer.from("fake pdf"),
      pages: [2, 3],
      signals: [{ pageNo: 2, needsOcr: true }]
    });

    expect(results.map((result) => result.pageNo)).toEqual([2, 3]);
    expect(lastBody?.mode).toBe("classic");
    expect(lastBody?.pages).toEqual([2, 3]);
    expect(lastBody?.pdf).toBe(Buffer.from("fake pdf").toString("base64"));
  });

  it("serializes requests when concurrency is 1", async () => {
    let active = 0;
    let maxActive = 0;
    const slowServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        active++;
        maxActive = Math.max(maxActive, active);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { pages: number[] };
        setTimeout(() => {
          active--;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              pages: body.pages.map((pageNo) => ({
                pageNo,
                markdown: `# page ${pageNo}`,
                provider: "classic"
              }))
            })
          );
        }, 80);
      });
    });
    await new Promise<void>((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
    const address = slowServer.address() as AddressInfo;
    try {
      const provider = new HttpOcrProvider({
        url: `http://127.0.0.1:${address.port}/ocr`,
        mode: "classic",
        concurrency: 1,
        timeoutMs: 5_000
      });
      await Promise.all([
        provider.ocrPages({ pdf: Buffer.from("a"), pages: [1] }),
        provider.ocrPages({ pdf: Buffer.from("b"), pages: [2] })
      ]);
      expect(maxActive).toBe(1);
    } finally {
      await new Promise<void>((resolve) => slowServer.close(() => resolve()));
    }
  });
});