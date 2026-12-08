import type { BrainDatabase } from "./db.js";
import { RagError } from "./errors.js";
import { sha256 } from "./hash.js";
import type { Embedder, MemoryBackend, MemoryItem } from "./types.js";

export interface MemoryStoreOptions {
  maxDistance?: number;
}

/** Shared preference heuristic used by both memory backends. */
export function isPreferenceStatement(text: string): boolean {
  return /我(?:喜欢|偏好|习惯|希望|要求|通常|一般)|请记住|记住我|以后(?:都|请|不要)|always|i (?:prefer|like|want)/i.test(
    text
  );
}

/**
 * Lightweight per-user memory.
 *
 * This intentionally does not use mem0. It stores explicit memories and a
 * small set of preference sentences, scoped by user id, in the same SQLite
 * database as the knowledge base.
 */
export class MemoryStore implements MemoryBackend {
  private readonly db: BrainDatabase;
  private readonly embedder: Embedder;
  private readonly maxDistance: number;

  constructor(db: BrainDatabase, embedder: Embedder, options?: MemoryStoreOptions) {
    this.db = db;
    this.embedder = embedder;
    this.maxDistance = options?.maxDistance ?? 0.8;
  }

  async remember(userId: string, text: string): Promise<MemoryItem> {
    const normalizedUserId = requireUserId(userId);
    const memoryText = text.trim().slice(0, 1000);
    if (!memoryText) {
      throw new RagError("INVALID_INPUT", "memory text is empty");
    }

    const hash = sha256(memoryText);
    const existing = this.db.getMemoryByHash(normalizedUserId, hash);
    if (existing) {
      return {
        id: String(existing.id),
        text: existing.text,
        score: 1,
        distance: 0,
        createdAt: existing.created_at
      };
    }

    const vector = await this.embed(memoryText);
    const id = this.db.insertMemory({
      userId: normalizedUserId,
      text: memoryText,
      hash,
      vector
    });

    return {
      id: String(id),
      text: memoryText,
      score: 1,
      distance: 0,
      createdAt: new Date().toISOString()
    };
  }

  async recall(userId: string, query: string, topK = 5): Promise<MemoryItem[]> {
    const normalizedUserId = requireUserId(userId);
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const vector = await this.embed(cleanQuery);
    return this.db.searchMemories(
      normalizedUserId,
      vector,
      Math.max(1, Math.min(topK, 20)),
      this.maxDistance
    );
  }

  async list(userId: string, topK = 100): Promise<MemoryItem[]> {
    return this.db.listMemories(requireUserId(userId), Math.max(1, Math.min(topK, 500)));
  }

  async forget(userId: string, memoryId?: string | number): Promise<number> {
    let numericId: number | undefined;
    if (memoryId !== undefined) {
      numericId = typeof memoryId === "number" ? memoryId : Number(memoryId);
      if (!Number.isInteger(numericId)) return 0;
    }
    return this.db.forget(requireUserId(userId), numericId);
  }

  /** Heuristic: only explicit preference statements become memories. */
  shouldAutoRemember(text: string): boolean {
    return isPreferenceStatement(text);
  }

  private async embed(text: string): Promise<Float32Array> {
    try {
      const vector = await this.embedder.embed(text);
      if (vector.length !== this.embedder.dimensions) {
        throw new Error(
          `embedder returned ${vector.length}-dimensional vector; expected ${this.embedder.dimensions}`
        );
      }
      return vector;
    } catch (error) {
      throw new RagError(
        "EMBEDDING_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
}

export function requireUserId(userId: string): string {
  const value = userId?.trim();
  if (!value) throw new RagError("INVALID_INPUT", "userId is required for memory operations");
  if (value.length > 200) throw new RagError("INVALID_INPUT", "userId is too long");
  return value;
}