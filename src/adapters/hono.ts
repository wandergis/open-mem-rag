import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { OcrRequiredError, RagError } from "../core/errors.js";
import type { Logger } from "../core/logger.js";
import { consoleLogger } from "../core/logger.js";
import type { PublicConfig, RagModule } from "../core/types.js";

export interface HonoAdapterOptions {
  logger?: Logger;
  maxUploadBytes?: number;
  config?: PublicConfig;
  /** Directory for original PDFs; null disables file storage and serving. */
  filesDir?: string | null;
}

interface TaskRecord {
  id: string;
  status: "processing" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  result?: unknown;
  error?: { code: string; message: string; pages?: number[] };
}

const chatSchema = z.object({
  query: z.string().trim().min(1).max(8000),
  sessionId: z.string().trim().max(200).optional(),
  userId: z.string().trim().max(200).optional(),
  topK: z.number().int().min(1).max(50).optional(),
  useMemory: z.boolean().optional()
});

const memorySchema = z.object({
  userId: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(1000)
});

const defaultConfig: PublicConfig = {
  app: { name: "open-mem-rag", version: "dev" },
  chat: { provider: "unknown", model: "unknown" },
  embedding: { provider: "unknown", model: "unknown", dimensions: 0 },
  memory: { backend: "unknown", enabled: true },
  pdf: { inspector: false, parser: "native", onScannedPages: "reject", ocr: "none", ocrAllPages: false },
  limits: { maxUploadBytes: 50 * 1024 * 1024, maxPdfPages: 300 },
  retrieval: { topK: 6, maxDistance: 0.8, hybrid: true },
  queryRewrite: { mode: "off", timeoutMs: 3000 },
  chunking: { maxChars: 500, overlapChars: 80, maxTableChars: 1200 }
};

