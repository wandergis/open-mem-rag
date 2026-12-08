import { describe, expect, it } from "vitest";
import { chunkMarkdown, splitLongText } from "../src/core/chunker.js";
import { normalizeMarkdown } from "../src/core/normalize.js";

describe("normalizeMarkdown", () => {
  it("removes underline tags and merges split CJK headings", () => {
    const input = "一\n\n## 、退款政策\n\n<u>发票类型</u>包括普通发票。\n";
    expect(normalizeMarkdown(input)).toBe("## 一、退款政策\n\n发票类型包括普通发票。");
  });

  it("collapses excessive blank lines", () => {
    expect(normalizeMarkdown("A\n\n\n\nB")).toBe("A\n\nB");
  });

  it("drops orphan heading punctuation", () => {
    expect(normalizeMarkdown("## 、退款政策")).toBe("## 退款政策");
  });
});

describe("chunkMarkdown", () => {
  it("keeps heading breadcrumbs and page numbers", () => {
    const markdown = [
      "# 员工手册",
      "<!-- page:1 -->",
      "## 一、退款政策",
      "客户在签收后 7 天内可以申请退款。",
      "<!-- page:2 -->",
      "## 二、物流时效",
      "华东地区 1-2 天送达。"
    ].join("\n");

    const chunks = chunkMarkdown("manual.pdf", markdown, {
      maxChars: 500,
      overlapChars: 80,
      maxTableChars: 1200
    });

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.headingPath).toBe("员工手册 > 一、退款政策");
    expect(chunks[0]?.pageNo).toBe(1);
    expect(chunks[0]?.embedText).toContain("【文档：manual.pdf | 章节：员工手册 > 一、退款政策】");
    expect(chunks[1]?.pageNo).toBe(2);
  });

  it("keeps a short markdown table in one chunk", () => {
    const markdown = [
      "## 价格",
      "|商品|价格|",
      "|---|---|",
      "|标准版|199|",
      "|专业版|599|"
    ].join("\n");

    const chunks = chunkMarkdown("price.pdf", markdown);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain("|专业版|599|");
    expect(chunks[0]?.text).toContain("|商品|价格|");
  });

  it("splits long prose with overlap", () => {
    const sentence = "这是一个用于测试切片的中文句子，包含足够的长度来触发递归切分。";
    const text = Array.from({ length: 40 }, () => sentence).join("");
    const chunks = splitLongText(text, 300, 60);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
    }
    expect(chunks[1]?.includes(chunks[0]?.slice(-20) ?? "")).toBe(true);
  });

  it("does not treat hashes inside a code fence as headings", () => {
    const markdown = ["# 标题", "```bash", "# 这是注释", "echo ok", "```", "正文"].join("\n");
    const chunks = chunkMarkdown("code.md", markdown);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.headingPath).toBe("标题");
    expect(chunks[0]?.text).toContain("# 这是注释");
  });
});