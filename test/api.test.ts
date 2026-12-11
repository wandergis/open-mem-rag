import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHonoApp } from "../src/adapters/hono.js";
import { silentLogger } from "../src/core/logger.js";
import type { PublicConfig } from "../src/core/types.js";
import { createTestRag, loadFixture } from "./helpers.js";

const publicConfig: PublicConfig = {
  app: { name: "open-mem-rag", version: "test" },
  chat: { provider: "openai", model: "test-model" },
  embedding: { provider: "ollama", model: "bge-m3", dimensions: 1024 },
  memory: { backend: "lightweight", enabled: true, infer: false },
  pdf: {
    inspector: false,
    parser: "native",
    onScannedPages: "reject",
    ocr: "none",
    ocrAllPages: false
  },
  limits: { maxUploadBytes: 1024 * 1024, maxPdfPages: 20 },
  retrieval: { topK: 6, maxDistance: 0.9, hybrid: true },
  queryRewrite: { mode: "off", timeoutMs: 2000 },
  chunking: { maxChars: 500, overlapChars: 80, maxTableChars: 1200 }
};

async function waitForTask(
  app: ReturnType<typeof createHonoApp>,
  taskId: string
): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await app.request(`/api/tasks/${taskId}`);
    const body = (await response.json()) as Record<string, unknown>;
    if (body.status !== "processing") return body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("task did not finish");
}

