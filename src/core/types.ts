import type { Logger } from "./logger.js";
import type { ChineseTokenizer } from "./tokenizer.js";

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatStreamOptions {
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  /** Forwarded to OpenAI-compatible gateways that expose a reasoning budget. */
  reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high";
}

/** Embedding provider. Implementations must return `dimensions` floats. */
export interface Embedder {
  readonly dimensions: number;
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
}

/** Streaming chat provider. */
export interface ChatModel {
  stream(messages: ChatMessage[], options?: ChatStreamOptions): AsyncIterable<string>;
}

export type QueryRewriteMode = "off" | "auto" | "always";

export type QueryRewriteReason =
  | "rewritten"
  | "skipped"
  | "unchanged"
  | "empty"
  | "timeout"
  | "error"
  | "aborted"
  | "inconsistent";

export interface QueryRewriteOptions {
  /** `auto` rewrites likely follow-up questions; `off` disables it. */
  mode?: QueryRewriteMode;
  /** Abort the rewrite and fall back to the original query after this delay. */
  timeoutMs?: number;
  /** How many recent turns to send to the rewriter. */
  maxHistoryTurns?: number;
  /** Upper bound for the rewritten query. */
  maxQueryChars?: number;
}

export interface QueryRewriteInput {
  query: string;
  history: ChatMessage[];
  signal?: AbortSignal;
}

export interface QueryRewriteResult {
  query: string;
  changed: boolean;
  reason: QueryRewriteReason;
}

/** Turns a follow-up into a standalone retrieval query. */
export interface QueryRewriter {
  rewrite(input: QueryRewriteInput): Promise<QueryRewriteResult>;
}

export interface Source {
  index: number;
  chunkId: number;
  docId: string;
  docName: string;
  pageNo: number | null;
  headingPath: string | null;
  score: number;
  distance: number;
  text: string;
  snippet: string;
  retrieval?: {
    vectorRank?: number;
    ftsRank?: number;
    vectorScore?: number;
    rrfScore: number;
  };
}

export interface MemoryItem {
  id: string;
  text: string;
  score: number;
  distance: number;
  createdAt: string;
}

/** Memory backend contract. Both the lightweight store and mem0 implement it. */
export interface MemoryBackend {
  remember(userId: string, text: string): Promise<MemoryItem>;
  recall(userId: string, query: string, topK?: number): Promise<MemoryItem[]>;
  list(userId: string, topK?: number): Promise<MemoryItem[]>;
  forget(userId: string, memoryId?: string | number): Promise<number>;
  shouldAutoRemember(text: string): boolean;
  close?(): Promise<void>;
}

export interface Mem0Options {
  /** Defaults to `${dbPath}.mem0.db`. */
  dbPath?: string;
  /** Base URL used by both embedder and LLM when the specific URLs are absent. */
  baseUrl?: string;
  apiKey?: string;
  embedBaseUrl?: string;
  embedApiKey?: string;
  llmBaseUrl?: string;
  llmApiKey?: string;
  embedModel?: string;
  chatModel?: string;
  dimensions?: number;
  /** Let mem0 extract/update facts with the LLM. */
  infer?: boolean;
  /** Persist mem0 history in the same mem0 SQLite file. */
  history?: boolean;
  /** mem0 search threshold; lower is more permissive. */
  threshold?: number;
  /** Instructions for mem0's fact extraction. */
  customInstructions?: string;
}

export interface DocumentInfo {
  id: string;
  name: string;
  mime: string | null;
  size: number;
  pageCount: number | null;
  status: string;
  chunkCount: number;
  createdAt: string;
}

export interface IngestInput {
  data: Buffer | Uint8Array;
  filename: string;
  mime?: string;
}

export interface IngestResult {
  docId: string;
  name: string;
  pages: number | null;
  chunks: number;
  warnings: string[];
  skippedPages: number[];
  deduped: boolean;
}

export interface SearchOptions {
  topK?: number;
  maxDistance?: number;
}

export interface ChatInput {
  query: string;
  sessionId?: string;
  userId?: string;
  topK?: number;
  useMemory?: boolean;
  signal?: AbortSignal;
}

export type ChatEvent =
  | {
      type: "sources";
      sources: Source[];
      memories: MemoryItem[];
      sessionId: string;
      /** Present only when the retrieval query was rewritten. */
      rewrite?: { original: string; query: string };
    }
  | { type: "token"; token: string }
  | {
      type: "done";
      sessionId: string;
      messageId: number;
      citations: { valid: number[]; invalid: number[] };
    }
  | { type: "error"; code: string; message: string };

export interface ChunkOptions {
  maxChars: number;
  overlapChars: number;
  maxTableChars: number;
}

export interface Chunk {
  index: number;
  text: string;
  embedText: string;
  headingPath: string | null;
  pageNo: number | null;
}

export interface RetrievalOptions {
  topK: number;
  maxDistance: number;
  hybrid: boolean;
  candidateMultiplier: number;
  rrfK: number;
}

