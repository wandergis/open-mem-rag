import { describe, expect, it } from "vitest";
import { createHonoApp } from "../src/adapters/hono.js";
import { silentLogger } from "../src/core/logger.js";
import { createTestRag, loadFixture } from "./helpers.js";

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
      form.append("file", new File([Buffer.from("not a pdf")], "note.txt", { type: "text/plain" }));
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
});