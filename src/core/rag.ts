import { chat } from "./chat.js";
import { resolveChunkOptions } from "./chunker.js";
import { BrainDatabase } from "./db.js";
import { RagError } from "./errors.js";
import { ingestDocument } from "./ingest.js";
import { consoleLogger, type Logger } from "./logger.js";
import { MemoryStore } from "./memory.js";
import { createPdfInspector } from "./pdf.js";
import { Retriever } from "./retriever.js";
import type {
  ChatBehaviorOptions,
  ChatInput,
  ChatModel,
  Embedder,
  IngestInput,
  IngestResult,
  RagModule,
  RagModuleOptions,
  RetrievalOptions,
  SearchOptions,
  Source
} from "./types.js";

const DEFAULT_RETRIEVAL: RetrievalOptions = {
  topK: 6,
  maxDistance: 0.8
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
  const chunking = resolveChunkOptions(options.chunking);
  const onScannedPages = options.onScannedPages ?? "reject";
  if (onScannedPages !== "reject" && onScannedPages !== "skip") {
    throw new Error('onScannedPages must be "reject" or "skip"');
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
  const retriever = new Retriever(db, embedder, retrieval);
  const memory = new MemoryStore(db, embedder, { maxDistance: retrieval.maxDistance });
  const memoryEnabled = options.memory ?? true;
  const autoRemember = options.autoRemember ?? true;

  return {
    async ingest(input: IngestInput): Promise<IngestResult> {
      return ingestDocument(
        {
          db,
          embedder,
          pdfInspector,
          logger,
          onScannedPages,
          maxUploadBytes,
          maxPdfPages,
          chunking
        },
        input
      );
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

    async forget(input: { userId: string; memoryId?: number }) {
      return memory.forget(input.userId, input.memoryId);
    },

    async listDocuments() {
      return db.listDocuments();
    },

    async deleteDocument(docId: string) {
      if (!docId?.trim()) throw new RagError("INVALID_INPUT", "docId is required");
      return db.deleteDocument(docId);
    },

    async close() {
      db.close();
    }
  };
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