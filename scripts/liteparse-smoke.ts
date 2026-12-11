import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { LiteParseParser } from "../src/adapters/liteparse.js";

const file = process.argv[2] ?? "test/fixtures/text-zh.pdf";
const bin = process.env.LITEPARSE_BIN ?? "lit";
const backend = process.env.LITEPARSE_OCR_BACKEND === "tesseract" ? "tesseract" : "ocria-nano";

const data = await readFile(file);
const parser = new LiteParseParser({ bin, ocrBackend: backend });
const started = performance.now();
const result = await parser.parse({ data, filename: basename(file), maxPages: 300 });
const elapsed = performance.now() - started;

console.log(
  JSON.stringify(
    {
      file,
      backend,
      pages: result.pageCount,
      markdownChars: result.markdown.length,
      elapsedMs: Math.round(elapsed),
      warnings: result.warnings ?? [],
      preview: result.markdown.slice(0, 500)
    },
    null,
    2
  )
);