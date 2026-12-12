import PQueue from "p-queue";
import { RagError } from "../core/errors.js";
import { cleanTableBreaks } from "../core/pdf-markdown.js";
import {
  renderPdfPagesToJpeg,
  type PdfiumRenderedPage
} from "../core/pdfium.js";
import type {
  OcrPageResult,
  OcrProvider,
  OcrRequest,
  VlmOcrConfig
} from "../core/types.js";

interface VlmChoice {
  message?: { content?: unknown };
  finish_reason?: string | null;
}

interface VlmResponse {
  choices?: VlmChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  error?: { message?: string };
}

export interface VlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
}

export interface VlmPageEvent {
  pageNo: number;
  elapsedMs: number;
  maxTokens: number;
  finishReason?: string;
  usage?: VlmUsage;
  error?: string;
}

export interface VlmOcrProviderOptions extends VlmOcrConfig {
  /** Classic/VL provider used when a page fails after VLM retries. */
  fallback?: OcrProvider;
  /** Injected for tests. Defaults to PDFium + JPEG rendering. */
  renderPages?: typeof renderPdfPagesToJpeg;
  /** Injected for tests. Defaults to global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Called after each page attempt; useful for token/latency metrics. */
  onPage?: (event: VlmPageEvent) => void;
}

const DEFAULT_PROMPT = `Transcribe the entire document page as a faithful GitHub Flavored Markdown fragment from top to bottom. Preserve the original language, reading order, headings, lists, tables, formulas, footnotes, captions, page numbers, and every readable word, number, and unit.

Table rules:
- A single visual table must become one continuous Markdown table with one header row and the same column count on every data row.
- Keep total, subtotal, section, shaded, and indented rows as data rows; never split them into a second table or a new header.
- Preserve every value in its original column. If the relationship is uncertain, use ordered plain text instead of inventing columns.

Visual rules:
- Describe charts, diagrams, and other non-text visuals only as blockquotes starting with "> [Visual]".
- Include the visual type, title, axes, legend, series, visible values, and trend.
- Do not use Markdown image syntax, Mermaid, ASCII art, SVG, or invented links.
- Do not summarize, translate, infer, or omit readable information. Mark unreadable content as "不可读".

Return only Markdown, without metadata, commentary, or enclosing code fences.`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toUsage(usage: VlmResponse["usage"]): VlmUsage | undefined {
  if (!usage) return undefined;
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens
  };
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

/** Some providers wrap Markdown in a fenced block despite the prompt. */
function stripOuterFence(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("```") || !trimmed.endsWith("```")) return trimmed;
  const firstLineEnd = trimmed.indexOf("\n");
  if (firstLineEnd < 0) return trimmed;
  return trimmed.slice(firstLineEnd + 1, -3).trim();
}

/**
 * Page-level OCR through an OpenAI-compatible vision model.
 *
 * PDF pages are rendered with PDFium at a bounded resolution, sent as JPEG
 * data URLs, and transcribed to Markdown. Retries handle empty/truncated
 * responses; optional classic/VL fallback keeps failed pages from being lost.
 */
export class VlmOcrProvider implements OcrProvider {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly dpi: number;
  private readonly maxDimension: number;
  private readonly maxTokens: number;
  private readonly reasoningEffort?: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly prompt: string;
  private readonly fallback?: OcrProvider;
  private readonly renderPages: typeof renderPdfPagesToJpeg;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly queue: PQueue;
  private readonly onPage?: (event: VlmPageEvent) => void;