export interface ChatBehaviorOptions {
  maxHistoryMessages: number;
  maxHistoryChars: number;
  maxContextChars: number;
  maxSources: number;
  maxMemories: number;
  temperature: number;
  maxTokens: number;
  strictGrounding: boolean;
}

export interface PdfClassification {
  pdfType: "TextBased" | "Scanned" | "Mixed" | "ImageBased" | string;
  pageCount: number;
  /** 1-indexed pages. */
  pagesNeedingOcr: number[];
  confidence: number;
}

export interface PdfPageMarkdown {
  /** 1-indexed page number. */
  pageNo: number;
  markdown: string;
  needsOcr: boolean;
  ocrReason?: string;
}

export interface PdfExtraction {
  pages: PdfPageMarkdown[];
  /** 1-indexed pages. */
  pagesNeedingOcr: number[];
  pagesWithTables: number[];
  isComplex: boolean;
}

export interface PdfInspector {
  classify(buffer: Buffer): Promise<PdfClassification>;
  extractPagesMarkdown(buffer: Buffer): Promise<PdfExtraction>;
}

export type OcrRoute = "classic" | "vl" | "vlm";

export interface OcrPageSignal {
  pageNo: number;
  needsOcr: boolean;
  hasTable?: boolean;
  isComplex?: boolean;
  hasFormula?: boolean;
  textQuality?: "good" | "low";
}

export interface OcrPageResult {
  pageNo: number;
  markdown: string;
  provider: OcrRoute;
  confidence?: number;
  warnings?: string[];
}

export interface OcrRequest {
  pdf: Buffer;
  pages: number[];
  signals?: OcrPageSignal[];
}

export interface OcrProvider {
  ocrPages(request: OcrRequest): Promise<OcrPageResult[]>;
}

export interface WikiNoteSummary {
  docId: string;
  title: string;
  slug: string;
  tags: string[];
  updatedAt: string;
  backlinkCount: number;
}

export interface WikiNoteLink {
  target: string;
  label: string;
  targetDocId: string | null;
}

export interface WikiNoteDetail extends WikiNoteSummary {
  body: string;
  markdown: string;
  aliases: string[];
  frontmatter: Record<string, unknown>;
  links: WikiNoteLink[];
  backlinks: WikiNoteSummary[];
}

export interface WikiGraphNode {
  id: string;
  title: string;
  slug: string;
  tags: string[];
}

export interface WikiGraphEdge {
  source: string;
  target: string;
  label?: string;
}

export interface WikiGraph {
  nodes: WikiGraphNode[];
  edges: WikiGraphEdge[];
}

export interface WikiRevisionSummary {
  id: number;
  docId: string;
  title: string;
  chars: number;
  createdAt: string;
}

export interface WikiRevision extends WikiRevisionSummary {
  markdown: string;
}

export interface SourceNoteSummary {
  docId: string;
  name: string;
  parser: string;
  pageCount: number | null;
  chars: number;
  updatedAt: string;
}

export interface SourceNote extends SourceNoteSummary {
  markdown: string;
}

export interface SourceNoteRecord {
  docId: string;
  name: string;
  markdown: string;
  parser: string;
  pageCount: number | null;
  updatedAt: string;
}

export interface WikiCompileDraft {
  title: string;
  markdown: string;
  sources: string[];
}

export interface WikiCompileResult {
  docId: string;
  title: string;
  chunks: number;
  sources: string[];
  note: WikiNoteDetail | null;
}

export interface WikiNoteRecord {
  docId: string;
  title: string;
  titleKey: string;
  slug: string;
  body: string;
  tags: string[];
  aliases: string[];
  frontmatter: Record<string, unknown>;
  updatedAt: string;
}

export interface WikiLinkRecord {
  sourceDocId: string;
  targetKey: string;
  label: string;
}

export interface PdfParseRequest {
  data: Buffer;
  filename: string;
  maxPages: number;
  signal?: AbortSignal;
}

export interface PdfParsedPage {
  pageNo: number;
  markdown: string;
}

export interface PdfParseResult {
  markdown: string;
  pageCount: number | null;
  /** Page-level Markdown used for OCR merging and page-aware post-processing. */
  pages?: PdfParsedPage[];
  /** 1-indexed pages with no usable text layer. */
  pagesNeedingOcr?: number[];
  /** Per-page layout hints from the parser, used by the OCR router. */
  pageSignals?: OcrPageSignal[];
  skippedPages?: number[];
  warnings?: string[];
}

/** Optional full-document PDF parser such as LiteParse, OpenDataLoader, or MuPDF. */
export interface PdfParser {
  /** Short parser label used in source-note metadata and /api/config. */
  readonly name?: string;
  parse(request: PdfParseRequest): Promise<PdfParseResult>;
}

export type OcrRouter = (signal: OcrPageSignal) => OcrRoute;

