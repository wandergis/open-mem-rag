import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BrainDatabase } from "../src/core/db.js";
import { isWikiFilename, parseWikiNote } from "../src/core/wiki.js";

const dbPath = process.env.DB_PATH ?? "./data/knowledge.db";
const filesDir = process.env.FILES_DIR ?? "./data/files";
const dimensions = Number(process.env.EMBED_DIM ?? 512);
const db = new BrainDatabase(dbPath, dimensions);

let updated = 0;
let skipped = 0;
try {
  for (const document of db.listDocuments()) {
    if (!isWikiFilename(document.name)) continue;
    const path = [join(filesDir, document.id), join(filesDir, `${document.id}.pdf`)].find(
      (candidate) => existsSync(candidate)
    );
    if (!path) {
      console.log(`skip ${document.name}: original file not found`);
      skipped++;
      continue;
    }
    const markdown = await readFile(path, "utf8");
    if (!db.getSourceNote(document.id)) {
      db.upsertSourceNote({
        docId: document.id,
        markdown,
        parser: "text",
        pageCount: null
      });
    }
    const parsed = parseWikiNote(document.id, document.name, markdown);
    db.upsertWikiNote(parsed.note, parsed.links);
    console.log(`updated ${document.name} (${parsed.links.length} links)`);
    updated++;
  }
} finally {
  db.close();
}

console.log(`wiki backfill complete: ${updated} updated, ${skipped} skipped`);