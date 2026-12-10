import type { Logger } from "./logger.js";
import type {
  ChatMessage,
  ChatModel,
  QueryRewriteInput,
  QueryRewriteMode,
  QueryRewriteOptions,
  QueryRewriteReason,
  QueryRewriteResult,
  QueryRewriter
} from "./types.js";

export interface ResolvedQueryRewriteOptions {
  mode: QueryRewriteMode;
  timeoutMs: number;
  maxHistoryTurns: number;
  maxQueryChars: number;
}

const DEFAULT_QUERY_REWRITE: ResolvedQueryRewriteOptions = {
  mode: "auto",
  timeoutMs: 3000,
  maxHistoryTurns: 4,
  maxQueryChars: 300
};

const REWRITE_SYSTEM_PROMPT = [
  "你是检索查询改写器。根据对话历史，把“当前问题”改写成一个独立、完整、适合中文检索的问题。",
  "",
  "要求：",
  "1. 补全指代和省略，保留产品名、型号、数字、时间、专有名词。",
  "2. 输出一条完整问题，通常 8 到 30 个汉字，必须包含对象和意图（如时效、价格、条件、流程）。",
  "3. 不要只输出关键词、单个名词或半个词；不要解释，不要引号。",
  "4. 只补全上下文，不添加历史中没有的事实。",
  "5. 不要补充当前问题未提到的型号、对象或条件；历史只用于补全指代。",
  "6. 只改写当前问题，不要把历史中的其他问题合并进来。",
  "7. 当前问题没有询问的属性（价格、库存、时长）不要补充，只补全省略的对象。",
  "8. 当前问题已经有对象时，不要把历史里的其他对象拼进来。",
  "",
  "示例：",
  "历史：用户问“退款政策包含哪些条件？”助手答“签收后 7 天内可无理由退款。”",
  "当前问题：那多久到账？",
  "输出：退款审核通过后多久到账？",
  "历史：用户问“退款政策包含哪些条件？”助手答“签收后 7 天内可无理由退款。”",
  "当前问题：那物流呢？",
  "输出：物流时效怎么计算？",
  "历史：用户问“P1 工单多久响应？”助手答“30 分钟内。”",
  "当前问题：P2 呢？",
  "输出：P2 工单多久响应？"
].join("\n");

const FOLLOW_UP_CUES =
  /(那|那么|这个|那个|它|他|她|上面|刚才|之前|还有|然后|所以|具体|继续|再|详细|展开|换成|改成)/;

export function resolveQueryRewrite(
  options?: QueryRewriteOptions
): ResolvedQueryRewriteOptions {
  const resolved = { ...DEFAULT_QUERY_REWRITE, ...options };
  if (resolved.mode !== "off" && resolved.mode !== "auto" && resolved.mode !== "always") {
    throw new Error('queryRewrite.mode must be "off", "auto", or "always"');
  }
  if (
    !Number.isInteger(resolved.timeoutMs) ||
    resolved.timeoutMs < 100 ||
    resolved.timeoutMs > 30_000
  ) {
    throw new Error("queryRewrite.timeoutMs must be an integer between 100 and 30000");
  }
  if (
    !Number.isInteger(resolved.maxHistoryTurns) ||
    resolved.maxHistoryTurns < 1 ||
    resolved.maxHistoryTurns > 20
  ) {
    throw new Error("queryRewrite.maxHistoryTurns must be an integer between 1 and 20");
  }
  if (
    !Number.isInteger(resolved.maxQueryChars) ||
    resolved.maxQueryChars < 20 ||
    resolved.maxQueryChars > 2000
  ) {
    throw new Error("queryRewrite.maxQueryChars must be an integer between 20 and 2000");
  }
  return resolved;
}

export function shouldRewriteQuery(query: string, history: ChatMessage[]): boolean {
  if (history.length === 0) return false;
  if (query.length > 40) return false;
  // Short questions in an existing conversation are usually elliptical
  // follow-ups; longer questions need an explicit cue.
  if (query.length <= 10) return true;
  return FOLLOW_UP_CUES.test(query);
}

