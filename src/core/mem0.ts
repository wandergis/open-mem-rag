import { createRequire } from "node:module";
import type { MemoryConfig } from "mem0ai/oss";
import type { Mem0Options, MemoryBackend, MemoryItem } from "./types.js";
import { isPreferenceStatement, requireUserId } from "./memory.js";

const require = createRequire(import.meta.url);

interface Mem0AddResult {
  results?: Array<{ id?: string; memory?: string; createdAt?: string }>;
}

interface Mem0SearchResult {
  results?: Array<{
    id?: string;
    memory?: string;
    score?: number;
    createdAt?: string;
    metadata?: Record<string, unknown>;
  }>;
}

interface Mem0GetResult {
  id?: string;
  memory?: string;
  user_id?: string;
  metadata?: Record<string, unknown>;
}

/** Minimal client surface used by the adapter; the real mem0 Memory satisfies it. */
export interface Mem0Client {
  add(
    messages: Array<{ role: string; content: string }>,
    config: Record<string, unknown>
  ): Promise<Mem0AddResult>;
  search(query: string, config: Record<string, unknown>): Promise<Mem0SearchResult>;
  getAll(config: Record<string, unknown>): Promise<Mem0SearchResult>;
  get(memoryId: string): Promise<Mem0GetResult | null>;
  delete(memoryId: string): Promise<unknown>;
  deleteAll(config: { userId: string }): Promise<unknown>;
}

export interface Mem0MemoryStoreOptions {
  infer?: boolean;
  threshold?: number;
}

export interface CreateMem0Options extends Mem0Options {
  dbPath: string;
  dimensions: number;
}

/**
 * mem0 OSS backend.
 *
 * mem0 owns its own SQLite files (vector store + optional history). The module
 * keeps one mem0 instance per `createRagModule` call. mem0 has no public close
 * method, so the handle is released when the process exits; do not create an
 * unbounded number of modules per process.
 */
export class Mem0MemoryStore implements MemoryBackend {
  private readonly client: Mem0Client;
  private readonly infer: boolean;
  private readonly threshold: number;

  constructor(client: Mem0Client, options: Mem0MemoryStoreOptions = {}) {
    this.client = client;
    this.infer = options.infer ?? true;
    this.threshold = options.threshold ?? 0.1;
  }

  async remember(userId: string, text: string): Promise<MemoryItem> {
    const owner = requireUserId(userId);
    const memoryText = text.trim().slice(0, 1000);
    if (!memoryText) {
      throw new Error("memory text is empty");
    }

    const result = await this.client.add(
      [{ role: "user", content: memoryText }],
      { userId: owner, infer: this.infer, metadata: { source: "open-mem-rag" } }
    );
    const first = result.results?.[0];

    return {
      id: String(first?.id ?? ""),
      text: first?.memory ?? memoryText,
      score: 1,
      distance: 0,
      createdAt: first?.createdAt ?? new Date().toISOString()
    };
  }

  async recall(userId: string, query: string, topK = 5): Promise<MemoryItem[]> {
    const owner = requireUserId(userId);
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const result = await this.client.search(cleanQuery, {
      topK: Math.max(1, Math.min(topK, 20)),
      filters: { user_id: owner },
      threshold: this.threshold
    });

    return (result.results ?? []).map((item) => {
      const score = clampScore(Number(item.score ?? 0));
      return {
        id: String(item.id ?? ""),
        text: item.memory ?? "",
        score,
        distance: Math.max(0, 1 - score),
        createdAt: item.createdAt ?? ""
      };
    });
  }

  async list(userId: string, topK = 100): Promise<MemoryItem[]> {
    const owner = requireUserId(userId);
    const result = await this.client.getAll({
      topK: Math.max(1, Math.min(topK, 500)),
      filters: { user_id: owner }
    });
    return (result.results ?? []).map((item) => ({
      id: String(item.id ?? ""),
      text: item.memory ?? "",
      score: 0,
      distance: 0,
      createdAt: item.createdAt ?? ""
    }));
  }

  async forget(userId: string, memoryId?: string | number): Promise<number> {
    const owner = requireUserId(userId);

    if (memoryId !== undefined) {
      const id = String(memoryId);
      const item = await this.client.get(id);
      if (!item) return 0;
      const itemOwner = item.user_id ?? item.metadata?.user_id;
      if (itemOwner && itemOwner !== owner) return 0;
      await this.client.delete(id);
      return 1;
    }

    await this.client.deleteAll({ userId: owner });
    return 1;
  }

  shouldAutoRemember(text: string): boolean {
    return isPreferenceStatement(text);
  }

  /** mem0 has no public close/dispose; the SQLite handle lives with the process. */
  async close(): Promise<void> {
    // Intentionally empty.
  }
}

export function createMem0MemoryStore(options: CreateMem0Options): Mem0MemoryStore {
  // mem0 defaults to anonymous telemetry; keep local deployment local.
  process.env.MEM0_TELEMETRY = "false";

  const { Memory } = require("mem0ai/oss") as {
    Memory: new (config?: Partial<MemoryConfig>) => Mem0Client;
  };

  const baseUrl = normalizeBaseUrl(options.baseUrl ?? "http://localhost:11434");
  const embedBaseUrl = normalizeBaseUrl(options.embedBaseUrl ?? baseUrl);
  const llmBaseUrl = normalizeBaseUrl(options.llmBaseUrl ?? baseUrl);
  const embedApiKey = options.embedApiKey ?? options.apiKey ?? "ollama";
  const llmApiKey = options.llmApiKey ?? options.apiKey ?? "ollama";
  const dimensions = options.dimensions;
  const mem0DbPath = options.dbPath;

  const config: Partial<MemoryConfig> = {
    embedder: {
      provider: "openai",
      config: {
        apiKey: embedApiKey,
        baseURL: toOpenAiV1(embedBaseUrl),
        model: options.embedModel ?? "bge-m3",
        embeddingDims: dimensions
      }
    },
    llm: {
      provider: "openai",
      config: {
        apiKey: llmApiKey,
        baseURL: toOpenAiV1(llmBaseUrl),
        model: options.chatModel ?? "qwen2.5:7b",
        temperature: 0.1
      }
    },
    vectorStore: {
      provider: "memory",
      config: {
        dbPath: mem0DbPath,
        dimension: dimensions
      }
    },
    customInstructions:
      options.customInstructions ?? "用中文提取和保存用户记忆，保持简洁。",
    ...(options.history === false
      ? { disableHistory: true }
      : {
          historyStore: {
            provider: "sqlite",
            config: { historyDbPath: mem0DbPath }
          }
        })
  };

  const client = new Memory(config);
  return new Mem0MemoryStore(client, {
    infer: options.infer ?? true,
    threshold: options.threshold ?? 0.1
  });
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

function toOpenAiV1(baseUrl: string): string {
  return baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
}