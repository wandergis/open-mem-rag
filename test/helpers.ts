import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockChatModel } from "../src/core/chat-model.js";
import { HashEmbedder } from "../src/core/embedder.js";
import { silentLogger } from "../src/core/logger.js";
import { createRagModule } from "../src/core/rag.js";
import type {
  PdfClassification,
  PdfExtraction,
  PdfInspector,
  PdfPageMarkdown,
  RagModule,
  RagModuleOptions
} from "../src/core/types.js";

export function loadFixture(name: string): Buffer {
  return readFileSync(join(process.cwd(), "test", "fixtures", name));
}

export function tempDbPath(name: string): string {
  const directory = mkdtempSync(join(tmpdir(), "open-mem-rag-"));
  return join(directory, `${name}.db`);
}

export function createTestRag(overrides: Partial<RagModuleOptions> = {}): RagModule {
  return createRagModule({
    dbPath: ":memory:",
    embedder: new HashEmbedder(1024),
    chatModel: new MockChatModel(),
    pdfInspector: null,
    memory: true,
    memoryBackend: "lightweight",
    autoRemember: true,
    logger: silentLogger,
    retrieval: { topK: 6, maxDistance: 0.9 },
    queryRewrite: { mode: "off" },
    ...overrides
  });
}

export class MockPdfInspector implements PdfInspector {
  readonly pages: PdfPageMarkdown[];

  constructor(pages: PdfPageMarkdown[]) {
    this.pages = pages;
  }

  async classify(): Promise<PdfClassification> {
    const pagesNeedingOcr = this.pages.filter((page) => page.needsOcr).map((page) => page.pageNo);
    return {
      pdfType: pagesNeedingOcr.length > 0 ? "Mixed" : "TextBased",
      pageCount: this.pages.length,
      pagesNeedingOcr,
      confidence: 1
    };
  }

  async extractPagesMarkdown(): Promise<PdfExtraction> {
    return {
      pages: this.pages,
      pagesNeedingOcr: this.pages.filter((page) => page.needsOcr).map((page) => page.pageNo),
      pagesWithTables: [],
      isComplex: false
    };
  }
}