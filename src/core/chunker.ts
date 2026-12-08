import type { Chunk, ChunkOptions } from "./types.js";

const DEFAULT_OPTIONS: ChunkOptions = {
  maxChars: 500,
  overlapChars: 80,
  maxTableChars: 1200
};

const SENTENCE_SEPARATORS = ["\n\n", "。", "；", "\n", "，", " "];

export function resolveChunkOptions(options?: Partial<ChunkOptions>): ChunkOptions {
  const resolved = { ...DEFAULT_OPTIONS, ...options };
  if (!Number.isInteger(resolved.maxChars) || resolved.maxChars < 100) {
    throw new Error("chunking.maxChars must be an integer >= 100");
  }
  if (
    !Number.isInteger(resolved.overlapChars) ||
    resolved.overlapChars < 0 ||
    resolved.overlapChars >= resolved.maxChars
  ) {
    throw new Error("chunking.overlapChars must be >= 0 and less than maxChars");
  }
  if (!Number.isInteger(resolved.maxTableChars) || resolved.maxTableChars < resolved.maxChars) {
    throw new Error("chunking.maxTableChars must be an integer >= maxChars");
  }
  return resolved;
}

/**
 * Split a long block on Chinese-aware boundaries, keeping a small overlap.
 * The overlap lets a sentence that straddles two chunks remain searchable.
 */
export function splitLongText(text: string, maxChars: number, overlapChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(clean.length, start + maxChars);

    if (end < clean.length) {
      const window = clean.slice(start, end);
      let cut = -1;
      for (const separator of SENTENCE_SEPARATORS) {
        const index = window.lastIndexOf(separator);
        if (index >= Math.floor(maxChars * 0.5)) {
          cut = index + separator.length;
          break;
        }
      }
      if (cut > 0) end = start + cut;
    }

    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;

    // Always move forward, even when overlapChars is close to maxChars.
    start = Math.max(start + 1, end - overlapChars);
  }

  return chunks;
}

interface Heading {
  level: number;
  text: string;
}

/**
 * Turn a Markdown document into retrieval chunks.
 *
 * - Headings maintain a breadcrumb stack.
 * - Pipe tables are kept intact up to `maxTableChars`.
 * - Long prose is split on Chinese punctuation with overlap.
 * - `<!-- page:N -->` markers set the page number of subsequent chunks.
 */
export function chunkMarkdown(
  docName: string,
  markdown: string,
  options?: Partial<ChunkOptions>
): Chunk[] {
  const resolved = resolveChunkOptions(options);
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const chunks: Chunk[] = [];

  let chunkIndex = 0;
  let pageNo: number | null = null;
  let headings: Heading[] = [];
  let prose: string[] = [];
  let table: string[] = [];
  let inFence = false;
  let fenceMarker: string | null = null;

  const currentHeadingPath = (): string | null => {
    if (headings.length === 0) return null;
    return headings.map((heading) => heading.text).join(" > ");
  };

  const breadcrumb = (): string => {
    const headingPath = currentHeadingPath();
    return headingPath ? `【文档：${docName} | 章节：${headingPath}】` : `【文档：${docName}】`;
  };

  const emit = (value: string): void => {
    const text = value.trim();
    if (!text) return;
    const headingPath = currentHeadingPath();
    chunks.push({
      index: chunkIndex++,
      text,
      embedText: `${breadcrumb()}\n${text}`,
      headingPath,
      pageNo
    });
  };

  const flushProse = (): void => {
    if (prose.length === 0) return;
    const text = prose.join("\n").trim();
    prose = [];
    if (!text) return;
    for (const part of splitLongText(text, resolved.maxChars, resolved.overlapChars)) {
      emit(part);
    }
  };

  const flushTable = (): void => {
    if (table.length === 0) return;
    const tableLines = table;
    table = [];
    if (tableLines.join("").trim().length === 0) return;

    const wholeTable = tableLines.join("\n").trim();
    if (wholeTable.length <= resolved.maxTableChars) {
      emit(wholeTable);
      return;
    }

    // Keep the header (and separator row) with every slice, and never overlap
    // table rows: duplicated rows make citations look wrong.
    const header = tableLines.slice(0, 2);
    const rows = tableLines.slice(2);
    let current = [...header];
    let size = current.join("\n").length;

    for (const row of rows) {
      if (size + row.length + 1 > resolved.maxTableChars && current.length > header.length) {
        emit(current.join("\n"));
        current = [...header];
        size = current.join("\n").length;
      }
      current.push(row);
      size += row.length + 1;
    }
    if (current.length > header.length) emit(current.join("\n"));
  };

  const flush = (): void => {
    flushProse();
    flushTable();
  };

  for (const line of lines) {
    const trimmed = line.trim();

    const pageMarker = /^<!--\s*page:\s*(\d+)\s*-->$/.exec(trimmed);
    if (pageMarker?.[1]) {
      flush();
      pageNo = Number(pageMarker[1]);
      continue;
    }

    const fence = /^(```|~~~)/.exec(trimmed);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1] ?? "```";
        prose.push(line);
        continue;
      }
      if (fenceMarker && trimmed.startsWith(fenceMarker)) {
        inFence = false;
        fenceMarker = null;
        prose.push(line);
        continue;
      }
      prose.push(line);
      continue;
    }

    if (inFence) {
      prose.push(line);
      continue;
    }

    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading?.[1] && heading[2]) {
      flush();
      const level = heading[1].length;
      const text = heading[2].trim();
      headings = headings.filter((item) => item.level < level);
      headings.push({ level, text });
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (prose.length > 0) flushProse();
      table.push(line);
      continue;
    }

    if (table.length > 0) flushTable();
    prose.push(line);

    // Avoid holding a very large paragraph in memory before splitting it.
    if (prose.join("\n").length > resolved.maxChars * 2) {
      flushProse();
    }
  }

  flush();

  return chunks;
}