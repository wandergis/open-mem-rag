import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OpenDataLoaderParser } from "../src/adapters/opendataloader.js";

const plainPdf = Buffer.from("%PDF-1.4\n% fake test pdf\n");
const skiaPdf = Buffer.from("%PDF-1.4\n/Producer (Skia/PDF m158)\n% fake test pdf\n");

describe("OpenDataLoader parser", () => {
  it("disables images, keeps line breaks, and post-processes Markdown", async () => {
    let received: Record<string, unknown> = {};
    const parser = new OpenDataLoaderParser({
      tableMethod: "cluster",
      useStructTree: true,
      convert: async (_input, options) => {
        received = options;
        const outputDir = String(options.outputDir);
        await writeFile(
          join(outputDir, "input.md"),
          [
            "<!-- page:1 -->",
            "#### 小标题",
            "第一行",
            "第二行，这是一段足够长的正文内容，用于通过低文本页阈值检查。",
            "",
            "<!-- page:2 -->",
            ""
          ].join("\n")
        );
        await writeFile(
          join(outputDir, "input.json"),
          JSON.stringify({
            "number of pages": 2,
            kids: [
              { type: "table", "page number": 1 },
              { type: "formula", "page number": 2 }
            ]
          })
        );
      }
    });

    const result = await parser.parse({
      data: plainPdf,
      filename: "manual.pdf",
      maxPages: 10
    });

    expect(received.imageOutput).toBe("off");
    expect(received.keepLineBreaks).toBe(true);
    expect(received.tableMethod).toBe("cluster");
    expect(received.useStructTree).toBe(true);
    expect(received.markdownPageSeparator).toContain("page:%page-number%");
    expect(result.pageCount).toBe(2);
    expect(result.pagesNeedingOcr).toEqual([2]);
    expect(result.pageSignals).toEqual([
      expect.objectContaining({ pageNo: 1, needsOcr: false, hasTable: true }),
      expect.objectContaining({ pageNo: 2, needsOcr: true, hasFormula: true })
    ]);
    expect(result.markdown).toContain("**小标题**");
    expect(result.markdown).toContain("第一行第二行");
    expect(result.markdown).not.toContain("####");
  });

  it("uses PDFium text for Skia/PDF files", async () => {
    const parser = new OpenDataLoaderParser({
      convert: async () => {
        throw new Error("OpenDataLoader should not be called for Skia fallback");
      },
      extractText: async () => ({
        pageCount: 1,
        pages: [{ pageNo: 1, text: "员工手册\n一、退款政策" }]
      })
    });

    const result = await parser.parse({
      data: skiaPdf,
      filename: "chrome.pdf",
      maxPages: 10
    });

    expect(result.pageCount).toBe(1);
    expect(result.markdown).toContain("员工手册一、退款政策");
    expect(result.warnings?.[0]).toContain("PDFium");
  });

  it("rejects documents beyond maxPages", async () => {
    const parser = new OpenDataLoaderParser({
      convert: async (_input, options) => {
        const outputDir = String(options.outputDir);
        await writeFile(join(outputDir, "input.md"), "<!-- page:1 -->\n内容");
        await writeFile(
          join(outputDir, "input.json"),
          JSON.stringify({ "number of pages": 5 })
        );
      }
    });

    await expect(
      parser.parse({ data: plainPdf, filename: "long.pdf", maxPages: 2 })
    ).rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
  });

  it("marks every page for OCR when no text is produced", async () => {
    const parser = new OpenDataLoaderParser({
      convert: async (_input, options) => {
        const outputDir = String(options.outputDir);
        await writeFile(join(outputDir, "input.md"), "");
        await writeFile(
          join(outputDir, "input.json"),
          JSON.stringify({ "number of pages": 2 })
        );
      }
    });

    const result = await parser.parse({
      data: plainPdf,
      filename: "scan.pdf",
      maxPages: 10
    });

    expect(result.markdown).toBe("");
    expect(result.pageCount).toBe(2);
    expect(result.pagesNeedingOcr).toEqual([1, 2]);
  });
});