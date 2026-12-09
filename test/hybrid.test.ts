import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createTestRag, loadFixture, tempDbPath } from "./helpers.js";

describe("hybrid retrieval", () => {
  it("adds FTS rank metadata to keyword hits", async () => {
    const rag = createTestRag();
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const sources = await rag.search("退款政策", { topK: 4 });

      expect(sources.length).toBeGreaterThan(0);
      expect(sources.some((source) => source.retrieval?.ftsRank)).toBe(true);
      expect(sources[0]?.retrieval?.rrfScore).toBeGreaterThan(0);
    } finally {
      await rag.close();
    }
  });

  it("can fall back to vector-only retrieval", async () => {
    const rag = createTestRag({
      retrieval: { topK: 6, maxDistance: 0.9, hybrid: false }
    });
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const sources = await rag.search("退款政策", { topK: 4 });

      expect(sources.length).toBeGreaterThan(0);
      expect(sources.every((source) => source.retrieval === undefined)).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("backfills FTS for chunks created before the FTS table", async () => {
    const dbPath = tempDbPath("backfill");
    const first = createTestRag({ dbPath });
    try {
      await first.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
    } finally {
      await first.close();
    }

    const raw = new Database(dbPath);
    raw.prepare("DELETE FROM fts_chunks").run();
    raw.close();

    const second = createTestRag({ dbPath });
    try {
      const sources = await second.search("退款政策", { topK: 4 });
      expect(sources.some((source) => source.retrieval?.ftsRank)).toBe(true);
    } finally {
      await second.close();
    }
  });
});