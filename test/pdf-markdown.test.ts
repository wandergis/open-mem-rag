import { describe, expect, it } from "vitest";
import {
  cleanTableBreaks,
  demoteDeepHeadings,
  findLowTextPages,
  mergeCjkLines,
  pagesToMarkdown,
  splitMarkdownPages
} from "../src/core/pdf-markdown.js";

describe("PDF markdown post-processing", () => {
  it("joins CJK line breaks without spaces and keeps tables", () => {
    const input = [
      "# 标题",
      "第一行",
      "第二行",
      "",
      "英文 line",
      "one",
      "",
      "|a|b|",
      "|---|---|",
      "|1|2|"
    ].join("\n");

    const output = mergeCjkLines(input);

    expect(output).toContain("第一行第二行");
    expect(output).toContain("英文 line one");
    expect(output).toContain("|a|b|");
    expect(output).not.toContain("第一行\n第二行");
  });

  it("demotes H4–H6 but leaves H1–H3 and fenced code", () => {
    const input = [
      "### 保留",
      "#### 降级",
      "###### 也降级",
      "```",
      "#### 代码里不动",
      "```"
    ].join("\n");

    const output = demoteDeepHeadings(input);

    expect(output).toContain("### 保留");
    expect(output).toContain("**降级**");
    expect(output).toContain("**也降级**");
    expect(output).toContain("#### 代码里不动");
    expect(output).not.toContain("#### 降级");
  });

  it("splits page markers and reports low-text pages", () => {
    const markdown = [
      "<!-- page:1 -->",
      "第一页有足够的内容用于检索和切片，并且这一页还有更多文本来超过阈值。",
      "",
      "<!-- page:2 -->",
      "",
      "<!-- page:3 -->",
      "第三页也有足够的内容用于检索和切片，并且这一页也有更多文本。"
    ].join("\n");

    const pages = splitMarkdownPages(markdown);
    expect(pages.map((page) => page.pageNo)).toEqual([1, 2, 3]);
    expect(findLowTextPages(pages)).toEqual([2]);
    expect(pagesToMarkdown(pages)).toContain("<!-- page:1 -->");
    expect(pagesToMarkdown(pages)).not.toContain("<!-- page:2 -->");
  });

  it("cleans escaped table line breaks", () => {
    expect(cleanTableBreaks("|a&lt;br&gt;b|c<br>d|")).toBe("|a b|c d|");
  });
});