const VERSION_PATTERN = /(标准版|专业版|企业版|基础版|旗舰版|免费版)/g;
const SKU_PATTERN = /\b[A-Za-z]{1,6}-\d{1,8}\b/g;
const NUMBER_PATTERN = /\d+(?:\.\d+)?/g;

export interface RewriteConsistency {
  ok: boolean;
  reason?: string;
}

/**
 * Rejects rewrites that move the question to a different product edition,
 * invent a SKU, or drop a number present in the original question.
 */
export function checkRewriteConsistency(
  original: string,
  rewritten: string
): RewriteConsistency {
  const originalVersions = uniqueMatches(original, VERSION_PATTERN);
  const rewrittenVersions = uniqueMatches(rewritten, VERSION_PATTERN);
  if (originalVersions.length > 0) {
    const added = rewrittenVersions.filter((version) => !originalVersions.includes(version));
    if (added.length > 0) {
      return { ok: false, reason: `changed edition to ${added.join(", ")}` };
    }
  }

  const originalSkus = uniqueMatches(original, SKU_PATTERN).map((sku) => sku.toUpperCase());
  const rewrittenSkus = uniqueMatches(rewritten, SKU_PATTERN).map((sku) => sku.toUpperCase());
  if (originalSkus.length > 0) {
    const added = rewrittenSkus.filter((sku) => !originalSkus.includes(sku));
    if (added.length > 0) {
      return { ok: false, reason: `added SKU ${added.join(", ")}` };
    }
  } else if (originalVersions.length > 0 && rewrittenSkus.length > 0) {
    return { ok: false, reason: `added SKU ${rewrittenSkus.join(", ")} to an edition question` };
  }

  const originalNumbers = uniqueMatches(original, NUMBER_PATTERN);
  if (originalNumbers.length > 0) {
    const rewrittenNumbers = uniqueMatches(rewritten, NUMBER_PATTERN);
    const missing = originalNumbers.filter((number) => !rewrittenNumbers.includes(number));
    if (missing.length > 0) {
      return { ok: false, reason: `dropped number ${missing.join(", ")}` };
    }
  }

  return { ok: true };
}

function uniqueMatches(text: string, pattern: RegExp): string[] {
  return [...new Set(text.match(pattern) ?? [])];
}

function mergesPreviousQuestion(
  original: string,
  rewritten: string,
  history: ChatMessage[]
): boolean {
  const previous = [...history].reverse().find((message) => message.role === "user")?.content;
  if (!previous) return false;
  const previousText = normalizeForCompare(previous);
  const originalText = normalizeForCompare(original);
  const rewrittenText = normalizeForCompare(rewritten);
  if (previousText.length < 8) return false;
  // Reusing the previous question is correct when the follow-up refers back
  // to the same object ("那退款呢"). A topic switch ("那物流呢") must not drag
  // the previous question along.
  if (sharesBigram(originalText, previousText)) return false;
  const anchor = previousText.slice(0, Math.min(12, previousText.length));
  return rewrittenText.includes(anchor) && !originalText.includes(anchor);
}

function sharesBigram(currentText: string, previousText: string): boolean {
  for (let index = 0; index + 2 <= previousText.length; index++) {
    if (currentText.includes(previousText.slice(index, index + 2))) return true;
  }
  return false;
}

