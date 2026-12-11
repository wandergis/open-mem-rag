import type { PdfParsedPage } from "./types.js";

/** Lines that mark a structural block and must not be merged into prose. */
const BLOCK_PREFIX =
  /^(?:#{1,6}\s|!\[|\||[-*+]\s|\d+[.)]\s|>|```|<!--|<|(?:表|图)\s*\d+)/;

function isCjk(char: string | undefined): boolean {
  if (!char) return false;
  const code = char.codePointAt(0)!;
  return (
    (code >= 0x3400 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    "，。、；：！？（）【】《》“”‘’…—".includes(char)
  );
}

function visibleCharCount(text: string): number {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[#>*`|~_[\]()-]/g, "")
    .replace(/\s+/g, "").length;
}

/**
 * Join hard-wrapped PDF lines back into paragraphs.
 *
 * OpenDataLoader with `keepLineBreaks: true` and PDFium both emit one line per
 * visual line. Joining CJK pairs without a space avoids the `多货 主隔离`
 * artifacts; other pairs keep a space so English words do not run together.
 */
export function mergeCjkLines(markdown: string): string {
  const output: string[] = [];
  let buffer: string | null = null;
  let inFence = false;

  const flush = () => {
    if (buffer !== null) {
      output.push(buffer);
      buffer = null;
    }
  };

  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      flush();
      inFence = !inFence;
      output.push(line);
      continue;
    }
    if (inFence) {
      output.push(line);
      continue;
    }
    if (!trimmed) {
      flush();
      output.push("");
      continue;
    }
    if (BLOCK_PREFIX.test(trimmed) || /^<!--\s*page:/.test(trimmed)) {
      flush();
      output.push(line);
      continue;
    }
    if (buffer === null) {
      buffer = trimmed;
      continue;
    }
    const previous = buffer[buffer.length - 1];
    const next = trimmed[0];
    buffer += isCjk(previous) && isCjk(next) ? trimmed : ` ${trimmed}`;
  }

  flush();
  return output.join("\n");
}

/** Turn H4–H6 into bold body text so heading paths stay useful. */
export function demoteDeepHeadings(markdown: string, maxLevel = 3): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (line.trim().startsWith("```")) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      const match = new RegExp(`^(#{${maxLevel + 1},6})\\s+(.*)$`).exec(line);
      if (!match) return line;
      const text = match[2].trim();
      return text ? `**${text}**` : "";
    })
    .join("\n");
}

/** OpenDataLoader escapes `<br>` inside table cells as `&lt;br&gt;`. */
export function cleanTableBreaks(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) =>
      line.startsWith("|")
        ? line.replace(/&lt;br\s*\/?&gt;/gi, " ").replace(/<br\s*\/?>/gi, " ")
        : line
    )
    .join("\n");
}

/** Split page-marked Markdown into 1-indexed pages. */
export function splitMarkdownPages(markdown: string): PdfParsedPage[] {
  const marker = /^<!--\s*page:\s*(\d+)\s*-->\s*$/gm;
  const matches = [...markdown.matchAll(marker)];
  if (matches.length === 0) {
    const text = markdown.trim();
    return text ? [{ pageNo: 1, markdown: text }] : [];
  }

  const pages: PdfParsedPage[] = [];
  const preamble = markdown.slice(0, matches[0].index).trim();
  for (let index = 0; index < matches.length; index++) {
    const start = matches[index].index! + matches[index][0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index! : markdown.length;
    const pageNo = Number(matches[index][1]);
    const body = markdown.slice(start, end).trim();
    pages.push({ pageNo, markdown: body });
  }
  if (preamble && pages[0]) {
    pages[0].markdown = `${preamble}\n\n${pages[0].markdown}`.trim();
  }
  return pages;
}

/** Rebuild page-marked Markdown. Empty pages stay out of the text stream. */
export function pagesToMarkdown(pages: PdfParsedPage[]): string {
  return [...pages]
    .sort((a, b) => a.pageNo - b.pageNo)
    .filter((page) => page.markdown.trim())
    .map((page) => `<!-- page:${page.pageNo} -->\n${page.markdown.trim()}`)
    .join("\n\n");
}

/** Pages with too little visible text to be useful without OCR. */
export function findLowTextPages(
  pages: PdfParsedPage[],
  threshold = 20
): number[] {
  return pages
    .filter((page) => visibleCharCount(page.markdown) < threshold)
    .map((page) => page.pageNo)
    .sort((a, b) => a - b);
}

export interface PdfMarkdownOptions {
  mergeCjk?: boolean;
  demoteHeadings?: boolean;
  cleanTableBreaks?: boolean;
  lowTextThreshold?: number;
}

export interface PreparedPdfMarkdown {
  markdown: string;
  pages: PdfParsedPage[];
  pagesNeedingOcr: number[];
}

/** Apply the shared PDF Markdown cleanup and page-level text checks. */
export function preparePdfMarkdown(
  raw: string,
  options: PdfMarkdownOptions = {}
): PreparedPdfMarkdown {
  let markdown = raw;
  if (options.cleanTableBreaks !== false) markdown = cleanTableBreaks(markdown);
  if (options.mergeCjk !== false) markdown = mergeCjkLines(markdown);
  if (options.demoteHeadings !== false) markdown = demoteDeepHeadings(markdown);

  const pages = splitMarkdownPages(markdown);
  return {
    markdown: pagesToMarkdown(pages),
    pages,
    pagesNeedingOcr: findLowTextPages(pages, options.lowTextThreshold ?? 20)
  };
}

/** Same as `preparePdfMarkdown`, for parsers that already have page objects. */
export function preparePdfPages(
  pages: PdfParsedPage[],
  options: PdfMarkdownOptions = {}
): PreparedPdfMarkdown {
  const raw = [...pages]
    .sort((a, b) => a.pageNo - b.pageNo)
    .map((page) => `<!-- page:${page.pageNo} -->\n${page.markdown}`)
    .join("\n\n");
  return preparePdfMarkdown(raw, options);
}
