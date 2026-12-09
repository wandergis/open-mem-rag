import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpenAIChatModel } from "../src/adapters/openai.js";
import type { ChatMessage } from "../src/core/types.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        stream?: boolean;
      };

      if (body.stream === false) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "非流式回答" } }]
          })
        );
        return;
      }

      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "", reasoning_content: "内部推理" } }]
        })}\n\n`
      );
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "你" } }] })}\n\n`
      );
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "好" }, finish_reason: "stop" }] })}\n\n`
      );
      response.end("data: [DONE]\n\n");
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

describe("OpenAIChatModel", () => {
  it("streams content deltas and ignores reasoning deltas", async () => {
    const model = new OpenAIChatModel({
      baseUrl,
      apiKey: "test",
      model: "qwen-token-plan/glm-5.3",
      timeoutMs: 5_000
    });
    const messages: ChatMessage[] = [{ role: "user", content: "你好" }];
    let text = "";
    for await (const token of model.stream(messages)) text += token;
    expect(text).toBe("你好");
  });

  it("uses the configured max tokens and temperature", async () => {
    const seen: Record<string, unknown>[] = [];
    const captureServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
      });
    });
    await new Promise<void>((resolve) => captureServer.listen(0, "127.0.0.1", resolve));
    const address = captureServer.address() as AddressInfo;
    try {
      const model = new OpenAIChatModel({
        baseUrl: `http://127.0.0.1:${address.port}`,
        model: "m",
        temperature: 0.1,
        maxTokens: 64,
        timeoutMs: 5_000
      });
      for await (const _ of model.stream(
        [{ role: "user", content: "hi" }],
        { reasoningEffort: "none" }
      )) {
        // consume
      }
      expect(seen[0]).toMatchObject({
        model: "m",
        temperature: 0.1,
        max_tokens: 64,
        stream: true,
        reasoning_effort: "none"
      });
    } finally {
      await new Promise<void>((resolve) => captureServer.close(() => resolve()));
    }
  });
});