export function createHonoApp(
  rag: RagModule,
  options: HonoAdapterOptions = {}
): Hono {
  const logger = options.logger ?? consoleLogger;
  const maxUploadBytes = options.maxUploadBytes ?? 50 * 1024 * 1024;
  const publicConfig = options.config ?? defaultConfig;
  const filesDir = options.filesDir ?? null;
  if (filesDir) mkdirSync(filesDir, { recursive: true });
  const tasks = new Map<string, TaskRecord>();
  const startedAt = Date.now();
  const app = new Hono();

  app.use("*", cors());
  app.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? randomUUID();
    c.header("x-request-id", requestId);
    const start = Date.now();
    await next();
    logger.info("http request", {
      requestId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start
    });
  });

  app.get("/api/config", (c) => c.json(publicConfig));

  app.get("/health", async (c) => {
    try {
      const documents = await rag.listDocuments();
      return c.json({
        ok: true,
        documents: documents.length,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000)
      });
    } catch (error) {
      return c.json(
        { ok: false, error: error instanceof Error ? error.message : String(error) },
        503
      );
    }
  });

  app.post(
    "/api/documents/ingest",
    bodyLimit({ maxSize: maxUploadBytes }),
    async (c) => {
      const form = await c.req.parseBody();
      const file = form["file"];
      if (!(file instanceof File)) {
        return c.json({ error: "multipart field 'file' is required" }, 400);
      }

      const taskId = randomUUID();
      const now = new Date().toISOString();
      tasks.set(taskId, { id: taskId, status: "processing", createdAt: now, updatedAt: now });
      pruneTasks(tasks);

      const data = Buffer.from(await file.arrayBuffer());
      void rag
        .ingest({ data, filename: file.name, mime: file.type || undefined })
        .then(async (result) => {
          if (filesDir && isSafeDocId(result.docId)) {
            try {
              await writeFile(join(filesDir, result.docId), data);
            } catch (error) {
              logger.warn("failed to store original file", {
                docId: result.docId,
                error: error instanceof Error ? error.message : String(error)
              });
            }
          }
          tasks.set(taskId, {
            id: taskId,
            status: "completed",
            createdAt: now,
            updatedAt: new Date().toISOString(),
            result
          });
        })
        .catch((error: unknown) => {
          const ragError =
            error instanceof RagError
              ? error
              : new RagError("MALFORMED_DOCUMENT", error instanceof Error ? error.message : String(error));
          tasks.set(taskId, {
            id: taskId,
            status: "failed",
            createdAt: now,
            updatedAt: new Date().toISOString(),
            error: {
              code: ragError.code,
              message: ragError.message,
              ...(ragError instanceof OcrRequiredError
                ? { pages: ragError.pages }
                : pagesFromDetails(ragError.details))
            }
          });
          logger.warn("ingest task failed", {
            taskId,
            code: ragError.code,
            error: ragError.message
          });
        });

      return c.json({ taskId, status: "processing" }, 202);
    }
  );

  app.get("/api/tasks/:id", (c) => {
    const task = tasks.get(c.req.param("id"));
    if (!task) return c.json({ error: "task not found" }, 404);
    return c.json(task);
  });

  app.post("/api/chat", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const parsed = chatSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid request", details: parsed.error.issues }, 400);
    }

    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());

      try {
        for await (const event of rag.chat({ ...parsed.data, signal: controller.signal })) {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event)
          });
        }
      } catch (error) {
        const ragError =
          error instanceof RagError
            ? error
            : new RagError("CHAT_MODEL_FAILED", error instanceof Error ? error.message : String(error));
        logger.error("chat stream failed", { code: ragError.code, error: ragError.message });
        try {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ type: "error", code: ragError.code, message: ragError.message })
          });
        } catch {
          // The client is already gone.
        }
      }
    });
  });

  app.get("/api/documents", async (c) => {
    const documents = await rag.listDocuments();
    return c.json({
      documents: documents.map((document) => ({
        ...document,
        fileAvailable: Boolean(filesDir && storedFilePath(filesDir, document.id))
      }))
    });
  });

  app.get("/api/wiki", async (c) => {
    return c.json({ notes: await rag.listWikiNotes() });
  });

  app.post("/api/wiki", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({ title: z.string().trim().min(2).max(80) })
      .safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "INVALID_INPUT", message: "title must be between 2 and 80 characters" } },
        400
      );
    }
    return c.json(await rag.createWikiNote(parsed.data.title), 201);
  });

  app.get("/api/wiki/graph", async (c) => {
    return c.json(await rag.wikiGraph());
  });

  app.get("/api/wiki/:id/revisions", async (c) => {
    return c.json({ revisions: await rag.listWikiRevisions(c.req.param("id")) });
  });

  app.get("/api/wiki/:id/revisions/:revisionId", async (c) => {
    const revision = await rag.getWikiRevision(
      c.req.param("id"),
      Number(c.req.param("revisionId"))
    );
    if (!revision) return c.json({ error: "revision not found" }, 404);
    return c.json(revision);
  });

  app.get("/api/wiki/:id", async (c) => {
    const note = await rag.getWikiNote(c.req.param("id"));
    if (!note) return c.json({ error: "note not found" }, 404);
    return c.json(note);
  });

  app.put("/api/wiki/:id", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ markdown: z.string().min(1).max(100_000) }).safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "INVALID_INPUT", message: "markdown is invalid" } },
        400
      );
    }
    return c.json(await rag.updateWikiNote(c.req.param("id"), parsed.data.markdown));
  });

  app.get("/api/sources", async (c) => {
    return c.json({ sources: await rag.listSourceNotes() });
  });

  app.get("/api/sources/:id", async (c) => {
    const source = await rag.getSourceNote(c.req.param("id"));
    if (!source) return c.json({ error: "source not found" }, 404);
    return c.json(source);
  });

  app.post("/api/wiki/compile", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        topic: z.string().trim().min(2).max(80),
        docIds: z.array(z.string()).max(500).optional()
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "INVALID_INPUT", message: "topic or docIds is invalid" } },
        400
      );
    }
    return c.json(await rag.previewWiki(parsed.data.topic, parsed.data.docIds));
  });

  app.post("/api/wiki/apply", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        title: z.string().trim().min(2).max(80),
        markdown: z.string().min(1).max(100_000),
        sources: z.array(z.string()).max(500)
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "INVALID_INPUT", message: "invalid Wiki draft" } },
        400
      );
    }
    return c.json(await rag.compileWiki(parsed.data));
  });

  app.get("/api/documents/:id/file", async (c) => {
    if (!filesDir) return c.json({ error: "file not found" }, 404);
    const id = c.req.param("id");
    if (!isSafeDocId(id)) return c.json({ error: "file not found" }, 404);

    const document = (await rag.listDocuments()).find((item) => item.id === id);
    if (!document) return c.json({ error: "file not found" }, 404);
    const path = storedFilePath(filesDir, id);
    if (!path) return c.json({ error: "file not found" }, 404);

    try {
      const data = await readFile(path);
      const contentType = contentTypeFor(document.name, document.mime);
      const inline = isInlineType(contentType);
      return c.body(new Uint8Array(data), 200, {
        "content-type": contentType,
        "content-length": String(data.length),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(
          document.name
        )}`,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff"
      });
    } catch {
      return c.json({ error: "file not found" }, 404);
    }
  });

  app.get("/api/memories", async (c) => {
    const userId = c.req.query("userId")?.trim();
    if (!userId) return c.json({ error: "userId is required" }, 400);
    const topK = Number(c.req.query("topK") ?? 100);
    const memories = await rag.listMemories({
      userId,
      topK: Number.isFinite(topK) ? topK : 100
    });
    return c.json({ memories });
  });

  app.post("/api/memories", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    const parsed = memorySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid request", details: parsed.error.issues }, 400);
    }
    const memory = await rag.remember(parsed.data);
    return c.json({ memory }, 201);
  });

  app.delete("/api/memories/:id", async (c) => {
    const userId = c.req.query("userId")?.trim();
    if (!userId) return c.json({ error: "userId is required" }, 400);
    const deleted = await rag.forget({
      userId,
      memoryId: c.req.param("id")
    });
    if (deleted === 0) return c.json({ error: "memory not found" }, 404);
    return c.json({ deleted: true });
  });

  app.delete("/api/documents/:id", async (c) => {
    const deleted = await rag.deleteDocument(c.req.param("id"));
    if (!deleted) return c.json({ error: "document not found" }, 404);
    return c.json({ deleted: true });
  });

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    if (error instanceof OcrRequiredError) {
      return c.json({ error: error.message, code: error.code, pages: error.pages }, 422);
    }
    if (error instanceof RagError) {
      return c.json(
        {
          error: error.message,
          code: error.code,
          ...pagesFromDetails(error.details)
        },
        statusFor(error.code)
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.error("unhandled http error", { error: message });
    return c.json({ error: message }, 500);
  });

  return app;
}

function statusFor(code: string): 400 | 404 | 413 | 415 | 422 | 502 | 500 {
  switch (code) {
    case "INVALID_INPUT":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "DOCUMENT_TOO_LARGE":
      return 413;
    case "UNSUPPORTED_FORMAT":
      return 415;
    case "OCR_REQUIRED":
    case "TOO_MANY_PAGES":
    case "ENCRYPTED_DOCUMENT":
    case "MALFORMED_DOCUMENT":
    case "RESOURCE_LIMIT":
    case "EMPTY_DOCUMENT":
      return 422;
    case "OCR_FAILED":
      return 502;
    case "EMBEDDING_FAILED":
    case "CHAT_MODEL_FAILED":
      return 502;
    default:
      return 500;
  }
}

function isSafeDocId(id: string): boolean {
  return /^[a-f0-9]{64}$/.test(id);
}

function storedFilePath(filesDir: string, id: string): string | null {
  for (const candidate of [join(filesDir, id), join(filesDir, `${id}.pdf`)]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function contentTypeFor(name: string, mime: string | null): string {
  const extension = extname(name).toLowerCase();
  const byExtension: Record<string, string> = {
    ".pdf": "application/pdf",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".mdx": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".text": "text/plain; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".json": "application/json; charset=utf-8"
  };
  if (byExtension[extension]) return byExtension[extension]!;
  if (mime?.startsWith("text/")) return mime;
  return mime || "application/octet-stream";
}

function isInlineType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType === "application/pdf" ||
    contentType.startsWith("application/json")
  );
}

function pruneTasks(tasks: Map<string, TaskRecord>): void {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, task] of tasks) {
    if (new Date(task.updatedAt).getTime() < cutoff) tasks.delete(id);
  }
}

function pagesFromDetails(details: unknown): { pages?: number[] } {
  const pages = (details as { pages?: unknown } | undefined)?.pages;
  return Array.isArray(pages)
    ? { pages: pages.filter((page): page is number => typeof page === "number") }
    : {};
}