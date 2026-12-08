import type { ChatMessage, ChatModel, ChatStreamOptions } from "./types.js";

/**
 * Deterministic chat model for tests and local demos.
 *
 * It looks for `REFERENCE_DOCS_JSON:` in the system prompt and, when present,
 * answers with a short grounded sentence plus a `[1]` citation. This makes the
 * SSE event order and citation validation testable without an LLM.
 */
export class MockChatModel implements ChatModel {
  private readonly answerBuilder: (messages: ChatMessage[]) => string;
  private readonly chunkSize: number;

  constructor(options?: {
    answer?: (messages: ChatMessage[]) => string;
    chunkSize?: number;
  }) {
    this.answerBuilder = options?.answer ?? defaultAnswer;
    this.chunkSize = options?.chunkSize ?? 6;
  }

  async *stream(
    messages: ChatMessage[],
    options?: ChatStreamOptions
  ): AsyncIterable<string> {
    if (options?.signal?.aborted) return;
    const answer = this.answerBuilder(messages);
    for (let index = 0; index < answer.length; index += this.chunkSize) {
      if (options?.signal?.aborted) return;
      yield answer.slice(index, index + this.chunkSize);
    }
  }
}

function defaultAnswer(messages: ChatMessage[]): string {
  const system = messages.find((message) => message.role === "system")?.content ?? "";
  const user = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  const hasDocs = /REFERENCE_DOCS_JSON:\s*\[(?!\])/.test(system);
  const hasMemories = /USER_MEMORY_JSON:\s*\[(?!\])/.test(system);

  if (hasDocs) {
    return `根据参考文档，${user} 的答案见第 1 条资料 [1]。`;
  }
  if (hasMemories) {
    return `结合你的偏好：${user} 的答案需要进一步补充文档资料。`;
  }
  return `没有检索到相关文档，暂时无法回答“${user}”。`;
}