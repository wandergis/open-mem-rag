import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  ChatRole,
  DocumentInfo,
  MemoryItem,
  Source,
  SourceNoteRecord,
  WikiRevision,
  WikiRevisionSummary,
  SourceNoteSummary,
  WikiLinkRecord,
  WikiNoteRecord
} from "./types.js";

type Statement = Database.Statement<unknown[], unknown>;

export interface DocRow {
  id: string;
  name: string;
  mime: string | null;
  size: number;
  hash: string;
  page_count: number | null;
  status: string;
  created_at: string;
}

export interface SourceNoteRow {
  doc_id: string;
  doc_name: string;
  markdown: string;
  parser: string;
  page_count: number | null;
  updated_at: string;
}

function sourceNoteFromRow(row: SourceNoteRow): SourceNoteRecord {
  return {
    docId: row.doc_id,
    name: row.doc_name,
    markdown: row.markdown,
    parser: row.parser,
    pageCount: row.page_count,
    updatedAt: row.updated_at
  };
}

export interface WikiNoteRow {
  doc_id: string;
  title: string;
  title_key: string;
  slug: string;
  body: string;
  tags_json: string;
  aliases_json: string;
  frontmatter_json: string;
  updated_at: string;
}

function wikiNoteFromRow(row: WikiNoteRow): WikiNoteRecord {
  return {
    docId: row.doc_id,
    title: row.title,
    titleKey: row.title_key,
    slug: row.slug,
    body: row.body,
    tags: parseJsonArray(row.tags_json),
    aliases: parseJsonArray(row.aliases_json),
    frontmatter: parseJsonObject(row.frontmatter_json),
    updatedAt: row.updated_at
  };
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface MessageRow {
  id: number;
  role: ChatRole;
  content: string;
  created_at: string;
}

export interface ChunkInsert {
  docId: string;
  pageNo: number | null;
  chunkIndex: number;
  headingPath: string | null;
  text: string;
  embedText: string;
  hash: string;
  tokenCount: number | null;
}

export interface FtsHit {
  chunkId: number;
  docId: string;
  pageNo: number | null;
  headingPath: string | null;
  text: string;
  docName: string;
  rank: number;
}

function assertDimensions(dimensions: number): void {
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 8192) {
    throw new Error("embedding dimensions must be an integer between 1 and 8192");
  }
}

function schemaSql(dimensions: number): string {
  return `
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS docs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mime TEXT,
      size INTEGER NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      page_count INTEGER,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doc_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      page_no INTEGER,
      chunk_index INTEGER NOT NULL,
      heading_path TEXT,
      text TEXT NOT NULL,
      embed_text TEXT NOT NULL,
      hash TEXT NOT NULL,
      token_count INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc_id ON doc_chunks(doc_id);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      user_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id, id);

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, hash)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
      chunk_id INTEGER PRIMARY KEY,
      embedding FLOAT[${dimensions}] distance_metric=cosine
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS vec_memories USING vec0(
      memory_id INTEGER PRIMARY KEY,
      user_id TEXT,
      embedding FLOAT[${dimensions}] distance_metric=cosine
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
      search_text,
      tokenize = 'unicode61'
    );

    CREATE TABLE IF NOT EXISTS source_notes (
      doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
      markdown TEXT NOT NULL,
      parser TEXT NOT NULL,
      page_count INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_notes (
      doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      title_key TEXT NOT NULL,
      slug TEXT NOT NULL,
      body TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      aliases_json TEXT NOT NULL,
      frontmatter_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_notes_title_key ON wiki_notes(title_key);
    CREATE INDEX IF NOT EXISTS idx_wiki_notes_slug ON wiki_notes(slug);

    CREATE TABLE IF NOT EXISTS wiki_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      markdown TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_revisions_doc_id ON wiki_revisions(doc_id, id);

    CREATE TABLE IF NOT EXISTS wiki_links (
      source_doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
      target_key TEXT NOT NULL,
      label TEXT NOT NULL,
      PRIMARY KEY(source_doc_id, target_key)
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_links_target_key ON wiki_links(target_key);
  `;
}

