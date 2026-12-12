import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { chunkMarkdown, resolveChunkOptions } from "../src/core/chunker.js";

interface OdlNode {
  type?: string;
  content?: unknown;
  kids?: OdlNode[];
  rows?: OdlNode[];
  cells?: OdlNode[];
  "page number"?: number;
  "bounding box"?: number[];
}

interface OdlDocument {
  kids?: OdlNode[];
}

interface Block {
  pageNo: number;
  bbox: number[];
  text: string;
  type: string;
}

interface DocumentResult {
  chunks: number;
  matched: number;
  coverage: number;
  tableChunks: number;
  tableMatched: number;
  avgBoxes: number;
}

function clean(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[#>*`|~_[\]()\-，。、；：！？（）【】《》“”‘’…—\s]/g, "")
    .toLowerCase();
}

function collectText(node: OdlNode | undefined): string {
  if (!node) return "";
  let text = "";
  if (typeof node.content === "string") text += ` ${node.content}`;
  if (Array.isArray(node.kids)) text += ` ${node.kids.map(collectText).join(" ")}`;
  if (Array.isArray(node.rows)) text += ` ${node.rows.map(collectText).join(" ")}`;
  if (Array.isArray(node.cells)) text += ` ${node.cells.map(collectText).join(" ")}`;
  return text;
}

function blocksFromJson(json: OdlDocument): Block[] {
  const blocks: Block[] = [];
  for (const kid of json.kids ?? []) {
    if (!Array.isArray(kid["bounding box"])) continue;
    if (kid.type === "image") continue;
    const text = collectText(kid).trim();
    if (!text) continue;
    blocks.push({
      pageNo: Number(kid["page number"]),
      bbox: kid["bounding box"].map(Number),
      text,
      type: String(kid.type ?? "unknown")
    });
  }
  return blocks;
}

function measureDocument(name: string, markdown: string, json: OdlDocument): DocumentResult {
  const blocks = blocksFromJson(json);
  const chunks = chunkMarkdown(name, markdown, resolveChunkOptions({}));
  const byPage = new Map<number, Block[]>();
  for (const block of blocks) {
    const list = byPage.get(block.pageNo) ?? [];
    list.push(block);
    byPage.set(block.pageNo, list);
  }

  let matched = 0;
  let tableChunks = 0;
  let tableMatched = 0;
  let boxes = 0;
  for (const chunk of chunks) {
    const pageBlocks = byPage.get(chunk.pageNo ?? 0) ?? [];
    const chunkClean = clean(chunk.text);
    const isTable = chunk.text.includes("|");
    if (isTable) tableChunks++;
    const hits = pageBlocks.filter((block) => {
      const blockClean = clean(block.text);
      if (blockClean.length < 6 || chunkClean.length < 6) return false;
      if (block.type === "table" || isTable) {
        return (
          blockClean.includes(chunkClean) ||
          chunkClean.includes(blockClean) ||
          (block.type === "table" && isTable)
        );
      }
      return chunkClean.includes(blockClean) || blockClean.includes(chunkClean);
    });
    if (hits.length > 0) {
      matched++;
      boxes += hits.length;
      if (isTable) tableMatched++;
    }
  }

  return {
    chunks: chunks.length,
    matched,
    coverage: chunks.length ? Number((matched / chunks.length).toFixed(3)) : 0,
    tableChunks,
    tableMatched,
    avgBoxes: matched ? Number((boxes / matched).toFixed(2)) : 0
  };
}

async function main(): Promise<void> {
  const root = process.argv[2];
  if (!root) {
    console.error("usage: tsx scripts/measure-bbox.ts <opendataloader-output-dir>");
    process.exitCode = 1;
    return;
  }

  const results: Record<string, DocumentResult | { error: string }> = {};
  for (const entry of await readdir(root)) {
    if (entry === "bbox-measure.json") continue;
    const fullPath = join(root, entry);
    const info = await stat(fullPath).catch(() => null);
    if (!info) continue;
    const isFlat = info.isFile() && entry.endsWith(".md");
    if (!info.isDirectory() && !isFlat) continue;
    const name = isFlat ? basename(entry, ".md") : entry;
    const markdownPath = isFlat ? fullPath : join(fullPath, `${entry}.md`);
    const jsonPath = isFlat ? join(root, `${name}.json`) : join(fullPath, `${entry}.json`);
    try {
      const [markdown, jsonRaw] = await Promise.all([
        readFile(markdownPath, "utf8"),
        readFile(jsonPath, "utf8")
      ]);
      results[name] = measureDocument(name, markdown, JSON.parse(jsonRaw) as OdlDocument);
    } catch (error) {
      results[name] = { error: error instanceof Error ? error.message : String(error) };
    }
  }

  const jsonPath = join(root, "bbox-measure.json");
  await writeFile(jsonPath, JSON.stringify(results, null, 2));
  console.table(results);
  console.log(`wrote ${jsonPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});