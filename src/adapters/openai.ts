import type {
  ChatMessage,
  ChatModel,
  ChatStreamOptions
} from "../core/types.js";

export interface OpenAIChatModelOptions {
  baseUrl?: string;
  apiKey?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null };
    message?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  error?: { message?: string } | string;
}

/**
 * OpenAI-compatible chat client.
 *
 * Works with Magpie's `/v1/chat/completions`, vLLM, LM Studio, and any other
 * provider that speaks the OpenAI streaming format. Reasoning deltas are
 * ignored; only `delta.content` is emitted.
 */
export class OpenAIChatModel implements ChatModel {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly temperature: number;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: OpenAIChatModelOptions) {
    const baseUrl = (options.baseUrl ?? "http://127.0.0.1:3425").replace(/\/+$/, "");
    this.endpoint = baseUrl.endsWith("/v1")
      ? `${baseUrl}/chat/completions`
      : `${baseUrl}/v1/chat/completions`;
    this.apiKey = options.apiKey ?? "";
    this.model = options.model;
    this.temperature = options.temperature ?? 0.2;
    this.maxTokens = options.maxTokens ?? 1024;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.extraHeaders = options.extraHeaders ?? {};
  }

  async *stream(
    messages: ChatMessage[],
    options?: ChatStreamOptions
  ): AsyncIterable<string> {
    const signal = combineSignals(options?.signal, AbortSignal.timeout(this.timeoutMs));
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...this.extraHeaders
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const response = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: this.model,
        messages,
        stream: true,
        temperature: options?.temperature ?? this.temperature,
        max_tokens: options?.maxTokens ?? this.maxTokens,
        ...(options?.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
      }),
      signal
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`OpenAI-compatible chat failed: ${response.status} ${text.slice(0, 500)}`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) {
      // Some gateways ignore stream=true and return one JSON object.
      const payload = (await response.json()) as OpenAIChunk;
      const content = payload.choices?.[0]?.message?.content;
      if (content) yield content;
      return;
    }

    if (!response.body) throw new Error("OpenAI-compatible chat returned no body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line) continue;
          if (line === "data: [DONE]" || line === "data:[DONE]") return;
          if (!line.startsWith("data:")) continue;

          const json = line.slice(5).trim();
          if (!json) continue;
          const chunk = JSON.parse(json) as OpenAIChunk;
          if (chunk.error) {
            throw new Error(
              typeof chunk.error === "string"
                ? chunk.error
                : chunk.error.message ?? "OpenAI-compatible stream error"
            );
          }
          const content = chunk.choices?.[0]?.delta?.content;
          if (content) yield content;
          if (chunk.choices?.[0]?.finish_reason === "stop") return;
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

function combineSignals(signal: AbortSignal | undefined, timeout: AbortSignal): AbortSignal {
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  return signal;
}