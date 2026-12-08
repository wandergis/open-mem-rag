import { describe, expect, it } from "vitest";
import { Mem0MemoryStore, type Mem0Client } from "../src/core/mem0.js";

class FakeMem0Client implements Mem0Client {
  readonly added: Array<{ messages: Array<{ role: string; content: string }>; config: Record<string, unknown> }> = [];
  readonly searches: Array<{ query: string; config: Record<string, unknown> }> = [];
  readonly deleted: string[] = [];
  deletedAll: string | null = null;

  async add(
    messages: Array<{ role: string; content: string }>,
    config: Record<string, unknown>
  ) {
    this.added.push({ messages, config });
    return { results: [{ id: "m1", memory: messages[0]?.content ?? "" }] };
  }

  async search(query: string, config: Record<string, unknown>) {
    this.searches.push({ query, config });
    return {
      results: [
        { id: "m1", memory: "用户喜欢简洁回答", score: 0.8, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "m2", memory: "用户偏好表格", score: 0.5 }
      ]
    };
  }

  async get(memoryId: string) {
    return { id: memoryId, memory: "x", user_id: "u1" };
  }

  async getAll() {
    return {
      results: [
        { id: "m1", memory: "用户喜欢简洁回答", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "m2", memory: "用户偏好表格" }
      ]
    };
  }

  async delete(memoryId: string) {
    this.deleted.push(memoryId);
    return { message: "deleted" };
  }

  async deleteAll(config: { userId: string }) {
    this.deletedAll = config.userId;
    return { message: "deleted all" };
  }
}

describe("mem0 memory backend", () => {
  it("maps remember, recall, and forget calls to mem0 with user filters", async () => {
    const client = new FakeMem0Client();
    const store = new Mem0MemoryStore(client, { infer: false });

    const remembered = await store.remember("u1", "我喜欢简洁回答");
    expect(remembered.id).toBe("m1");
    expect(client.added[0]?.config).toMatchObject({ userId: "u1", infer: false });

    const memories = await store.recall("u1", "回答风格", 2);
    expect(memories).toHaveLength(2);
    expect(memories[0]?.text).toContain("简洁");
    expect(memories[0]?.score).toBe(0.8);
    expect(client.searches[0]?.config).toMatchObject({
      topK: 2,
      filters: { user_id: "u1" }
    });

    const listed = await store.list("u1", 10);
    expect(listed).toHaveLength(2);
    expect(listed[0]?.text).toContain("简洁");

    expect(await store.forget("u1", "m1")).toBe(1);
    expect(client.deleted).toEqual(["m1"]);

    expect(await store.forget("u1")).toBe(1);
    expect(client.deletedAll).toBe("u1");
  });

  it("refuses to delete another user's memory by id", async () => {
    const client = new FakeMem0Client();
    const store = new Mem0MemoryStore(client, {});
    expect(await store.forget("u2", "m1")).toBe(0);
    expect(client.deleted).toEqual([]);
  });

  it("uses the shared preference heuristic for auto-memory", () => {
    const store = new Mem0MemoryStore(new FakeMem0Client(), {});
    expect(store.shouldAutoRemember("请记住我喜欢表格")).toBe(true);
    expect(store.shouldAutoRemember("今天天气不错")).toBe(false);
  });
});