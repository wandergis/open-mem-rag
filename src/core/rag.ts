import { chat } from "./chat.js";
import { chunkMarkdown, resolveChunkOptions } from "./chunker.js";
import { BrainDatabase } from "./db.js";
import { RagError } from "./errors.js";
import { sha256 } from "./hash.js";
import { ingestDocument } from "./ingest.js";
import { normalizeMarkdown } from "./normalize.js";
import { consoleLogger, type Logger } from "./logger.js";
import { createMem0MemoryStore } from "./mem0.js";
import { MemoryStore } from "./memory.js";
import { createOcrProvider } from "./ocr.js";
import { createPdfInspector } from "./pdf.js";
import { Retriever } from "./retriever.js";
import { LlmQueryRewriter, resolveQueryRewrite } from "./rewrite.js";
import { JiebaTokenizer, type ChineseTokenizer } from "./tokenizer.js";
import { normalizeWikiKey, parseWikiNote, WikiService } from "./wiki.js";
import { WikiCompiler, wikiFilename } from "./wiki-compiler.js";
import type {
  ChatBehaviorOptions,
  ChatInput,
  ChatModel,
  Embedder,
  IngestInput,
  IngestResult,
  MemoryBackend,
  RagModule,
  RagModuleOptions,
  RetrievalOptions,
  SearchOptions,
  Source,
  WikiCompileDraft
} from "./types.js";

const DEFAULT_RETRIEVAL: RetrievalOptions = {
  topK: 6,
  maxDistance: 0.8,
  hybrid: true,
  candidateMultiplier: 4,
  rrfK: 60
};

const DEFAULT_CHAT: ChatBehaviorOptions = {
  maxHistoryMessages: 12,
  maxHistoryChars: 6000,
  maxContextChars: 12000,
  maxSources: 6,
  maxMemories: 5,
  temperature: 0.2,
  maxTokens: 1024,
  strictGrounding: true
};

