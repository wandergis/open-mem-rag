import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMem0MemoryStore } from "../src/core/mem0.js";
import type { Mem0MemoryStore } from "../src/core/mem0.js";
import { HashEmbedder } from "../src/core/embedder.js";
import { MockChatModel } from "../src/core/chat-model.js";
import { createRagModule } from "../src/core/rag.js";
import { silentLogger } from "../src/core/logger.js";

let server: Server;
let baseUrl: string;
let store: Mem0MemoryStore;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/v1/embeddings") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          input?: string | string[];
        };
        const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            object: "list",
            model: "bge-m3",
            data: inputs.map((_, index) => ({
              object: "embedding",
              index,
              embedding: [1, 0, 0, 0, 0, 0, 0, 0]
            }))
          })
        );
        return;
      }
      response.writeHead(404).end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;

  const directory = mkdtempSync(join(tmpdir(), "open-mem-rag-mem0-"));
  store = createMem0MemoryStore({
    dbPath: join(directory, "mem0.db"),
    dimensions: 8,
    baseUrl,
    apiKey: "test",
    embedModel: "bge-m3",
    chatModel: "qwen2.5:7b",
    infer: false,
    history: true,
    threshold: 0
  });
});

afterAll(async () => {
  await store.close();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
});

describe("mem0 OSS integration", () => {
  it("adds and searches a memory through mem0", async () => {
    const remembered = await store.remember("u1", "用户喜欢简洁回答");
    expect(remembered.text).toContain("简洁");

    const memories = await store.recall("u1", "回答风格", 5);
    expect(memories.length).toBeGreaterThan(0);
    expect(memories[0]?.text).toContain("简洁");
  });

  it("deletes a memory by id", async () => {
    const remembered = await store.remember("u1", "这是一条待删除的记忆");
    expect(await store.forget("u1", remembered.id)).toBe(1);
    const memories = await store.recall("u1", "待删除", 5);
    expect(memories.some((memory) => memory.text.includes("待删除"))).toBe(false);
  });

  it("wires mem0 as the default memory backend of createRagModule", async () => {
    const directory = mkdtempSync(join(tmpdir(), "open-mem-rag-mem0-module-"));
    const rag = createRagModule({
      dbPath: join(directory, "knowledge.db"),
      embedder: new HashEmbedder(8),
      chatModel: new MockChatModel(),
      pdfInspector: null,
      memoryBackend: "mem0",
      logger: silentLogger,
      mem0: {
        dbPath: join(directory, "mem0.db"),
        dimensions: 8,
        baseUrl,
        apiKey: "test",
        embedModel: "bge-m3",
        chatModel: "qwen2.5:7b",
        infer: false,
        history: false,
        threshold: 0
      }
    });
    try {
      await rag.remember({ userId: "u1", text: "用户喜欢表格" });
      const memories = await rag.recall({ userId: "u1", query: "表格" });
      expect(memories.some((memory) => memory.text.includes("表格"))).toBe(true);
    } finally {
      await rag.close();
    }
  });
});