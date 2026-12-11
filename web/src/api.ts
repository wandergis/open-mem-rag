export interface PublicConfig {
  app: { name: string; version: string };
  chat: { provider: string; model: string };
  embedding: { provider: string; model: string; dimensions: number };
  memory: { backend: string; enabled: boolean; infer?: boolean };
  pdf: { inspector: boolean; parser: string; onScannedPages: string; ocr: string; ocrAllPages: boolean };
  limits: { maxUploadBytes: number; maxPdfPages: number };
  retrieval: {
    topK: number;
    maxDistance: number;
    hybrid: boolean;
  };
  queryRewrite: { mode: string; timeoutMs: number };
  chunking: { maxChars: number; overlapChars: number; maxTableChars: number };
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
  fileAvailable?: boolean;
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

export type ChatEvent =
  | {
      type: "sources";
      sources: Source[];
      memories: MemoryItem[];
      sessionId: string;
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

export interface IngestTask {
  id: string;
  status: "processing" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  result?: {
    docId: string;
    name: string;
    pages: number | null;
    chunks: number;
    warnings: string[];
    skippedPages: number[];
    deduped: boolean;
  };
  error?: { code: string; message: string; pages?: number[] };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly pages?: number[];

  constructor(message: string, status: number, code?: string, pages?: number[]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.pages = pages;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let body: { error?: string; code?: string; pages?: number[] } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {
    // Ignore non-JSON error bodies.
  }
  return new ApiError(
    body.error ?? `请求失败 (${response.status})`,
    response.status,
    body.code,
    body.pages
  );
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
}

export async function getConfig(): Promise<PublicConfig> {
  return json<PublicConfig>(await fetch("/api/config"));
}

export async function checkHealth(): Promise<boolean> {
  try {
    const response = await fetch("/health");
    return response.ok;
  } catch {
    return false;
  }
}

export async function listDocuments(): Promise<DocumentInfo[]> {
  const data = await json<{ documents: DocumentInfo[] }>(await fetch("/api/documents"));
  return data.documents;
}

export async function listWikiNotes(): Promise<WikiNoteSummary[]> {
  const data = await json<{ notes: WikiNoteSummary[] }>(await fetch("/api/wiki"));
  return data.notes;
}

export async function getWikiNote(id: string): Promise<WikiNoteDetail> {
  return json<WikiNoteDetail>(await fetch(`/api/wiki/${encodeURIComponent(id)}`));
}

export async function getWikiGraph(): Promise<WikiGraph> {
  return json<WikiGraph>(await fetch("/api/wiki/graph"));
}

export async function listWikiRevisions(
  id: string
): Promise<WikiRevisionSummary[]> {
  const data = await json<{ revisions: WikiRevisionSummary[] }>(
    await fetch(`/api/wiki/${encodeURIComponent(id)}/revisions`)
  );
  return data.revisions;
}

export async function getWikiRevision(
  id: string,
  revisionId: number
): Promise<WikiRevision> {
  return json<WikiRevision>(
    await fetch(
      `/api/wiki/${encodeURIComponent(id)}/revisions/${encodeURIComponent(String(revisionId))}`
    )
  );
}

export async function createWikiNote(title: string): Promise<WikiNoteDetail> {
  return json<WikiNoteDetail>(
    await fetch("/api/wiki", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title })
    })
  );
}

export async function updateWikiNote(
  id: string,
  markdown: string
): Promise<WikiNoteDetail> {
  return json<WikiNoteDetail>(
    await fetch(`/api/wiki/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ markdown })
    })
  );
}

export async function listSourceNotes(): Promise<SourceNoteSummary[]> {
  const data = await json<{ sources: SourceNoteSummary[] }>(await fetch("/api/sources"));
  return data.sources;
}

export async function getSourceNote(id: string): Promise<SourceNote> {
  return json<SourceNote>(await fetch(`/api/sources/${encodeURIComponent(id)}`));
}

export async function previewWiki(
  topic: string,
  docIds?: string[]
): Promise<WikiCompileDraft> {
  return json<WikiCompileDraft>(
    await fetch("/api/wiki/compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic, docIds })
    })
  );
}

export async function applyWiki(draft: WikiCompileDraft): Promise<WikiCompileResult> {
  return json<WikiCompileResult>(
    await fetch("/api/wiki/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(draft)
    })
  );
}

export async function deleteDocument(id: string): Promise<void> {
  await json(await fetch(`/api/documents/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function ingestFile(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const data = await json<{ taskId: string }>(
    await fetch("/api/documents/ingest", { method: "POST", body: form })
  );
  return data.taskId;
}

export async function getTask(id: string): Promise<IngestTask> {
  return json<IngestTask>(await fetch(`/api/tasks/${encodeURIComponent(id)}`));
}

export async function listMemories(userId: string, topK = 200): Promise<MemoryItem[]> {
  const data = await json<{ memories: MemoryItem[] }>(
    await fetch(
      `/api/memories?userId=${encodeURIComponent(userId)}&topK=${encodeURIComponent(String(topK))}`
    )
  );
  return data.memories;
}

export async function addMemory(userId: string, text: string): Promise<MemoryItem> {
  const data = await json<{ memory: MemoryItem }>(
    await fetch("/api/memories", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId, text })
    })
  );
  return data.memory;
}

export async function deleteMemory(userId: string, memoryId: string): Promise<void> {
  await json(
    await fetch(
      `/api/memories/${encodeURIComponent(memoryId)}?userId=${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    )
  );
}

export async function* streamChat(
  request: {
    query: string;
    sessionId: string;
    userId?: string;
    topK?: number;
    useMemory?: boolean;
  },
  signal?: AbortSignal
): AsyncGenerator<ChatEvent> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    signal
  });

  if (!response.ok) throw await parseError(response);
  if (!response.body) throw new ApiError("浏览器不支持流式响应", 500);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
        const event = parseSseBlock(block);
        if (event) yield event;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function parseSseBlock(block: string): ChatEvent | null {
  let data = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) {
      data += line.slice(5).trim();
    }
  }
  if (!data) return null;
  try {
    return JSON.parse(data) as ChatEvent;
  } catch {
    return null;
  }
}