export function createRagModule(options: RagModuleOptions): RagModule {
  if (!options.dbPath?.trim()) {
    throw new Error("dbPath is required");
  }
  if (!options.embedder) {
    throw new Error("embedder is required; pass OllamaEmbedder or HashEmbedder");
  }
  if (!options.chatModel) {
    throw new Error("chatModel is required; pass OllamaChatModel or MockChatModel");
  }

  const logger: Logger = options.logger ?? consoleLogger;
  const embedder: Embedder = options.embedder;
  const chatModel: ChatModel = options.chatModel;
  const retrieval = resolveRetrieval(options.retrieval);
  const chatOptions = resolveChat(options.chat);
  const queryRewrite = resolveQueryRewrite(options.queryRewrite);
  const chunking = resolveChunkOptions(options.chunking);
  const onScannedPages = options.onScannedPages ?? "reject";
  if (onScannedPages !== "reject" && onScannedPages !== "skip" && onScannedPages !== "ocr") {
    throw new Error('onScannedPages must be "reject", "skip", or "ocr"');
  }

  const pdfInspector =
    options.pdfInspector === null
      ? null
      : (options.pdfInspector ?? createPdfInspector(logger));

  const maxUploadBytes = options.maxUploadBytes ?? 50 * 1024 * 1024;
  const maxPdfPages = options.maxPdfPages ?? 300;
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes < 1) {
    throw new Error("maxUploadBytes must be a positive integer");
  }
  if (!Number.isInteger(maxPdfPages) || maxPdfPages < 1) {
    throw new Error("maxPdfPages must be a positive integer");
  }

  const db = new BrainDatabase(options.dbPath, embedder.dimensions);
  const wiki = new WikiService(db);
  const wikiCompiler = new WikiCompiler(db, chatModel, logger);
  const tokenizer: ChineseTokenizer = options.tokenizer ?? new JiebaTokenizer();
  const retriever = new Retriever(db, embedder, tokenizer, retrieval);
  const queryRewriter =
    options.queryRewriter ??
    (queryRewrite.mode === "off"
      ? null
      : new LlmQueryRewriter(chatModel, queryRewrite, logger));
  const memory = resolveMemoryBackend(options, db, embedder, retrieval, logger);
  const memoryEnabled = options.memory ?? true;
  const autoRemember = options.autoRemember ?? true;
  const ocrProvider =
    options.ocrProvider ??
    (options.ocr ? createOcrProvider(options.ocr) : null);
  const routeComplexPages = options.ocr?.routeComplexPages ?? false;
  const ocrAllPages = options.ocrAllPages ?? false;
  if (ocrAllPages && onScannedPages !== "ocr") {
    throw new Error('ocrAllPages requires onScannedPages to be "ocr"');
  }

  const backfilled = db.backfillFts((text) => tokenizer.tokenize(text).join(" "));
  if (backfilled > 0) {
    logger.info("backfilled FTS index", { chunks: backfilled });
  }

  const ingestDeps = {
    db,
    embedder,
    tokenizer,
    pdfInspector,
    pdfParser: options.pdfParser ?? null,
    ocrProvider,
    routeComplexPages,
    ocrAllPages,
    logger,
    onScannedPages,
    maxUploadBytes,
    maxPdfPages,
    chunking
  };

  return {
    async ingest(input: IngestInput): Promise<IngestResult> {
      return ingestDocument(ingestDeps, input);
    },

    async search(query: string, searchOptions?: SearchOptions): Promise<Source[]> {
      return retriever.search(query, searchOptions);
    },

    chat(input: ChatInput) {
      return chat(
        {
          db,
          retriever,
          memory: memoryEnabled ? memory : null,
          chatModel,
          queryRewriter,
          options: chatOptions,
          autoRemember: memoryEnabled && autoRemember,
          logger
        },
        input
      );
    },

    async remember(input: { userId: string; text: string }) {
      return memory.remember(input.userId, input.text);
    },

    async recall(input: { userId: string; query: string; topK?: number }) {
      return memory.recall(input.userId, input.query, input.topK ?? chatOptions.maxMemories);
    },

    async listMemories(input: { userId: string; topK?: number }) {
      return memory.list(input.userId, input.topK);
    },

    async forget(input: { userId: string; memoryId?: string | number }) {
      return memory.forget(input.userId, input.memoryId);
    },

    async listDocuments() {
      return db.listDocuments();
    },

    async listWikiNotes() {
      return wiki.list();
    },

    async getWikiNote(docId: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      return wiki.get(docId);
    },

    async wikiGraph() {
      return wiki.graph();
    },

    async createWikiNote(title: string) {
      const cleanTitle = title.trim().replace(/\s+/g, " ");
      if (cleanTitle.length < 2 || cleanTitle.length > 80) {
        throw new RagError("INVALID_INPUT", "title must be between 2 and 80 characters");
      }
      const titleKey = normalizeWikiKey(cleanTitle);
      if (
        db.listWikiNotes().some((note) =>
          [note.titleKey, note.slug, ...note.aliases]
            .map(normalizeWikiKey)
            .includes(titleKey)
        )
      ) {
        throw new RagError("INVALID_INPUT", "a note with this title already exists");
      }

      const base = cleanTitle
        .replace(/[\\/:*?"<>|]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      let filename = `${base}.md`;
      let suffix = 2;
      const names = new Set(db.listDocuments().map((document) => document.name));
      while (names.has(filename)) {
        filename = `${base} ${suffix}.md`;
        suffix++;
      }

      const markdown = [
        "---",
        `title: ${JSON.stringify(cleanTitle)}`,
        'tags: ["manual"]',
        "---",
        "",
        `# ${cleanTitle}`,
        "",
        "从这里开始写。使用 `[[另一篇笔记]]` 建立双链。"
      ].join("\n");
      const result = await ingestDocument(ingestDeps, {
        filename,
        mime: "text/markdown",
        data: Buffer.from(markdown)
      });
      const note = wiki.get(result.docId);
      if (!note) throw new RagError("NOT_FOUND", "wiki note not found");
      return note;
    },

    async listWikiRevisions(docId: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      return db.listWikiRevisions(docId);
    },

    async getWikiRevision(docId: string, revisionId: number) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      return db.getWikiRevision(docId, revisionId);
    },

    async updateWikiNote(docId: string, markdown: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      if (!markdown?.trim()) throw new RagError("INVALID_INPUT", "markdown is required");
      if (markdown.length > 100_000) {
        throw new RagError("INVALID_INPUT", "markdown is too large");
      }
      const document = db.getDocById(docId);
      if (!document) throw new RagError("NOT_FOUND", "document not found");
      if (!db.getWikiNote(docId)) throw new RagError("NOT_FOUND", "wiki note not found");
      const previous = wiki.get(docId);

      const parsed = parseWikiNote(docId, document.name, markdown);
      if (previous) {
        const aliases = new Set(parsed.note.aliases.map(normalizeWikiKey));
        for (const candidate of [
          ...previous.aliases,
          previous.title,
          previous.slug
        ]) {
          const key = normalizeWikiKey(candidate);
          if (!key || key === parsed.note.titleKey || aliases.has(key)) continue;
          aliases.add(key);
          parsed.note.aliases.push(candidate);
        }
      }
      const body = normalizeMarkdown(parsed.note.body);
      if (!body.trim()) throw new RagError("EMPTY_DOCUMENT", "wiki note is empty");
      const chunks = chunkMarkdown(document.name, body, resolveChunkOptions(chunking));
      if (chunks.length === 0) {
        throw new RagError("EMPTY_DOCUMENT", "wiki note produced no chunks");
      }

      let vectors: Float32Array[];
      try {
        vectors = await embedder.embedBatch(chunks.map((chunk) => chunk.embedText));
      } catch (error) {
        throw new RagError(
          "EMBEDDING_FAILED",
          error instanceof Error ? error.message : String(error)
        );
      }
      if (vectors.length !== chunks.length) {
        throw new RagError("EMBEDDING_FAILED", "embedder returned a mismatched number of vectors");
      }

      const chunkInserts = chunks.map((chunk) => ({
        docId,
        pageNo: chunk.pageNo,
        chunkIndex: chunk.index,
        headingPath: chunk.headingPath,
        text: chunk.text,
        embedText: chunk.embedText,
        hash: sha256(chunk.text),
        tokenCount: Math.ceil(chunk.text.length / 1.5)
      }));
      const ftsTexts = chunks.map((chunk) =>
        tokenizer
          .tokenize([chunk.headingPath ?? "", chunk.text].filter(Boolean).join("\n"))
          .join(" ")
      );

      try {
        if (previous) db.addWikiRevision(docId, previous.title, previous.markdown);
        db.replaceDocument(
          docId,
          {
            size: Buffer.byteLength(markdown),
            hash: sha256(Buffer.from(markdown)),
            pageCount: document.page_count
          },
          chunkInserts,
          vectors,
          ftsTexts
        );
      } catch (error) {
        throw new RagError(
          "INVALID_INPUT",
          error instanceof Error ? error.message : String(error)
        );
      }

      db.upsertWikiNote(parsed.note, parsed.links);
      db.upsertSourceNote({
        docId,
        markdown,
        parser: "manual",
        pageCount: document.page_count
      });
      const updated = wiki.get(docId);
      if (!updated) throw new RagError("NOT_FOUND", "wiki note not found");
      return updated;
    },

    async listSourceNotes() {
      return db
        .listSourceNotes()
        .filter((note) => !note.name.startsWith("Wiki · "));
    },

    async getSourceNote(docId: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      const note = db.getSourceNote(docId);
      return note ? { ...note, chars: note.markdown.length } : null;
    },

    async previewWiki(topic: string, sourceDocIds?: string[]) {
      const generated = await wikiCompiler.generate(topic, sourceDocIds);
      return {
        title: generated.title,
        markdown: generated.markdown,
        sources: generated.sources
      };
    },

    async compileWiki(draft: WikiCompileDraft) {
      if (!draft.title?.trim() || !draft.markdown?.trim()) {
        throw new RagError("INVALID_INPUT", "title and markdown are required");
      }
      if (draft.markdown.length > 100_000) {
        throw new RagError("INVALID_INPUT", "markdown is too large");
      }
      const filename = wikiFilename(draft.title);
      const existing = db
        .listDocuments()
        .find((document) => document.name === filename);
      if (existing) db.deleteDocument(existing.id);

      const result = await ingestDocument(ingestDeps, {
        filename,
        mime: "text/markdown",
        data: Buffer.from(draft.markdown)
      });
      return {
        docId: result.docId,
        title: draft.title,
        chunks: result.chunks,
        sources: draft.sources,
        note: wiki.get(result.docId)
      };
    },

    async deleteDocument(docId: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      return db.deleteDocument(docId);
    },

    async close() {
      await memory.close?.();
      db.close();
    }
  };
}

