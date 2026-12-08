import type { BrainDatabase } from "./db.js";
import { RagError } from "./errors.js";
import type { Embedder, RetrievalOptions, SearchOptions, Source } from "./types.js";

export class Retriever {
  private readonly db: BrainDatabase;
  private readonly embedder: Embedder;
  private readonly options: RetrievalOptions;

  constructor(db: BrainDatabase, embedder: Embedder, options: RetrievalOptions) {
    this.db = db;
    this.embedder = embedder;
    this.options = options;
  }

  async search(query: string, overrides?: SearchOptions): Promise<Source[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) throw new RagError("INVALID_INPUT", "query is empty");

    const topK = Math.max(1, Math.min(overrides?.topK ?? this.options.topK, 50));
    const maxDistance = overrides?.maxDistance ?? this.options.maxDistance;

    let vector: Float32Array;
    try {
      vector = await this.embedder.embed(cleanQuery);
    } catch (error) {
      throw new RagError(
        "EMBEDDING_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }

    if (vector.length !== this.embedder.dimensions) {
      throw new RagError(
        "EMBEDDING_FAILED",
        `embedder returned ${vector.length}-dimensional vector; expected ${this.embedder.dimensions}`
      );
    }

    return this.db.searchChunks(vector, topK, maxDistance);
  }
}