  constructor(options: VlmOcrProviderOptions) {
    this.baseUrl = options.baseUrl
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/, "");
    this.model = options.model.trim();
    if (!this.baseUrl || !this.model) {
      throw new RagError("OCR_FAILED", "VLM OCR requires baseUrl and model");
    }
    this.apiKey = options.apiKey;
    this.dpi = options.dpi ?? 150;
    this.maxDimension = options.maxDimension ?? 1800;
    this.maxTokens = options.maxTokens ?? 8192;
    this.reasoningEffort =
      options.reasoningEffort && options.reasoningEffort !== "none"
        ? options.reasoningEffort
        : undefined;
    this.temperature = options.temperature ?? 0;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 1);
    this.prompt = options.prompt?.trim() || DEFAULT_PROMPT;
    this.fallback = options.fallback;
    this.renderPages = options.renderPages ?? renderPdfPagesToJpeg;
    this.fetchImpl = options.fetch ?? fetch;
    this.queue = new PQueue({ concurrency: Math.max(1, options.concurrency ?? 2) });
    this.onPage = options.onPage;
  }

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    const pages = [...new Set(request.pages)].sort((a, b) => a - b);
    if (pages.length === 0) return [];

    const images = await this.renderPages(request.pdf, pages, {
      dpi: this.dpi,
      maxDimension: this.maxDimension,
      quality: 85
    });
    const byPage = new Map(images.map((image) => [image.pageNo, image]));
    for (const pageNo of pages) {
      if (!byPage.has(pageNo)) {
        throw new RagError("OCR_FAILED", `VLM renderer returned no image for page ${pageNo}`, {
          pages: [pageNo]
        });
      }
    }

    const outcomes = await Promise.all(
      pages.map((pageNo) =>
        this.queue.add(async () => {
          try {
            return {
              pageNo,
              result: await this.transcribe(byPage.get(pageNo)!),
              error: null as Error | null
            };
          } catch (error) {
            return {
              pageNo,
              result: null,
              error: error instanceof Error ? error : new Error(String(error))
            };
          }
        })
      )
    );

    const results = outcomes
      .map((outcome) => outcome.result)
      .filter((result): result is OcrPageResult => result !== null);
    const failures = outcomes.filter((outcome) => outcome.error);

    if (failures.length > 0) {
      if (!this.fallback) {
        throw new RagError(
          "OCR_FAILED",
          `VLM OCR failed for pages ${failures.map((failure) => failure.pageNo).join(", ")}: ${
            failures[0]?.error?.message ?? "unknown error"
          }`,
          { pages: failures.map((failure) => failure.pageNo) }
        );
      }

      const failedPages = failures.map((failure) => failure.pageNo);
      const fallbackResults = await this.fallback.ocrPages({
        pdf: request.pdf,
        pages: failedPages,
        signals: request.signals?.filter((signal) => failedPages.includes(signal.pageNo))
      });
      const fallbackByPage = new Map(
        fallbackResults.map((result) => [result.pageNo, result])
      );
      for (const failure of failures) {
        const fallback = fallbackByPage.get(failure.pageNo);
        if (!fallback) {
          throw new RagError(
            "OCR_FAILED",
            `VLM and fallback OCR both failed for page ${failure.pageNo}`,
            { pages: [failure.pageNo] }
          );
        }
        results.push({
          ...fallback,
          warnings: [
            ...(fallback.warnings ?? []),
            `vlm fallback: ${failure.error?.message ?? "unknown error"}`
          ]
        });
      }
    }

    return results.sort((a, b) => a.pageNo - b.pageNo);
  }

  private async transcribe(page: PdfiumRenderedPage): Promise<OcrPageResult> {
    const dataUrl = `data:image/jpeg;base64,${page.data.toString("base64")}`;
    const started = Date.now();
    let maxTokens = this.maxTokens;
    let lastError = "no response";

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.callModel(dataUrl, maxTokens);
        const content = contentText(response.choices?.[0]?.message?.content).trim();
        const finish = response.choices?.[0]?.finish_reason;
        if (content && finish !== "length") {
          this.onPage?.({
            pageNo: page.pageNo,
            elapsedMs: Date.now() - started,
            maxTokens,
            finishReason: finish ?? undefined,
            usage: toUsage(response.usage)
          });
          return {
            pageNo: page.pageNo,
            markdown: cleanTableBreaks(stripOuterFence(content)).trim(),
            provider: "vlm",
            warnings: []
          };
        }
        lastError =
          finish === "length"
            ? `truncated at ${maxTokens} output tokens`
            : "empty content";
        if (finish === "length" && maxTokens < 16_384) {
          maxTokens = Math.min(16_384, maxTokens * 2);
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }

      if (attempt < this.maxRetries) {
        await sleep(500 * (attempt + 1));
      }
    }

    this.onPage?.({
      pageNo: page.pageNo,
      elapsedMs: Date.now() - started,
      maxTokens,
      error: lastError
    });
    throw new RagError(
      "OCR_FAILED",
      `VLM failed for page ${page.pageNo}: ${lastError}`,
      { pages: [page.pageNo] }
    );
  }

  private async callModel(dataUrl: string, maxTokens: number): Promise<VlmResponse> {
    const headers: Record<string, string> = {
      "content-type": "application/json"
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          temperature: this.temperature,
          max_tokens: maxTokens,
          ...(this.reasoningEffort
            ? { reasoning_effort: this.reasoningEffort }
            : {}),
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: this.prompt },
                { type: "image_url", image_url: { url: dataUrl } }
              ]
            }
          ]
        }),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      throw new RagError(
        "OCR_FAILED",
        `VLM request failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new RagError(
        "OCR_FAILED",
        `VLM returned ${response.status}: ${detail.slice(0, 400)}`
      );
    }

    let payload: VlmResponse;
    try {
      payload = (await response.json()) as VlmResponse;
    } catch {
      throw new RagError("OCR_FAILED", "VLM returned invalid JSON");
    }
    if (payload.error?.message) {
      throw new RagError("OCR_FAILED", `VLM error: ${payload.error.message}`);
    }
    return payload;
  }
}