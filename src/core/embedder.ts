import type { Embedder } from "./types.js";

function normalize(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
  return vector;
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const characters = Array.from(normalized.replace(/[\p{P}\p{S}\s]/gu, ""));
  const tokens = [...characters];
  for (let i = 0; i < characters.length - 1; i++) {
    tokens.push(`${characters[i]}${characters[i + 1]}`);
  }
  return tokens;
}

/**
 * Deterministic bag-of-characters embedder.
 *
 * It is not a semantic model. It exists so ingestion, retrieval, chat events,
 * and the HTTP adapter can be tested offline without Ollama. Texts that share
 * Chinese characters or bigrams land near each other, which is enough for
 * regression tests and local demos.
 */
export class HashEmbedder implements Embedder {
  readonly dimensions: number;

  constructor(dimensions = 1024) {
    if (!Number.isInteger(dimensions) || dimensions < 8) {
      throw new Error("HashEmbedder dimensions must be an integer >= 8");
    }
    this.dimensions = dimensions;
  }

  async embed(text: string): Promise<Float32Array> {
    return this.embedSync(text);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => this.embedSync(text));
  }

  private embedSync(text: string): Float32Array {
    const vector = new Float32Array(this.dimensions);
    const tokens = tokenize(text);
    for (const token of tokens) {
      const hash = fnv1a(token);
      const index = hash % this.dimensions;
      const sign = (hash & 0x80000000) === 0 ? 1 : -1;
      // Longer tokens (bigrams) carry a little more signal than single chars.
      vector[index] = (vector[index] ?? 0) + sign * (token.length > 1 ? 1.4 : 1);
    }
    return normalize(vector);
  }
}