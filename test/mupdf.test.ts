import { describe, expect, it } from "vitest";
import { MuPdfParser } from "../src/adapters/mupdf.js";

const pdf = Buffer.from("%PDF-1.4\n% fake test pdf\n");

describe("MuPDF parser", () => {
  it("parses page JSON, joins CJK lines, and reports empty pages", async () => {
    let receivedTables = false;
    const parser = new MuPdfParser({
      run: async ({ tables }) => {
        receivedTables = tables;
        return JSON.stringify({
          pageCount: 2,
          pages: [
            {
              pageNo: 1,
              text: "第一行\n第二行，这是一段足够长的正文内容，用于通过低文本页阈值检查。",
              tableCount: 1
            },
            { pageNo: 2, text: "" }
          ]
        });
      }
    });

    const result = await parser.parse({
      data: pdf,
      filename: "manual.pdf",
      maxPages: 10
    });

    expect(receivedTables).toBe(true);
    expect(result.pageCount).toBe(2);
    expect(result.pagesNeedingOcr).toEqual([2]);
    expect(result.pageSignals).toEqual([
      expect.objectContaining({ pageNo: 1, needsOcr: false, hasTable: true }),
      expect.objectContaining({ pageNo: 2, needsOcr: true })
    ]);
    expect(result.markdown).toContain("第一行第二行");
    expect(result.warnings?.[0]).toContain("AGPL");
  });

  it("can disable table extraction", async () => {
    let receivedTables = true;
    const parser = new MuPdfParser({
      tables: false,
      run: async ({ tables }) => {
        receivedTables = tables;
        return JSON.stringify({
          pageCount: 1,
          pages: [{ pageNo: 1, text: "内容" }]
        });
      }
    });

    await parser.parse({ data: pdf, filename: "text.pdf", maxPages: 10 });
    expect(receivedTables).toBe(false);
  });

  it("rejects documents beyond maxPages", async () => {
    const parser = new MuPdfParser({
      run: async () =>
        JSON.stringify({
          pageCount: 5,
          pages: [{ pageNo: 1, text: "内容" }]
        })
    });

    await expect(
      parser.parse({ data: pdf, filename: "long.pdf", maxPages: 2 })
    ).rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
  });

  it("marks every page for OCR when no text is produced", async () => {
    const parser = new MuPdfParser({
      run: async () =>
        JSON.stringify({
          pageCount: 2,
          pages: [
            { pageNo: 1, text: "" },
            { pageNo: 2, text: "" }
          ]
        })
    });

    const result = await parser.parse({
      data: pdf,
      filename: "scan.pdf",
      maxPages: 10
    });

    expect(result.markdown).toBe("");
    expect(result.pageCount).toBe(2);
    expect(result.pagesNeedingOcr).toEqual([1, 2]);
  });

  it("maps missing Python to OCR_FAILED", async () => {
    const parser = new MuPdfParser({
      run: async () => {
        const error = new Error("spawn python3 ENOENT") as Error & { code?: string };
        error.code = "ENOENT";
        throw error;
      }
    });

    await expect(
      parser.parse({ data: pdf, filename: "text.pdf", maxPages: 10 })
    ).rejects.toMatchObject({ code: "OCR_FAILED" });
  });

  it("maps missing PyMuPDF to OCR_FAILED", async () => {
    const parser = new MuPdfParser({
      run: async () => {
        const error = new Error("python failed") as Error & { stderr?: string };
        error.stderr = "ModuleNotFoundError: No module named 'fitz'";
        throw error;
      }
    });

    await expect(
      parser.parse({ data: pdf, filename: "text.pdf", maxPages: 10 })
    ).rejects.toMatchObject({ code: "OCR_FAILED" });
  });
});