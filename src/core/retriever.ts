import type { BrainDatabase, FtsHit } from "./db.js";
import { RagError } from "./errors.js";
import type { ChineseTokenizer } from "./tokenizer.js";
import type { Embedder, RetrievalOptions, SearchOptions, Source } from "./types.js";

interface FusedEntry {
  source: Source;
  vectorRank?: number;
  ftsRank?: number;
  rrf: number;
}

export class Retriever {
  private readonly db: BrainDatabase;
  private readonly embedder: Embedder;
  private readonly tokenizer: ChineseTokenizer;
  private readonly options: RetrievalOptions;

  constructor(
    db: BrainDatabase,
    embedder: Embedder,
    tokenizer: ChineseTokenizer,
    options: RetrievalOptions
  ) {
    this.db = db;
    this.embedder = embedder;
    this.tokenizer = tokenizer;
    this.options = options;
  }

  async search(query: string, overrides?: SearchOptions): Promise<Source[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) throw new RagError("INVALID_INPUT", "query is empty");

    const topK = Math.max(1, Math.min(overrides?.topK ?? this.options.topK, 50));
    const maxDistance = overrides?.maxDistance ?? this.options.maxDistance;
    const candidateK = Math.max(topK, Math.ceil(topK * this.options.candidateMultiplier));

    let vector: Float32Array | null = null;
    let embeddingError: unknown = null;
    try {
      vector = await this.embedder.embed(cleanQuery);
      if (vector.length !== this.embedder.dimensions) {
        throw new Error(
          `embedder returned ${vector.length}-dimensional vector; expected ${this.embedder.dimensions}`
        );
      }
    } catch (error) {
      embeddingError = error;
      vector = null;
    }

    if (!vector && !this.options.hybrid) {
      throw new RagError(
        "EMBEDDING_FAILED",
        embeddingError instanceof Error ? embeddingError.message : String(embeddingError)
      );
    }

    const vectorSources = vector
      ? this.db.searchChunks(vector, candidateK, maxDistance)
      : [];

    if (!this.options.hybrid) {
      return vectorSources.slice(0, topK);
    }

    const ftsQuery = this.tokenizer.toFtsQuery(cleanQuery);
    let ftsHits: FtsHit[] = [];
    if (ftsQuery) {
      try {
        ftsHits = this.db.searchFts(ftsQuery, candidateK);
      } catch {
        // A malformed MATCH expression should degrade to vector-only search.
        ftsHits = [];
      }
    }

    if (vectorSources.length === 0 && ftsHits.length === 0) {
      if (embeddingError) {
        throw new RagError(
          "EMBEDDING_FAILED",
          embeddingError instanceof Error ? embeddingError.message : String(embeddingError)
        );
      }
      return [];
    }

    return this.fuse(vectorSources, ftsHits, topK);
  }

  private fuse(vectorSources: Source[], ftsHits: FtsHit[], topK: number): Source[] {
    const entries = new Map<number, FusedEntry>();
    const k = this.options.rrfK;

    vectorSources.forEach((source, index) => {
      const vectorRank = index + 1;
      entries.set(source.chunkId, {
        source,
        vectorRank,
        rrf: 1 / (k + vectorRank)
      });
    });

    ftsHits.forEach((hit, index) => {
      const ftsRank = index + 1;
      const existing = entries.get(hit.chunkId);
      if (existing) {
        existing.ftsRank = ftsRank;
        existing.rrf += 1 / (k + ftsRank);
        return;
      }

      entries.set(hit.chunkId, {
        source: {
          index: 0,
          chunkId: hit.chunkId,
          docId: hit.docId,
          docName: hit.docName,
          pageNo: hit.pageNo,
          headingPath: hit.headingPath,
          score: 0,
          distance: 1,
          text: hit.text,
          snippet: makeSnippet(hit.text)
        },
        ftsRank,
        rrf: 1 / (k + ftsRank)
      });
    });

    const fused = [...entries.values()].sort((a, b) => b.rrf - a.rrf).slice(0, topK);
    const maxRrf = fused[0]?.rrf ?? 1;

    return fused.map((entry, index) => {
      const score = entry.rrf / maxRrf;
      return {
        ...entry.source,
        index: index + 1,
        score,
        distance: Math.max(0, 1 - score),
        retrieval: {
          vectorRank: entry.vectorRank,
          ftsRank: entry.ftsRank,
          vectorScore: entry.source.score,
          rrfScore: entry.rrf
        }
      };
    });
  }
}

function makeSnippet(text: string): string {
  return text.length > 220 ? `${text.slice(0, 220)}…` : text;
}