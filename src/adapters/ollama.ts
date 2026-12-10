import type {
  ChatMessage,
  ChatModel,
  ChatStreamOptions,
  Embedder
} from "../core/types.js";

export interface OllamaEmbedderOptions {
  baseUrl?: string;
  model?: string;
  dimensions?: number;
  batchSize?: number;
  timeoutMs?: number;
  /** Timeout for multi-input ingest batches; single query embeddings use timeoutMs. */
  batchTimeoutMs?: number;
  /** Retries for network failures and 5xx responses. */
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface OllamaChatModelOptions {
  baseUrl?: string;
  model?: string;
  numCtx?: number;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  keepAlive?: string;
}

interface OllamaEmbedResponse {
  embeddings?: number[][];
  embedding?: number[];
}

interface OllamaChatChunk {
  message?: { role?: string; content?: string };
  done?: boolean;
  error?: string;
}

export class OllamaEmbedder implements Embedder {
  readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly batchSize: number;
  private readonly timeoutMs: number;
  private readonly batchTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;

  constructor(options: OllamaEmbedderOptions = {}) {
    this.baseUrl = trimBaseUrl(options.baseUrl ?? "http://localhost:11434");
    this.model = options.model ?? "bge-m3";
    this.dimensions = options.dimensions ?? 1024;
    this.batchSize = Math.max(1, options.batchSize ?? 32);
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.batchTimeoutMs = options.batchTimeoutMs ?? 180_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 1);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 500);
  }

  async embed(text: string): Promise<Float32Array> {
    const [vector] = await this.embedBatch([text]);
    if (!vector) throw new Error("Ollama returned no embedding");
    return vector;
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    const vectors: Float32Array[] = [];
    for (let start = 0; start < texts.length; start += this.batchSize) {
      const batch = texts.slice(start, start + this.batchSize);
      const response = await this.post<OllamaEmbedResponse>(
        "/api/embed",
        {
          model: this.model,
          input: batch
        },
        batch.length > 1 ? this.batchTimeoutMs : this.timeoutMs
      );
      const embeddings = response.embeddings;
      if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
        throw new Error(
          `Ollama expected ${batch.length} embeddings, received ${embeddings?.length ?? 0}`
        );
      }
      for (const embedding of embeddings) {
        if (!Array.isArray(embedding) || embedding.length !== this.dimensions) {
          throw new Error(
            `Ollama returned ${embedding?.length ?? 0}-dimensional embedding; expected ${this.dimensions}`
          );
        }
        vectors.push(Float32Array.from(embedding));
      }
    }
    return vectors;
  }

  private async post<T>(path: string, body: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt === this.maxRetries) throw lastError;
        await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * (attempt + 1)));
        continue;
      }

      if (!response.ok) {
        const text = await response.text();
        const error = new Error(
          `Ollama ${path} failed: ${response.status} ${text.slice(0, 500)}`
        );
        if (response.status < 500 || attempt === this.maxRetries) throw error;
        lastError = error;
      } else {
        return (await response.json()) as T;
      }

      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * (attempt + 1)));
    }
    throw lastError ?? new Error(`Ollama ${path} failed`);
  }
}

export class OllamaChatModel implements ChatModel {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly numCtx: number;
  private readonly temperature: number;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly keepAlive?: string;

  constructor(options: OllamaChatModelOptions = {}) {
    this.baseUrl = trimBaseUrl(options.baseUrl ?? "http://localhost:11434");
    this.model = options.model ?? "qwen2.5:7b";
    this.numCtx = options.numCtx ?? 8192;
    this.temperature = options.temperature ?? 0.2;
    this.maxTokens = options.maxTokens ?? 1024;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.keepAlive = options.keepAlive;
  }

  async *stream(
    messages: ChatMessage[],
    options?: ChatStreamOptions
  ): AsyncIterable<string> {
    const signal = combineSignals(options?.signal, AbortSignal.timeout(this.timeoutMs));

    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        messages,
        stream: true,
        ...(this.keepAlive ? { keep_alive: this.keepAlive } : {}),
        options: {
          num_ctx: this.numCtx,
          temperature: options?.temperature ?? this.temperature,
          num_predict: options?.maxTokens ?? this.maxTokens
        }
      }),
      signal
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Ollama /api/chat failed: ${response.status} ${text.slice(0, 500)}`);
    }
    if (!response.body) {
      throw new Error("Ollama /api/chat returned no response body");
    }

    const decoder = new TextDecoder();
    let buffer = "";

    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          const parsed = JSON.parse(line) as OllamaChatChunk;
          if (parsed.error) throw new Error(`Ollama error: ${parsed.error}`);
          const content = parsed.message?.content;
          if (content) yield content;
          if (parsed.done) return;
        }
        newline = buffer.indexOf("\n");
      }
    }

    const tail = buffer.trim();
    if (tail) {
      const parsed = JSON.parse(tail) as OllamaChatChunk;
      if (parsed.error) throw new Error(`Ollama error: ${parsed.error}`);
      const content = parsed.message?.content;
      if (content) yield content;
    }
  }
}

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

function combineSignals(signal: AbortSignal | undefined, timeout: AbortSignal): AbortSignal {
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([signal, timeout]);
  }
  return signal;
}