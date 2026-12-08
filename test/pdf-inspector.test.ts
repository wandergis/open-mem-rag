import { describe, expect, it } from "vitest";
import { createPdfInspector } from "../src/core/pdf.js";
import { silentLogger } from "../src/core/logger.js";
import { loadFixture } from "./helpers.js";

const inspector = createPdfInspector(silentLogger);
const suite = inspector ? describe : describe.skip;

suite("pdf-inspector (platform-dependent)", () => {
  it("classifies and extracts a Chinese text PDF", async () => {
    const buffer = loadFixture("text-zh.pdf");
    const classification = await inspector!.classify(buffer);

    expect(classification.pdfType).toBe("TextBased");
    expect(classification.pageCount).toBe(1);
    expect(classification.pagesNeedingOcr).toEqual([]);

    const extraction = await inspector!.extractPagesMarkdown(buffer);
    expect(extraction.pages).toHaveLength(1);
    expect(extraction.pages[0]?.needsOcr).toBe(false);
    expect(extraction.pages[0]?.pageNo).toBe(1);
    expect(extraction.pages[0]?.markdown).toContain("退款");
  });
});