function resolveMemoryBackend(
  options: RagModuleOptions,
  db: BrainDatabase,
  embedder: Embedder,
  retrieval: RetrievalOptions,
  logger: Logger
): MemoryBackend {
  if (options.memoryStore) return options.memoryStore;

  const backend = options.memoryBackend ?? "mem0";
  if (backend !== "mem0" && backend !== "lightweight") {
    throw new Error('memoryBackend must be "mem0" or "lightweight"');
  }

  if (backend === "lightweight") {
    return new MemoryStore(db, embedder, { maxDistance: retrieval.maxDistance });
  }

  const mem0DbPath =
    options.mem0?.dbPath ??
    (options.dbPath === ":memory:" ? ":memory:" : `${options.dbPath}.mem0.db`);

  logger.info("using mem0 OSS memory backend", { dbPath: mem0DbPath });
  return createMem0MemoryStore({
    dbPath: mem0DbPath,
    dimensions: options.mem0?.dimensions ?? embedder.dimensions,
    baseUrl: options.mem0?.baseUrl,
    apiKey: options.mem0?.apiKey,
    embedBaseUrl: options.mem0?.embedBaseUrl,
    embedApiKey: options.mem0?.embedApiKey,
    llmBaseUrl: options.mem0?.llmBaseUrl,
    llmApiKey: options.mem0?.llmApiKey,
    embedModel: options.mem0?.embedModel,
    chatModel: options.mem0?.chatModel,
    infer: options.mem0?.infer,
    history: options.mem0?.history,
    threshold: options.mem0?.threshold,
    customInstructions: options.mem0?.customInstructions
  });
}

