import { describe, expect, it } from "vitest";
import { MockChatModel } from "../src/core/chat-model.js";
import type { ChatEvent, ChatMessage, QueryRewriter } from "../src/core/types.js";
import { createTestRag, loadFixture } from "./helpers.js";

async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const result: ChatEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}

describe("chat", () => {
  it("emits sources before tokens and a done event", async () => {
    const rag = createTestRag();
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const events = await collect(rag.chat({ query: "退款政策是什么？", userId: "u1" }));

      expect(events[0]?.type).toBe("sources");
      const tokenEvents = events.filter((event) => event.type === "token");
      expect(tokenEvents.length).toBeGreaterThan(0);
      expect(events.at(-1)?.type).toBe("done");

      const done = events.at(-1);
      expect(done?.type).toBe("done");
      if (done?.type === "done") {
        expect(done.citations.valid).toContain(1);
        expect(done.citations.invalid).toEqual([]);
        expect(done.sessionId).toBeTruthy();
      }
    } finally {
      await rag.close();
    }
  });

  it("passes prior messages back to the model on the second turn", async () => {
    const seen: ChatMessage[][] = [];
    const chatModel = new MockChatModel({
      answer: (messages) => {
        seen.push(messages);
        return "收到的回答 [1]";
      }
    });
    const rag = createTestRag({ chatModel, memory: false });
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      await collect(rag.chat({ query: "第一轮问题", sessionId: "s1" }));
      await collect(rag.chat({ query: "第二轮问题", sessionId: "s1" }));

      expect(seen).toHaveLength(2);
      const second = seen[1]!;
      expect(second.some((message) => message.role === "user" && message.content === "第一轮问题")).toBe(true);
      expect(second.some((message) => message.role === "assistant" && message.content === "收到的回答 [1]")).toBe(true);
      expect(second.at(-1)?.content).toBe("第二轮问题");
    } finally {
      await rag.close();
    }
  });

  it("uses the rewritten query for retrieval and exposes it", async () => {
    const seen: string[] = [];
    const queryRewriter: QueryRewriter = {
      async rewrite({ query, history }) {
        seen.push(query);
        if (history.length === 0) {
          return { query, changed: false, reason: "skipped" };
        }
        return {
          query: "退款政策包含哪些条件？",
          changed: true,
          reason: "rewritten"
        };
      }
    };
    const rag = createTestRag({ queryRewriter });
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      await collect(rag.chat({ query: "物流时效怎么计算？", sessionId: "s1" }));
      const events = await collect(
        rag.chat({ query: "那退款呢？", sessionId: "s1" })
      );
      const sources = events.find((event) => event.type === "sources");
      expect(sources?.type).toBe("sources");
      if (sources?.type === "sources") {
        expect(sources.rewrite).toEqual({
          original: "那退款呢？",
          query: "退款政策包含哪些条件？"
        });
        expect(sources.sources.some((source) => source.text.includes("退款"))).toBe(true);
      }
      expect(seen).toEqual(["物流时效怎么计算？", "那退款呢？"]);
    } finally {
      await rag.close();
    }
  });

  it("falls back when a custom rewriter throws", async () => {
    const queryRewriter: QueryRewriter = {
      async rewrite() {
        throw new Error("rewriter down");
      }
    };
    const rag = createTestRag({ queryRewriter });
    try {
      const events = await collect(rag.chat({ query: "你好" }));
      expect(events.some((event) => event.type === "error")).toBe(false);
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      await rag.close();
    }
  });

  it("auto-remembers preference statements and recalls them", async () => {
    const rag = createTestRag();
    try {
      await collect(rag.chat({ query: "我喜欢简洁的回答风格", userId: "u1" }));
      await new Promise((resolve) => setTimeout(resolve, 30));

      const memories = await rag.recall({ userId: "u1", query: "回答风格" });
      expect(memories.some((memory) => memory.text.includes("简洁"))).toBe(true);
    } finally {
      await rag.close();
    }
  });

  it("keeps memories isolated by userId", async () => {
    const rag = createTestRag();
    try {
      await rag.remember({ userId: "a", text: "用户 A 喜欢表格" });
      const memories = await rag.recall({ userId: "b", query: "喜欢什么" });
      expect(memories).toEqual([]);
    } finally {
      await rag.close();
    }
  });

  it("does not recall or write memory when the request disables it", async () => {
    const rag = createTestRag();
    try {
      await rag.remember({ userId: "u1", text: "用户喜欢简洁回答" });
      const events = await collect(
        rag.chat({ query: "请记住我喜欢表格", userId: "u1", useMemory: false })
      );
      const sources = events.find((event) => event.type === "sources");
      expect(sources?.type).toBe("sources");
      if (sources?.type === "sources") {
        expect(sources.memories).toEqual([]);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      const memories = await rag.listMemories({ userId: "u1" });
      expect(memories.some((memory) => memory.text.includes("表格"))).toBe(false);
    } finally {
      await rag.close();
    }
  });

  it("does not emit done when the client aborts", async () => {
    const rag = createTestRag();
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const controller = new AbortController();
      controller.abort();
      const events = await collect(
        rag.chat({ query: "退款", signal: controller.signal })
      );
      expect(events.some((event) => event.type === "done")).toBe(false);
    } finally {
      await rag.close();
    }
  });

  it("marks citations that are out of range", async () => {
    const chatModel = new MockChatModel({ answer: () => "引用 [9] 不存在。" });
    const rag = createTestRag({ chatModel });
    try {
      await rag.ingest({ filename: "text-zh.pdf", data: loadFixture("text-zh.pdf") });
      const events = await collect(rag.chat({ query: "退款" }));
      const done = events.find((event) => event.type === "done");
      expect(done?.type).toBe("done");
      if (done?.type === "done") {
        expect(done.citations.invalid).toContain(9);
      }
    } finally {
      await rag.close();
    }
  });

  it("turns model failures into an error event", async () => {
    const chatModel = new MockChatModel({
      answer: () => {
        throw new Error("model down");
      }
    });
    const rag = createTestRag({ chatModel });
    try {
      const events = await collect(rag.chat({ query: "你好" }));
      const error = events.find((event) => event.type === "error");
      expect(error?.type).toBe("error");
      if (error?.type === "error") {
        expect(error.code).toBe("CHAT_MODEL_FAILED");
        expect(error.message).toContain("model down");
      }
    } finally {
      await rag.close();
    }
  });

  it("returns an empty source list when nothing matches", async () => {
    const rag = createTestRag();
    try {
      const events = await collect(rag.chat({ query: "量子力学与超导" }));
      const sources = events.find((event) => event.type === "sources");
      expect(sources?.type).toBe("sources");
      if (sources?.type === "sources") {
        expect(sources.sources).toEqual([]);
      }
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      await rag.close();
    }
  });
});