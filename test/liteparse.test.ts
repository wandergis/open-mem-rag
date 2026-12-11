import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LiteParseParser, parseLiteParseJson } from "../src/adapters/liteparse.js";
import type { PdfParser } from "../src/core/types.js";
import { createTestRag, loadFixture } from "./helpers.js";

describe("LiteParse parser", () => {
  it("maps CLI JSON pages to page-marked Markdown", () => {
    const result = parseLiteParseJson(
      JSON.stringify({
        totalPages: 2,
        pages: [
          { pageNum: 1, markdown: "# 第一页" },
          { pageNum: 2, markdown: "第二页内容" }
        ],
        pageErrors: [{ pageNum: 2, message: "low confidence" }]
      }),
      "",
      "scan.pdf"
    );

    expect(result.pageCount).toBe(2);
    expect(result.markdown).toContain("<!-- page:1 -->");
    expect(result.markdown).toContain("# 第一页");
    expect(result.markdown).toContain("<!-- page:2 -->");
    expect(result.warnings).toEqual(["page 2: low confidence"]);
  });

  it("runs the configured CLI and parses its output", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-mem-rag-liteparse-test-"));
    const bin = join(directory, "lit");
    await writeFile(
      bin,
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(
        JSON.stringify({
          totalPages: 1,
          pages: [{ pageNum: 1, markdown: "CLI 输出" }]
        })
      )});\n`
    );
    await chmod(bin, 0o755);

    try {
      const parser = new LiteParseParser({ bin, ocrBackend: "ocria-nano" });
      const result = await parser.parse({
        data: Buffer.from("%PDF-1.4 fake"),
        filename: "scan.pdf",
        maxPages: 10
      });
      expect(result.pageCount).toBe(1);
      expect(result.markdown).toContain("CLI 输出");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lets ingest use an injected PDF parser", async () => {
    const parser: PdfParser = {
      async parse({ filename }) {
        return {
          markdown: `<!-- page:1 -->\n${filename} 的退款政策：签收后 7 天内可申请。`,
          pageCount: 1,
          warnings: []
        };
      }
    };
    const rag = createTestRag({ pdfParser: parser });
    try {
      const result = await rag.ingest({
        filename: "scan.pdf",
        mime: "application/pdf",
        data: loadFixture("text-zh.pdf")
      });
      expect(result.chunks).toBeGreaterThan(0);
      const sources = await rag.search("退款政策", { topK: 3 });
      expect(sources.some((source) => source.text.includes("7 天"))).toBe(true);
    } finally {
      await rag.close();
    }
  });
});