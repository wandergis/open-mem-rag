import { cut_for_search } from "jieba-wasm";

export interface ChineseTokenizer {
  /** Words used for FTS5 indexing and query building. */
  tokenize(text: string): string[];
  /** Build a safe FTS5 MATCH expression. Returns null when there are no terms. */
  toFtsQuery(query: string): string | null;
}

const STOPWORDS = new Set([
  "的",
  "了",
  "和",
  "与",
  "及",
  "在",
  "是",
  "有",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "这",
  "那",
  "就",
  "也",
  "都",
  "而",
  "被",
  "把",
  "为",
  "对",
  "从",
  "到",
  "中",
  "上",
  "下",
  "以",
  "并",
  "或",
  "一个",
  "一种",
  "可以",
  "需要",
  "进行",
  "以及",
  "请",
  "吗",
  "呢",
  "啊",
  "吧"
]);

/**
 * Chinese word segmentation for keyword retrieval.
 *
 * Embeddings and chunk boundaries use characters, not words. Jieba is used
 * only to fill the FTS5 index and to build the keyword half of hybrid search.
 */
export class JiebaTokenizer implements ChineseTokenizer {
  tokenize(text: string): string[] {
    if (!text.trim()) return [];
    const words = cut_for_search(text, true);
    const codes = text.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) ?? [];
    return [...words, ...codes]
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token.length > 0 && /[\p{L}\p{N}]/u.test(token))
      .filter((token) => !STOPWORDS.has(token));
  }

  toFtsQuery(query: string): string | null {
    const unique = [...new Set(this.tokenize(query))];
    if (unique.length === 0) return null;
    return unique.map((token) => `"${token.replace(/"/g, '""')}"`).join(" OR ");
  }
}