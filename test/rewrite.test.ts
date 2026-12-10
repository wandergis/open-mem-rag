import { describe, expect, it } from "vitest";
import { silentLogger } from "../src/core/logger.js";
import {
  checkRewriteConsistency,
  LlmQueryRewriter,
  resolveQueryRewrite,
  shouldRewriteQuery
} from "../src/core/rewrite.js";
import type { ChatMessage, ChatModel, ChatStreamOptions } from "../src/core/types.js";

class ScriptedChatModel implements ChatModel {
  readonly calls: ChatMessage[][] = [];

  constructor(
    private readonly reply: string | ((messages: ChatMessage[]) => string),
    private readonly delayMs = 0
  ) {}

  async *stream(
    messages: ChatMessage[],
    options?: ChatStreamOptions
  ): AsyncIterable<string> {
    this.calls.push(messages);
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (options?.signal?.aborted) return;
    const text = typeof this.reply === "function" ? this.reply(messages) : this.reply;
    yield text;
  }
}

const history: ChatMessage[] = [
  { role: "user", content: "退款政策包含哪些条件？" },
  { role: "assistant", content: "签收后 7 天内可以申请。" }
];

describe("query rewrite", () => {
  it("skips when disabled", async () => {
    const model = new ScriptedChatModel("退款政策包含哪些条件？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "off" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("skipped");
    expect(model.calls).toHaveLength(0);
  });

  it("skips auto mode without history", async () => {
    const model = new ScriptedChatModel("退款政策包含哪些条件？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history: [] });
    expect(result.changed).toBe(false);
    expect(model.calls).toHaveLength(0);
  });

  it("skips standalone questions in auto mode", async () => {
    const model = new ScriptedChatModel("发票类型和开票要求是什么？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({
      query: "发票类型和开票要求是什么？",
      history
    });
    expect(result.changed).toBe(false);
    expect(model.calls).toHaveLength(0);
  });

  it("rewrites a follow-up and sends recent history", async () => {
    const model = new ScriptedChatModel("退款政策包含哪些条件？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.changed).toBe(true);
    expect(result.query).toBe("退款政策包含哪些条件？");
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.some((message) => message.content === "退款政策包含哪些条件？")).toBe(
      true
    );
  });

  it("rewrites without history in always mode", async () => {
    const model = new ScriptedChatModel("bge-m3 向量维度");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "always" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "它多少维？", history: [] });
    expect(result.changed).toBe(true);
    expect(result.query).toBe("bge-m3 向量维度");
  });

  it("cleans prefixes and quotes", async () => {
    const model = new ScriptedChatModel("检索查询：“退款政策包含哪些条件？”");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "always" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.query).toBe("退款政策包含哪些条件？");
  });

  it("keeps the original query when the model returns the same text", async () => {
    const model = new ScriptedChatModel("那退款呢？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "always" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("unchanged");
    expect(result.query).toBe("那退款呢？");
  });

  it("rejects edition or SKU drift", async () => {
    const model = new ScriptedChatModel("专业版 A-102 的价格是多少？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "专业版呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("inconsistent");
    expect(result.query).toBe("专业版呢？");
  });

  it("rejects merging the previous question into a topic switch", async () => {
    const model = new ScriptedChatModel("物流退款政策包含哪些条件？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那物流呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("inconsistent");
  });

  it("allows a standalone rewrite for a topic switch", async () => {
    const model = new ScriptedChatModel("物流时效怎么计算？");
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "auto" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那物流呢？", history });
    expect(result.changed).toBe(true);
    expect(result.query).toBe("物流时效怎么计算？");
  });

  it("checks editions, SKUs, and numbers", () => {
    expect(checkRewriteConsistency("专业版呢？", "专业版 A-102 的价格是多少？").ok).toBe(false);
    expect(checkRewriteConsistency("标准版呢？", "专业版多少钱？").ok).toBe(false);
    expect(checkRewriteConsistency("超过 30 天呢？", "发票超过 30 天还能红冲吗？").ok).toBe(true);
    expect(checkRewriteConsistency("超过 30 天呢？", "发票抬头填错还能怎么处理？").ok).toBe(false);
    expect(checkRewriteConsistency("多少钱？", "A-102 多少钱？").ok).toBe(true);
  });

  it("falls back on timeout", async () => {
    const model = new ScriptedChatModel("退款政策包含哪些条件？", 300);
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "always", timeoutMs: 100 }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("timeout");
    expect(result.query).toBe("那退款呢？");
  });

  it("falls back on model errors", async () => {
    const model = new ScriptedChatModel(() => {
      throw new Error("model down");
    });
    const rewriter = new LlmQueryRewriter(
      model,
      resolveQueryRewrite({ mode: "always" }),
      silentLogger
    );

    const result = await rewriter.rewrite({ query: "那退款呢？", history });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe("error");
    expect(result.query).toBe("那退款呢？");
  });

  it("detects likely follow-ups", () => {
    expect(shouldRewriteQuery("那退款呢？", history)).toBe(true);
    expect(shouldRewriteQuery("这个怎么算", history)).toBe(true);
    expect(shouldRewriteQuery("多久？", history)).toBe(true);
    expect(shouldRewriteQuery("需要什么材料？", history)).toBe(true);
    expect(shouldRewriteQuery("专票要什么资料？", history)).toBe(true);
    expect(shouldRewriteQuery("发票类型和开票要求是什么？", history)).toBe(false);
    expect(shouldRewriteQuery("那退款呢？", [])).toBe(false);
  });
});