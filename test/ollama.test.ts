import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OllamaChatModel, OllamaEmbedder } from "../src/adapters/ollama.js";
import type { ChatMessage } from "../src/core/types.js";

let server: Server;
let baseUrl: string;
let flakyEmbedAttempts = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        input?: string[];
      };

      if (request.url === "/flaky/api/embed") {
        flakyEmbedAttempts++;
        if (flakyEmbedAttempts === 1) {
          response.writeHead(503, { "content-type": "text/plain" });
          response.end("loading model");
          return;
        }
      }

      if (request.url === "/api/embed" || request.url === "/flaky/api/embed") {
        const input = body.input ?? [];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            embeddings: input.map((_, index) => [index + 1, 0, 0, 0])
          })
        );
        return;
      }

      if (request.url === "/api/chat") {
        response.writeHead(200, { "content-type": "application/x-ndjson" });
        response.write(`${JSON.stringify({ message: { content: "你" } })}\n`);
        response.write(`${JSON.stringify({ message: { content: "好" } })}\n`);
        response.end(`${JSON.stringify({ done: true })}\n`);
        return;
      }

      response.writeHead(404).end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
});

describe("Ollama adapters", () => {
  it("batches embeddings", async () => {
    const embedder = new OllamaEmbedder({
      baseUrl,
      model: "bge-m3",
      dimensions: 4,
      batchSize: 2
    });

    const vectors = await embedder.embedBatch(["a", "b", "c"]);
    expect(vectors).toHaveLength(3);
    expect(vectors[0]).toBeInstanceOf(Float32Array);
    expect(vectors[2]?.[0]).toBe(1);
  });

  it("retries transient embedding failures", async () => {
    const embedder = new OllamaEmbedder({
      baseUrl: `${baseUrl}/flaky`,
      dimensions: 4,
      maxRetries: 1,
      retryDelayMs: 1
    });

    const vector = await embedder.embed("a");
    expect(vector[0]).toBe(1);
    expect(flakyEmbedAttempts).toBe(2);
  });

  it("streams NDJSON chat chunks", async () => {
    const model = new OllamaChatModel({
      baseUrl,
      model: "qwen2.5:7b",
      numCtx: 4096,
      timeoutMs: 5_000
    });

    const messages: ChatMessage[] = [{ role: "user", content: "你好" }];
    let text = "";
    for await (const token of model.stream(messages)) text += token;
    expect(text).toBe("你好");
  });

  it("surfaces HTTP failures", async () => {
    const embedder = new OllamaEmbedder({
      baseUrl: `${baseUrl}/missing`,
      dimensions: 4,
      timeoutMs: 1_000
    });
    await expect(embedder.embed("a")).rejects.toThrow(/404/);
  });
});