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
  "你是检索查询改写器。根据对话历史，把“当前问题”改写成一条独立、完整、适合中文检索的查询。",
  "",
  "规则：",
  "1. 只补全指代、省略和上下文，不添加历史中没有的事实。",
  "2. 保留产品名、型号、数字、时间、专有名词。",
  "3. 当前问题已经独立完整时，原样输出。",
  "4. 输出应包含具体对象和意图，避免只输出“物流”“退款”这类泛词。",
  "5. 只输出查询本身，不要解释、不要引号、不要“检索查询：”之类的前缀。",
  "",
  "示例：",
  "当前问题：那物流呢？",
  "输出：物流时效怎么计算？"
].join("\n");

const FOLLOW_UP_CUES =
  /(那|那么|这个|那个|它|他|她|上面|刚才|之前|还有|然后|所以|具体|继续|再|详细|展开|换成|改成)/;
const QUESTION_TAIL =
  /(呢|吗|怎么|多少|多久|为什么|如何|可以吗|是什么|有哪些|怎么办)/;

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
  if (FOLLOW_UP_CUES.test(query)) return true;
  return query.length <= 10 && QUESTION_TAIL.test(query);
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
        maxTokens: 96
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
      if (!cleaned) {
        return unchanged(query, "empty");
      }
      if (normalizeQuery(cleaned) === normalizeQuery(query)) {
        return unchanged(query, "unchanged");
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