describe("Hono adapter", () => {
  it("serves health and ingests a PDF through a task", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger });
    try {
      const health = await app.request("/health");
      expect(health.status).toBe(200);

      const form = new FormData();
      form.append("file", new File([loadFixture("text-zh.pdf")], "text-zh.pdf", { type: "application/pdf" }));
      const upload = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      expect(upload.status).toBe(202);
      const { taskId } = (await upload.json()) as { taskId: string };

      const task = await waitForTask(app, taskId);
      expect(task.status).toBe("completed");
      const result = task.result as { chunks: number; docId: string };
      expect(result.chunks).toBeGreaterThan(0);

      const documents = await app.request("/api/documents");
      expect(documents.status).toBe(200);
      const listed = (await documents.json()) as { documents: unknown[] };
      expect(listed.documents).toHaveLength(1);
    } finally {
      await rag.close();
    }
  });

  it("stores and serves the original PDF", async () => {
    const filesDir = mkdtempSync(join(tmpdir(), "open-mem-rag-files-"));
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger, filesDir });
    const pdf = loadFixture("text-zh.pdf");
    try {
      const form = new FormData();
      form.append(
        "file",
        new File([pdf], "text-zh.pdf", { type: "application/pdf" })
      );
      const upload = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      const { taskId } = (await upload.json()) as { taskId: string };
      const task = await waitForTask(app, taskId);
      const result = task.result as { docId: string };

      const file = await app.request(`/api/documents/${result.docId}/file`);
      expect(file.status).toBe(200);
      expect(file.headers.get("content-type")).toContain("application/pdf");
      expect((await file.arrayBuffer()).byteLength).toBe(pdf.length);

      const listed = (await (await app.request("/api/documents")).json()) as {
        documents: Array<{ fileAvailable: boolean }>;
      };
      expect(listed.documents[0]?.fileAvailable).toBe(true);

      const missing = await app.request("/api/documents/not-a-doc/file");
      expect(missing.status).toBe(404);
    } finally {
      await rag.close();
      rmSync(filesDir, { recursive: true, force: true });
    }
  });

  it("stores Markdown originals and serves them as text", async () => {
    const filesDir = mkdtempSync(join(tmpdir(), "open-mem-rag-files-"));
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger, filesDir });
    const markdown = "# 供应商准入\n\n供应商必须在签约前完成安全评估。";
    try {
      const form = new FormData();
      form.append(
        "file",
        new File([markdown], "vendor.md", { type: "text/markdown" })
      );
      const upload = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      const { taskId } = (await upload.json()) as { taskId: string };
      const task = await waitForTask(app, taskId);
      const result = task.result as { docId: string };

      const file = await app.request(`/api/documents/${result.docId}/file`);
      expect(file.status).toBe(200);
      expect(file.headers.get("content-type")).toContain("text/markdown");
      expect(await file.text()).toBe(markdown);

      const listed = (await (await app.request("/api/documents")).json()) as {
        documents: Array<{ fileAvailable: boolean }>;
      };
      expect(listed.documents[0]?.fileAvailable).toBe(true);
    } finally {
      await rag.close();
      rmSync(filesDir, { recursive: true, force: true });
    }
  });

  it("serves wiki notes, details, and graph", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger });
    const upload = async (name: string, content: string) => {
      const form = new FormData();
      form.append("file", new File([content], name, { type: "text/markdown" }));
      const response = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      const { taskId } = (await response.json()) as { taskId: string };
      return (await waitForTask(app, taskId)).result as { docId: string };
    };

    try {
      const alpha = await upload("alpha.md", "# Alpha\n\nSee [[Beta]].");
      await upload("beta.md", "# Beta\n\nBack to [[Alpha]].");

      const list = (await (await app.request("/api/wiki")).json()) as {
        notes: Array<{ docId: string; backlinkCount: number }>;
      };
      expect(list.notes).toHaveLength(2);
      expect(list.notes.find((note) => note.docId === alpha.docId)?.backlinkCount).toBe(1);

      const sources = (await (await app.request("/api/sources")).json()) as {
        sources: Array<{ name: string }>;
      };
      expect(sources.sources.map((source) => source.name)).toContain("alpha.md");

      const detail = await app.request(`/api/wiki/${alpha.docId}`);
      expect(detail.status).toBe(200);
      expect(((await detail.json()) as { links: unknown[] }).links).toHaveLength(1);

      const edit = await app.request(`/api/wiki/${alpha.docId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ markdown: "# Alpha\n\n更新后的 [[Beta]]。" })
      });
      expect(edit.status).toBe(200);
      expect(((await edit.json()) as { body: string }).body).toContain("更新后");

      const revisions = (await (
        await app.request(`/api/wiki/${alpha.docId}/revisions`)
      ).json()) as { revisions: Array<{ id: number }> };
      expect(revisions.revisions).toHaveLength(1);
      const revision = await app.request(
        `/api/wiki/${alpha.docId}/revisions/${revisions.revisions[0]!.id}`
      );
      expect(revision.status).toBe(200);
      expect(((await revision.json()) as { markdown: string }).markdown).toContain("See [[Beta]]");

      const graph = (await (await app.request("/api/wiki/graph")).json()) as {
        nodes: unknown[];
        edges: unknown[];
      };
      expect(graph.nodes).toHaveLength(2);
      expect(graph.edges).toHaveLength(2);

      expect((await app.request("/api/wiki/missing")).status).toBe(404);
    } finally {
      await rag.close();
    }
  });

  it("streams chat SSE events", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger });
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const response = await app.request("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "退款政策是什么？", sessionId: "api-s1", userId: "u1" })
      });

      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("event: sources");
      expect(text).toContain("event: token");
      expect(text).toContain("event: done");
    } finally {
      await rag.close();
    }
  });

  it("reports unsupported documents in the task", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger });
    try {
      const form = new FormData();
      form.append("file", new File([Buffer.from("not a pdf")], "note.xyz", { type: "application/octet-stream" }));
      const upload = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      const { taskId } = (await upload.json()) as { taskId: string };
      const task = await waitForTask(app, taskId);
      expect(task.status).toBe("failed");
      const error = task.error as { code: string };
      expect(error.code).toBe("UNSUPPORTED_FORMAT");
    } finally {
      await rag.close();
    }
  });

  it("enforces the upload body limit", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger, maxUploadBytes: 10 });
    try {
      const form = new FormData();
      form.append("file", new File([Buffer.alloc(100, 1)], "big.pdf", { type: "application/pdf" }));
      const upload = await app.request("/api/documents/ingest", {
        method: "POST",
        body: form
      });
      expect(upload.status).toBe(413);
    } finally {
      await rag.close();
    }
  });

  it("serves config and memory management endpoints", async () => {
    const rag = createTestRag();
    const app = createHonoApp(rag, { logger: silentLogger, config: publicConfig });
    try {
      const config = await app.request("/api/config");
      expect(config.status).toBe(200);
      expect(await config.json()).toMatchObject({ chat: { model: "test-model" } });

      const created = await app.request("/api/memories", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: "u1", text: "用户喜欢简洁回答" })
      });
      expect(created.status).toBe(201);
      const { memory } = (await created.json()) as { memory: { id: string; text: string } };
      expect(memory.text).toContain("简洁");

      const listed = await app.request("/api/memories?userId=u1");
      expect(listed.status).toBe(200);
      const { memories } = (await listed.json()) as { memories: Array<{ id: string }> };
      expect(memories.some((item) => item.id === memory.id)).toBe(true);

      const removed = await app.request(`/api/memories/${memory.id}?userId=u1`, {
        method: "DELETE"
      });
      expect(removed.status).toBe(200);
      expect(await rag.listMemories({ userId: "u1" })).toEqual([]);
    } finally {
      await rag.close();
    }
  });
});