import { describe, expect, it } from "vitest";
import { extractPdfiumText, isSkiaPdf } from "../src/core/pdfium.js";
import { loadFixture } from "./helpers.js";

describe("PDFium text fallback", () => {
  it("detects Chrome/Skia PDFs and extracts normal Chinese text", async () => {
    const data = loadFixture("text-zh.pdf");
    expect(isSkiaPdf(data)).toBe(true);

    const result = await extractPdfiumText(data);
    expect(result.pageCount).toBe(1);
    expect(result.pages[0]?.text).toContain("员工手册");

    const radicals = [...(result.pages[0]?.text ?? "")].filter((char) => {
      const code = char.codePointAt(0)!;
      return code >= 0x2e80 && code <= 0x2fdf;
    });
    expect(radicals).toHaveLength(0);
  });
});