function now(): string {
  return new Date().toISOString();
}

function vectorBuffer(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export class BrainDatabase {
  readonly dimensions: number;
  private readonly db: Database.Database;
  private readonly q: Record<string, Statement>;
  private closed = false;

  constructor(dbPath: string, dimensions: number) {
    assertDimensions(dimensions);
    this.dimensions = dimensions;

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(resolve(dbPath)), { recursive: true, mode: 0o700 });
    }

    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.db.loadExtension(sqliteVec.getLoadablePath());

    // Create the non-vector tables first so we can check the dimension before
    // creating vec0 tables with a fixed width.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS docs (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL,
        hash TEXT NOT NULL UNIQUE, page_count INTEGER, status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS doc_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, page_no INTEGER,
        chunk_index INTEGER NOT NULL, heading_path TEXT, text TEXT NOT NULL,
        embed_text TEXT NOT NULL, hash TEXT NOT NULL, token_count INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc_id ON doc_chunks(doc_id);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, user_id TEXT,
        role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id, id);
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, text TEXT NOT NULL,
        hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(user_id, hash)
      );
    `);

    const stored = this.db
      .prepare("SELECT value FROM meta WHERE key = 'dimensions'")
      .get() as { value?: string } | undefined;
    if (stored?.value && Number(stored.value) !== dimensions) {
      throw new Error(
        `database was created with ${stored.value}-dimensional embeddings; requested ${dimensions}. Use a new dbPath to change embedding models.`
      );
    }
    if (!stored?.value) {
      this.db
        .prepare("INSERT INTO meta(key, value) VALUES ('dimensions', ?)")
        .run(String(dimensions));
    }

    this.db.exec(schemaSql(dimensions));

    this.q = {
      insertDoc: this.db.prepare(
        `INSERT INTO docs(id, name, mime, size, hash, page_count, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?)`
      ),
      insertChunk: this.db.prepare(
        `INSERT INTO doc_chunks(doc_id, page_no, chunk_index, heading_path, text, embed_text, hash, token_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      insertChunkVector: this.db.prepare(
        "INSERT INTO vec_chunks(chunk_id, embedding) VALUES (?, ?)"
      ),
      insertFts: this.db.prepare(
        "INSERT OR REPLACE INTO fts_chunks(rowid, search_text) VALUES (?, ?)"
      ),
      deleteFts: this.db.prepare("DELETE FROM fts_chunks WHERE rowid = ?"),
      searchFts: this.db.prepare(
        `SELECT c.id AS chunk_id, c.doc_id, c.page_no, c.heading_path, c.text,
                d.name AS doc_name, bm25(fts_chunks) AS rank
         FROM fts_chunks f
         JOIN doc_chunks c ON c.id = f.rowid
         JOIN docs d ON d.id = c.doc_id
         WHERE fts_chunks MATCH ?
         ORDER BY rank
         LIMIT ?`
      ),
      chunksWithoutFts: this.db.prepare(
        `SELECT c.id, c.doc_id, c.heading_path, c.text
         FROM doc_chunks c
         WHERE NOT EXISTS (SELECT 1 FROM fts_chunks f WHERE f.rowid = c.id)
         ORDER BY c.id
         LIMIT ?`
      ),
      getDocByHash: this.db.prepare("SELECT * FROM docs WHERE hash = ?"),
      getDocById: this.db.prepare("SELECT * FROM docs WHERE id = ?"),
      countChunksByDoc: this.db.prepare("SELECT COUNT(*) AS count FROM doc_chunks WHERE doc_id = ?"),
      chunkIdsByDoc: this.db.prepare("SELECT id FROM doc_chunks WHERE doc_id = ?"),
      deleteChunkVector: this.db.prepare("DELETE FROM vec_chunks WHERE chunk_id = ?"),
      deleteChunksByDoc: this.db.prepare("DELETE FROM doc_chunks WHERE doc_id = ?"),
      deleteDoc: this.db.prepare("DELETE FROM docs WHERE id = ?"),
      updateDocContent: this.db.prepare(
        "UPDATE docs SET size = ?, hash = ?, page_count = ?, updated_at = ? WHERE id = ?"
      ),
      listDocs: this.db.prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM doc_chunks c WHERE c.doc_id = d.id) AS chunk_count
         FROM docs d ORDER BY d.created_at DESC`
      ),
      searchChunks: this.db.prepare(
        `SELECT c.id AS chunk_id, c.doc_id, c.page_no, c.heading_path, c.text, c.text AS snippet_text,
                d.name AS doc_name, v.distance
         FROM vec_chunks v
         JOIN doc_chunks c ON c.id = v.chunk_id
         JOIN docs d ON d.id = c.doc_id
         WHERE v.embedding MATCH ? AND k = ?
         ORDER BY v.distance`
      ),
      insertMessage: this.db.prepare(
        "INSERT INTO messages(session_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)"
      ),
      getMessages: this.db.prepare(
        `SELECT id, role, content, created_at FROM messages
         WHERE session_id = ? ORDER BY id DESC LIMIT ?`
      ),
      insertMemory: this.db.prepare(
        "INSERT INTO memories(user_id, text, hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      ),
      insertMemoryVector: this.db.prepare(
        "INSERT INTO vec_memories(memory_id, user_id, embedding) VALUES (?, ?, ?)"
      ),
      getMemoryByHash: this.db.prepare(
        "SELECT id, text, created_at FROM memories WHERE user_id = ? AND hash = ?"
      ),
      deleteMemoryVector: this.db.prepare("DELETE FROM vec_memories WHERE memory_id = ?"),
      deleteMemory: this.db.prepare("DELETE FROM memories WHERE id = ? AND user_id = ?"),
      deleteUserMemories: this.db.prepare("DELETE FROM memories WHERE user_id = ?"),
      memoryIdsByUser: this.db.prepare("SELECT id FROM memories WHERE user_id = ?"),
      listMemories: this.db.prepare(
        "SELECT id, text, created_at FROM memories WHERE user_id = ? ORDER BY id DESC LIMIT ?"
      ),
      searchMemories: this.db.prepare(
        `SELECT m.id, m.text, m.created_at, v.distance
         FROM vec_memories v
         JOIN memories m ON m.id = v.memory_id
         WHERE v.embedding MATCH ? AND k = ? AND v.user_id = ?
         ORDER BY v.distance`
      ),
      upsertSourceNote: this.db.prepare(
        `INSERT INTO source_notes(doc_id, markdown, parser, page_count, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(doc_id) DO UPDATE SET
           markdown = excluded.markdown,
           parser = excluded.parser,
           page_count = excluded.page_count,
           updated_at = excluded.updated_at`
      ),
      getSourceNote: this.db.prepare(
        `SELECT s.*, d.name AS doc_name FROM source_notes s
         JOIN docs d ON d.id = s.doc_id WHERE s.doc_id = ?`
      ),
      listSourceNotes: this.db.prepare(
        `SELECT s.*, d.name AS doc_name FROM source_notes s
         JOIN docs d ON d.id = s.doc_id ORDER BY d.name COLLATE NOCASE ASC`
      ),
      upsertWikiNote: this.db.prepare(
        `INSERT INTO wiki_notes(doc_id, title, title_key, slug, body, tags_json, aliases_json, frontmatter_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(doc_id) DO UPDATE SET
           title = excluded.title,
           title_key = excluded.title_key,
           slug = excluded.slug,
           body = excluded.body,
           tags_json = excluded.tags_json,
           aliases_json = excluded.aliases_json,
           frontmatter_json = excluded.frontmatter_json,
           updated_at = excluded.updated_at`
      ),
      deleteWikiLinks: this.db.prepare("DELETE FROM wiki_links WHERE source_doc_id = ?"),
      insertWikiLink: this.db.prepare(
        "INSERT INTO wiki_links(source_doc_id, target_key, label) VALUES (?, ?, ?)"
      ),
      getWikiNote: this.db.prepare("SELECT * FROM wiki_notes WHERE doc_id = ?"),
      listWikiNotes: this.db.prepare(
        "SELECT * FROM wiki_notes ORDER BY title COLLATE NOCASE ASC"
      ),
      listWikiLinks: this.db.prepare("SELECT * FROM wiki_links"),
      insertWikiRevision: this.db.prepare(
        "INSERT INTO wiki_revisions(doc_id, title, markdown, created_at) VALUES (?, ?, ?, ?)"
      ),
      listWikiRevisions: this.db.prepare(
        "SELECT id, doc_id, title, markdown, created_at FROM wiki_revisions WHERE doc_id = ? ORDER BY id DESC"
      ),
      getWikiRevision: this.db.prepare(
        "SELECT id, doc_id, title, markdown, created_at FROM wiki_revisions WHERE doc_id = ? AND id = ?"
      ),
      pruneWikiRevisions: this.db.prepare(
        `DELETE FROM wiki_revisions
         WHERE doc_id = ? AND id NOT IN (
           SELECT id FROM wiki_revisions WHERE doc_id = ? ORDER BY id DESC LIMIT ?
         )`
      ),
      sourceChunks: this.db.prepare(
        `SELECT c.doc_id, c.text, d.name AS doc_name
         FROM doc_chunks c
         JOIN docs d ON d.id = c.doc_id
         WHERE d.name NOT LIKE ?
         ORDER BY d.created_at ASC, c.chunk_index ASC`
      )
    };
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error("database is closed");
  }

  insertDocument(doc: {
    id: string;
    name: string;
    mime: string | null;
    size: number;
    hash: string;
    pageCount: number | null;
  }, chunks: ChunkInsert[], vectors: Float32Array[], ftsTexts: string[]): number[] {
    this.ensureOpen();
    if (chunks.length !== vectors.length) {
      throw new Error("chunks and vectors must have the same length");
    }
    if (chunks.length !== ftsTexts.length) {
      throw new Error("chunks and FTS texts must have the same length");
    }

    const transaction = this.db.transaction(() => {
      const timestamp = now();
      this.q.insertDoc!.run(
        doc.id,
        doc.name,
        doc.mime,
        doc.size,
        doc.hash,
        doc.pageCount,
        timestamp,
        timestamp
      );

      const ids: number[] = [];
      for (let index = 0; index < chunks.length; index++) {
        const chunk = chunks[index]!;
        const vector = vectors[index]!;
        const result = this.q.insertChunk!.run(
          chunk.docId,
          chunk.pageNo,
          chunk.chunkIndex,
          chunk.headingPath,
          chunk.text,
          chunk.embedText,
          chunk.hash,
          chunk.tokenCount,
          timestamp
        );
        const chunkId = Number(result.lastInsertRowid);
        this.q.insertChunkVector!.run(BigInt(chunkId), vectorBuffer(vector));
        this.q.insertFts!.run(chunkId, ftsTexts[index] ?? "");
        ids.push(chunkId);
      }
      return ids;
    });

    return transaction();
  }

  replaceDocument(
    docId: string,
    doc: { size: number; hash: string; pageCount: number | null },
    chunks: ChunkInsert[],
    vectors: Float32Array[],
    ftsTexts: string[]
  ): void {
    this.ensureOpen();
    if (chunks.length !== vectors.length || chunks.length !== ftsTexts.length) {
      throw new Error("chunks, vectors and ftsTexts must have the same length");
    }

    const transaction = this.db.transaction(() => {
      const existing = this.q.chunkIdsByDoc!.all(docId) as Array<{ id: number }>;
      for (const row of existing) {
        this.q.deleteFts!.run(row.id);
        this.q.deleteChunkVector!.run(BigInt(row.id));
      }
      this.q.deleteChunksByDoc!.run(docId);

      const timestamp = now();
      const updated = this.q.updateDocContent!.run(
        doc.size,
        doc.hash,
        doc.pageCount,
        timestamp,
        docId
      );
      if (updated.changes === 0) throw new Error("document not found");

      for (let index = 0; index < chunks.length; index++) {
        const chunk = chunks[index]!;
        const result = this.q.insertChunk!.run(
          chunk.docId,
          chunk.pageNo,
          chunk.chunkIndex,
          chunk.headingPath,
          chunk.text,
          chunk.embedText,
          chunk.hash,
          chunk.tokenCount,
          timestamp
        );
        const chunkId = Number(result.lastInsertRowid);
        this.q.insertChunkVector!.run(BigInt(chunkId), vectorBuffer(vectors[index]!));
        this.q.insertFts!.run(chunkId, ftsTexts[index] ?? "");
      }
    });
    transaction();
  }

  getDocByHash(hash: string): DocRow | undefined {
    this.ensureOpen();
    return this.q.getDocByHash!.get(hash) as DocRow | undefined;
  }

  getDocById(id: string): DocRow | undefined {
    this.ensureOpen();
    return this.q.getDocById!.get(id) as DocRow | undefined;
  }

  countChunksByDoc(docId: string): number {
    this.ensureOpen();
    const row = this.q.countChunksByDoc!.get(docId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listDocuments(): DocumentInfo[] {
    this.ensureOpen();
    const rows = this.q.listDocs!.all() as Array<
      DocRow & { chunk_count: number }
    >;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      pageCount: row.page_count,
      status: row.status,
      chunkCount: Number(row.chunk_count),
      createdAt: row.created_at
    }));
  }

  upsertSourceNote(note: {
    docId: string;
    markdown: string;
    parser: string;
    pageCount: number | null;
  }): void {
    this.ensureOpen();
    this.q.upsertSourceNote!.run(
      note.docId,
      note.markdown,
      note.parser,
      note.pageCount,
      now()
    );
  }

  listSourceNoteRecords(): SourceNoteRecord[] {
    this.ensureOpen();
    return (this.q.listSourceNotes!.all() as SourceNoteRow[]).map(sourceNoteFromRow);
  }

  listSourceNotes(): SourceNoteSummary[] {
    return this.listSourceNoteRecords().map((note) => ({
      docId: note.docId,
      name: note.name,
      parser: note.parser,
      pageCount: note.pageCount,
      chars: note.markdown.length,
      updatedAt: note.updatedAt
    }));
  }

  getSourceNote(docId: string): SourceNoteRecord | null {
    this.ensureOpen();
    const row = this.q.getSourceNote!.get(docId) as SourceNoteRow | undefined;
    return row ? sourceNoteFromRow(row) : null;
  }

  upsertWikiNote(
    note: WikiNoteRecord,
    links: Array<{ targetKey: string; label: string }>
  ): void {
    this.ensureOpen();
    const transaction = this.db.transaction(() => {
      this.q.upsertWikiNote!.run(
        note.docId,
        note.title,
        note.titleKey,
        note.slug,
        note.body,
        JSON.stringify(note.tags),
        JSON.stringify(note.aliases),
        JSON.stringify(note.frontmatter),
        note.updatedAt
      );
      this.q.deleteWikiLinks!.run(note.docId);
      for (const link of links) {
        this.q.insertWikiLink!.run(note.docId, link.targetKey, link.label);
      }
    });
    transaction();
  }

  addWikiRevision(docId: string, title: string, markdown: string): void {
    this.ensureOpen();
    this.q.insertWikiRevision!.run(docId, title, markdown, now());
    this.q.pruneWikiRevisions!.run(docId, docId, 50);
  }

  listWikiRevisions(docId: string): WikiRevisionSummary[] {
    this.ensureOpen();
    return (
      this.q.listWikiRevisions!.all(docId) as Array<{
        id: number;
        doc_id: string;
        title: string;
        markdown: string;
        created_at: string;
      }>
    ).map((row) => ({
      id: Number(row.id),
      docId: row.doc_id,
      title: row.title,
      chars: row.markdown.length,
      createdAt: row.created_at
    }));
  }

  getWikiRevision(docId: string, revisionId: number): WikiRevision | null {
    this.ensureOpen();
    const row = this.q.getWikiRevision!.get(docId, revisionId) as
      | {
          id: number;
          doc_id: string;
          title: string;
          markdown: string;
          created_at: string;
        }
      | undefined;
    return row
      ? {
          id: Number(row.id),
          docId: row.doc_id,
          title: row.title,
          chars: row.markdown.length,
          createdAt: row.created_at,
          markdown: row.markdown
        }
      : null;
  }

  getWikiNote(docId: string): WikiNoteRecord | null {
    this.ensureOpen();
    const row = this.q.getWikiNote!.get(docId) as WikiNoteRow | undefined;
    return row ? wikiNoteFromRow(row) : null;
  }

  listWikiNotes(): WikiNoteRecord[] {
    this.ensureOpen();
    return (this.q.listWikiNotes!.all() as WikiNoteRow[]).map(wikiNoteFromRow);
  }

  listWikiLinks(): WikiLinkRecord[] {
    this.ensureOpen();
    return (this.q.listWikiLinks!.all() as Array<{
      source_doc_id: string;
      target_key: string;
      label: string;
    }>).map((row) => ({
      sourceDocId: row.source_doc_id,
      targetKey: row.target_key,
      label: row.label
    }));
  }

  getSourceChunks(
    maxChars = 12_000,
    excludePrefix = "Wiki · "
  ): Array<{ docId: string; docName: string; text: string }> {
    this.ensureOpen();
    const rows = this.q.sourceChunks!.all(`${excludePrefix}%`) as Array<{
      doc_id: string;
      text: string;
      doc_name: string;
    }>;
    const result: Array<{ docId: string; docName: string; text: string }> = [];
    let used = 0;
    for (const row of rows) {
      const remaining = maxChars - used;
      if (remaining <= 0) break;
      const text = row.text.slice(0, remaining);
      if (!text.trim()) continue;
      result.push({ docId: row.doc_id, docName: row.doc_name, text });
      used += text.length;
    }
    return result;
  }

  deleteDocument(docId: string): boolean {
    this.ensureOpen();
    const transaction = this.db.transaction(() => {
      const chunkRows = this.q.chunkIdsByDoc!.all(docId) as Array<{ id: number }>;
      for (const row of chunkRows) {
        this.q.deleteFts!.run(row.id);
        this.q.deleteChunkVector!.run(BigInt(row.id));
      }
      this.q.deleteChunksByDoc!.run(docId);
      const result = this.q.deleteDoc!.run(docId);
      return result.changes > 0;
    });
    return transaction();
  }

  searchChunks(query: Float32Array, topK: number, maxDistance: number): Source[] {
    this.ensureOpen();
    const rows = this.q.searchChunks!.all(vectorBuffer(query), topK) as Array<{
      chunk_id: number;
      doc_id: string;
      page_no: number | null;
      heading_path: string | null;
      text: string;
      doc_name: string;
      distance: number;
    }>;

    const sources: Source[] = [];
    for (const row of rows) {
      const distance = Number(row.distance);
      if (distance > maxDistance) continue;
      sources.push({
        index: sources.length + 1,
        chunkId: Number(row.chunk_id),
        docId: row.doc_id,
        docName: row.doc_name,
        pageNo: row.page_no === null ? null : Number(row.page_no),
        headingPath: row.heading_path,
        score: Math.max(0, Math.min(1, 1 - distance)),
        distance,
        text: row.text,
        snippet: row.text.length > 220 ? `${row.text.slice(0, 220)}…` : row.text
      });
    }
    return sources;
  }

  searchFts(query: string, limit: number): FtsHit[] {
    this.ensureOpen();
    const rows = this.q.searchFts!.all(query, limit) as Array<{
      chunk_id: number;
      doc_id: string;
      page_no: number | null;
      heading_path: string | null;
      text: string;
      doc_name: string;
      rank: number;
    }>;

    return rows.map((row) => ({
      chunkId: Number(row.chunk_id),
      docId: row.doc_id,
      pageNo: row.page_no === null ? null : Number(row.page_no),
      headingPath: row.heading_path,
      text: row.text,
      docName: row.doc_name,
      rank: Number(row.rank)
    }));
  }

  /** Index chunks that existed before FTS was added, or whose FTS row is missing. */
  backfillFts(tokenize: (text: string) => string): number {
    this.ensureOpen();
    let total = 0;

    while (true) {
      const rows = this.q.chunksWithoutFts!.all(500) as Array<{
        id: number;
        doc_id: string;
        heading_path: string | null;
        text: string;
      }>;
      if (rows.length === 0) break;

      const transaction = this.db.transaction(() => {
        for (const row of rows) {
          const source = [row.heading_path ?? "", row.text].filter(Boolean).join("\n");
          this.q.insertFts!.run(Number(row.id), tokenize(source));
        }
      });
      transaction();
      total += rows.length;
      if (rows.length < 500) break;
    }

    return total;
  }

  insertMessage(input: {
    sessionId: string;
    userId: string | null;
    role: ChatRole;
    content: string;
  }): number {
    this.ensureOpen();
    const result = this.q.insertMessage!.run(
      input.sessionId,
      input.userId,
      input.role,
      input.content,
      now()
    );
    return Number(result.lastInsertRowid);
  }

  getMessages(sessionId: string, limit: number): MessageRow[] {
    this.ensureOpen();
    const rows = this.q.getMessages!.all(sessionId, limit) as MessageRow[];
    return rows.reverse();
  }

  insertMemory(input: {
    userId: string;
    text: string;
    hash: string;
    vector: Float32Array;
  }): number {
    this.ensureOpen();
    const transaction = this.db.transaction(() => {
      const timestamp = now();
      const result = this.q.insertMemory!.run(
        input.userId,
        input.text,
        input.hash,
        timestamp,
        timestamp
      );
      const memoryId = Number(result.lastInsertRowid);
      this.q.insertMemoryVector!.run(BigInt(memoryId), input.userId, vectorBuffer(input.vector));
      return memoryId;
    });
    return transaction();
  }

  getMemoryByHash(userId: string, hash: string): { id: number; text: string; created_at: string } | undefined {
    this.ensureOpen();
    return this.q.getMemoryByHash!.get(userId, hash) as
      | { id: number; text: string; created_at: string }
      | undefined;
  }

  searchMemories(
    userId: string,
    query: Float32Array,
    topK: number,
    maxDistance: number
  ): MemoryItem[] {
    this.ensureOpen();
    const rows = this.q.searchMemories!.all(
      vectorBuffer(query),
      topK,
      userId
    ) as Array<{ id: number; text: string; created_at: string; distance: number }>;

    const memories: MemoryItem[] = [];
    for (const row of rows) {
      const distance = Number(row.distance);
      if (distance > maxDistance) continue;
      memories.push({
        id: String(row.id),
        text: row.text,
        score: Math.max(0, Math.min(1, 1 - distance)),
        distance,
        createdAt: row.created_at
      });
    }
    return memories;
  }

  listMemories(userId: string, topK = 100): MemoryItem[] {
    this.ensureOpen();
    const rows = this.q.listMemories!.all(userId, topK) as Array<{
      id: number;
      text: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: String(row.id),
      text: row.text,
      score: 0,
      distance: 0,
      createdAt: row.created_at
    }));
  }

  forget(userId: string, memoryId?: number): number {
    this.ensureOpen();
    const transaction = this.db.transaction(() => {
      let ids: number[];
      if (memoryId !== undefined) {
        const found = this.db
          .prepare("SELECT id FROM memories WHERE id = ? AND user_id = ?")
          .get(memoryId, userId) as { id: number } | undefined;
        ids = found ? [Number(found.id)] : [];
      } else {
        ids = (this.q.memoryIdsByUser!.all(userId) as Array<{ id: number }>).map((row) =>
          Number(row.id)
        );
      }

      for (const id of ids) {
        this.q.deleteMemoryVector!.run(BigInt(id));
        this.q.deleteMemory!.run(id, userId);
      }
      return ids.length;
    });
    return transaction();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.db.memory) {
        this.db.pragma("wal_checkpoint(TRUNCATE)");
      }
    } catch {
      // A checkpoint failure must not prevent closing the handle.
    }
    this.db.close();
  }
}