function resolveRetrieval(options?: Partial<RetrievalOptions>): RetrievalOptions {
  const resolved = { ...DEFAULT_RETRIEVAL, ...options };
  if (!Number.isInteger(resolved.topK) || resolved.topK < 1 || resolved.topK > 50) {
    throw new Error("retrieval.topK must be an integer between 1 and 50");
  }
  if (
    typeof resolved.maxDistance !== "number" ||
    Number.isNaN(resolved.maxDistance) ||
    resolved.maxDistance < 0 ||
    resolved.maxDistance > 2
  ) {
    throw new Error("retrieval.maxDistance must be between 0 and 2");
  }
  if (!Number.isInteger(resolved.candidateMultiplier) || resolved.candidateMultiplier < 1) {
    throw new Error("retrieval.candidateMultiplier must be a positive integer");
  }
  if (!Number.isInteger(resolved.rrfK) || resolved.rrfK < 1) {
    throw new Error("retrieval.rrfK must be a positive integer");
  }
  return resolved;
}

function resolveChat(options?: Partial<ChatBehaviorOptions>): ChatBehaviorOptions {
  const resolved = { ...DEFAULT_CHAT, ...options };
  for (const key of [
    "maxHistoryMessages",
    "maxHistoryChars",
    "maxContextChars",
    "maxSources",
    "maxMemories",
    "maxTokens"
  ] as const) {
    if (!Number.isInteger(resolved[key]) || resolved[key] < 1) {
      throw new Error(`chat.${key} must be a positive integer`);
    }
  }
  if (
    typeof resolved.temperature !== "number" ||
    Number.isNaN(resolved.temperature) ||
    resolved.temperature < 0 ||
    resolved.temperature > 2
  ) {
    throw new Error("chat.temperature must be between 0 and 2");
  }
  return resolved;
}