export interface OcrConfig {
  /** auto routes per page; classic/vl/vlm force one backend. */
  provider?: "auto" | "classic" | "vl" | "vlm" | "none";
  classicUrl?: string;
  vlUrl?: string;
  timeoutMs?: number;
  maxPagesPerRequest?: number;
  classicConcurrency?: number;
  vlConcurrency?: number;
  maxQueueSize?: number;
  fallbackToVl?: boolean;
  /** Send pages with tables/complex layout to OCR even when a text layer exists. */
  routeComplexPages?: boolean;
  /** `auto` routing preference for VLM: off, fallback after classic/VL, or complex pages first. */
  autoVlm?: "off" | "fallback" | "complex";
  headers?: Record<string, string>;
  vlm?: VlmOcrConfig;
}

export interface VlmOcrConfig {
  /** OpenAI-compatible chat completions base URL, e.g. http://127.0.0.1:3425/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Page render resolution. Default 150. */
  dpi?: number;
  /** Longest image side. Default 1800. */
  maxDimension?: number;
  /** Max output tokens per page. Default 8192. */
  maxTokens?: number;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "max";
  temperature?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  prompt?: string;
}

export interface RagModuleOptions {
  /** SQLite database file. Use `:memory:` for tests. */
  dbPath: string;
  embedder?: Embedder;
  chatModel?: ChatModel;
  /**
   * PDF inspector adapter. `undefined` loads the real package when available;
   * `null` disables it and falls back to anydoc for PDFs.
   */
  pdfInspector?: PdfInspector | null;
  onScannedPages?: "reject" | "skip" | "ocr";
  /** OCR every page and skip native PDF extraction. Requires onScannedPages="ocr". */
  ocrAllPages?: boolean;
  ocrProvider?: OcrProvider;
  /** Optional full-document PDF parser; bypasses pdf-inspector and OCR routing. */
  pdfParser?: PdfParser | null;
  ocr?: OcrConfig;
  /** Jieba tokenizer for FTS5; defaults to the built-in tokenizer. */
  tokenizer?: ChineseTokenizer;
  memory?: boolean;
  /** "mem0" (default) or the built-in lightweight memory table. */
  memoryBackend?: "mem0" | "lightweight";
  /** Inject a custom memory backend; takes precedence over memoryBackend. */
  memoryStore?: MemoryBackend;
  mem0?: Mem0Options;
  /** Rewrite follow-up questions with the configured chat model. */
  queryRewrite?: QueryRewriteOptions;
  /** Inject a custom rewriter; takes precedence over queryRewrite. */
  queryRewriter?: QueryRewriter;
  autoRemember?: boolean;
  maxUploadBytes?: number;
  maxPdfPages?: number;
  chunking?: Partial<ChunkOptions>;
  retrieval?: Partial<RetrievalOptions>;
  chat?: Partial<ChatBehaviorOptions>;
  logger?: Logger;
}

export interface RagModule {
  ingest(input: IngestInput): Promise<IngestResult>;
  search(query: string, options?: SearchOptions): Promise<Source[]>;
  chat(input: ChatInput): AsyncGenerator<ChatEvent>;
  remember(input: { userId: string; text: string }): Promise<MemoryItem>;
  recall(input: { userId: string; query: string; topK?: number }): Promise<MemoryItem[]>;
  listMemories(input: { userId: string; topK?: number }): Promise<MemoryItem[]>;
  forget(input: { userId: string; memoryId?: string | number }): Promise<number>;
  listDocuments(): Promise<DocumentInfo[]>;
  listWikiNotes(): Promise<WikiNoteSummary[]>;
  getWikiNote(docId: string): Promise<WikiNoteDetail | null>;
  wikiGraph(): Promise<WikiGraph>;
  createWikiNote(title: string): Promise<WikiNoteDetail>;
  updateWikiNote(docId: string, markdown: string): Promise<WikiNoteDetail>;
  listWikiRevisions(docId: string): Promise<WikiRevisionSummary[]>;
  getWikiRevision(docId: string, revisionId: number): Promise<WikiRevision | null>;
  listSourceNotes(): Promise<SourceNoteSummary[]>;
  getSourceNote(docId: string): Promise<SourceNote | null>;
  previewWiki(topic: string, sourceDocIds?: string[]): Promise<WikiCompileDraft>;
  compileWiki(draft: WikiCompileDraft): Promise<WikiCompileResult>;
  deleteDocument(docId: string): Promise<boolean>;
  close(): Promise<void>;
}

export interface PublicConfig {
  app: { name: string; version: string };
  chat: { provider: string; model: string };
  embedding: { provider: string; model: string; dimensions: number };
  memory: { backend: string; enabled: boolean; infer?: boolean };
  pdf: {
    inspector: boolean;
    parser: string;
    onScannedPages: string;
    ocr: string;
    ocrAllPages: boolean;
  };
  limits: { maxUploadBytes: number; maxPdfPages: number };
  retrieval: {
    topK: number;
    maxDistance: number;
    hybrid: boolean;
  };
  queryRewrite: { mode: string; timeoutMs: number };
  chunking: { maxChars: number; overlapChars: number; maxTableChars: number };
}