function normalizeForCompare(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

/**
 * Rewrites follow-up questions with the same chat model used for answers.
 * It adds no model service and always falls back to the original query.
 */
export class LlmQueryRewriter implements QueryRewriter {
  constructor(
    private readonly chatModel: ChatModel,
    private readonly options: ResolvedQueryRewriteOptions,
    private readonly logger?: Logger
  ) {}

  async rewrite(input: QueryRewriteInput): Promise<QueryRewriteResult> {
    const query = input.query.trim();
    const history = input.history.filter(
      (message) => message.role === "user" || message.role === "assistant"
    );

    if (!query || this.options.mode === "off") {
      return unchanged(query, "skipped");
    }
    if (input.signal?.aborted) {
      return unchanged(query, "aborted");
    }
    if (this.options.mode === "auto" && !shouldRewriteQuery(query, history)) {
      return unchanged(query, "skipped");
    }

    const messages = buildRewriteMessages(query, history, this.options.maxHistoryTurns);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);
    const onAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      let raw = "";
      for await (const token of this.chatModel.stream(messages, {
        signal: controller.signal,
        temperature: 0,
        maxTokens: 128,
        reasoningEffort: "none"
      })) {
        if (controller.signal.aborted) break;
        raw += token;
        if (raw.length >= this.options.maxQueryChars * 4) break;
      }

      if (input.signal?.aborted) {
        return unchanged(query, "aborted");
      }
      if (timedOut) {
        return this.fallback(query, "timeout", "rewrite timed out");
      }

      const cleaned = cleanRewrite(raw, this.options.maxQueryChars);
      if (!cleaned || cleaned.length < 4) {
        return unchanged(query, "empty");
      }
      if (normalizeQuery(cleaned) === normalizeQuery(query)) {
        return unchanged(query, "unchanged");
      }

      const consistency = checkRewriteConsistency(query, cleaned);
      if (!consistency.ok) {
        this.logger?.warn("query rewrite rejected for entity mismatch", {
          original: truncate(query, 120),
          rewritten: truncate(cleaned, 120),
          reason: consistency.reason
        });
        return unchanged(query, "inconsistent");
      }

      if (mergesPreviousQuestion(query, cleaned, history)) {
        this.logger?.warn("query rewrite rejected for merging the previous question", {
          original: truncate(query, 120),
          rewritten: truncate(cleaned, 120)
        });
        return unchanged(query, "inconsistent");
      }

      this.logger?.debug("query rewritten", {
        original: truncate(query, 120),
        rewritten: truncate(cleaned, 120)
      });
      return { query: cleaned, changed: true, reason: "rewritten" };
    } catch (error) {
      if (input.signal?.aborted) {
        return unchanged(query, "aborted");
      }
      return this.fallback(
        query,
        timedOut ? "timeout" : "error",
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  private fallback(
    query: string,
    reason: QueryRewriteReason,
    error: string
  ): QueryRewriteResult {
    this.logger?.warn("query rewrite failed; using original query", {
      reason,
      error: truncate(error, 300)
    });
    return unchanged(query, reason);
  }
}

function buildRewriteMessages(
  query: string,
  history: ChatMessage[],
  maxHistoryTurns: number
): ChatMessage[] {
  const recent = history.slice(-maxHistoryTurns * 2).map((message) => ({
    role: message.role,
    content: truncate(message.content, 400)
  }));
  return [
    { role: "system", content: REWRITE_SYSTEM_PROMPT },
    ...recent,
    {
      role: "user",
      content: `当前问题：${query}\n请只输出改写后的检索查询。`
    }
  ];
}

function cleanRewrite(raw: string, maxChars: number): string {
  let text = raw.trim();
  if (!text) return "";

  text = text
    .replace(/^```[a-zA-Z0-9_-]*\s*/, "")
    .replace(/```$/, "")
    .trim();

  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return "";

  text = line
    .replace(
      /^(当前问题|改写(后|为)?|检索(查询|问题)?|独立(检索)?查询|查询)\s*[:：]\s*/,
      ""
    )
    .replace(/^["'“”‘’「」『』《》]+|["'“”‘’「」『』《》]+$/g, "")
    .trim();

  if (!text) return "";
  if (/^(抱歉|无法|不能|没有足够|无相关)/.test(text) && text.length < 40) {
    return "";
  }
  return text.slice(0, maxChars).trim();
}

function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().toLowerCase();
}

function unchanged(query: string, reason: QueryRewriteReason): QueryRewriteResult {
  return { query, changed: false, reason };
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 1))}…` : text;
}