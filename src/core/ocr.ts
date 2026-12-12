import PQueue from "p-queue";
import { VlmOcrProvider } from "../adapters/vlm-ocr.js";
import { RagError } from "./errors.js";
import type {
  OcrConfig,
  OcrPageResult,
  OcrPageSignal,
  OcrProvider,
  OcrRequest,
  OcrRoute,
  OcrRouter
} from "./types.js";

export interface HttpOcrProviderOptions {
  url: string;
  mode: OcrRoute;
  timeoutMs?: number;
  maxPagesPerRequest?: number;
  concurrency?: number;
  maxQueueSize?: number;
  headers?: Record<string, string>;
}

interface OcrHttpResponse {
  pages?: Array<{
    pageNo?: number;
    markdown?: string;
    provider?: OcrRoute;
    confidence?: number;
    warnings?: string[];
  }>;
}

/**
 * HTTP client for a PaddleOCR/PP-Structure or PaddleOCR-VL sidecar.
 *
 * The sidecar receives the PDF and a page range, and returns page-level
 * Markdown. Keeping rendering and layout inside the sidecar lets the Node
 * process stay free of OCR models and PDFium.
 */
export class HttpOcrProvider implements OcrProvider {
  private readonly url: string;
  private readonly mode: OcrRoute;
  private readonly timeoutMs: number;
  private readonly maxPagesPerRequest: number;
  private readonly headers: Record<string, string>;
  private readonly queue: PQueue;
  private readonly maxQueueSize: number;

  constructor(options: HttpOcrProviderOptions) {
    this.url = options.url.replace(/\/+$/, "");
    this.mode = options.mode;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxPagesPerRequest = Math.max(1, options.maxPagesPerRequest ?? 4);
    this.headers = options.headers ?? {};
    this.queue = new PQueue({ concurrency: Math.max(1, options.concurrency ?? 1) });
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 64);
  }

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    if (request.pages.length === 0) return [];

    const results: OcrPageResult[] = [];
    for (let start = 0; start < request.pages.length; start += this.maxPagesPerRequest) {
      const pages = request.pages.slice(start, start + this.maxPagesPerRequest);
      const signals = request.signals?.filter((signal) => pages.includes(signal.pageNo));
      if (this.queue.size >= this.maxQueueSize) {
        throw new RagError("OCR_FAILED", `OCR ${this.mode} queue is full`, { pages });
      }
      const batch = await this.queue.add(() =>
        this.requestBatch(request.pdf, pages, signals)
      );
      results.push(...batch);
    }

    return results.sort((a, b) => a.pageNo - b.pageNo);
  }

  private async requestBatch(
    pdf: Buffer,
    pages: number[],
    signals: OcrPageSignal[] | undefined
  ): Promise<OcrPageResult[]> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...this.headers
      },
      body: JSON.stringify({
        pdf: pdf.toString("base64"),
        pages,
        mode: this.mode,
        signals
      }),
      signal: AbortSignal.timeout(this.timeoutMs)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new RagError(
        "OCR_FAILED",
        `OCR ${this.mode} failed: ${response.status} ${text.slice(0, 500)}`,
        { pages }
      );
    }

    const payload = (await response.json()) as OcrHttpResponse;
    const byPage = new Map<number, OcrPageResult>();
    for (const item of payload.pages ?? []) {
      if (
        typeof item.pageNo !== "number" ||
        !pages.includes(item.pageNo) ||
        typeof item.markdown !== "string"
      ) {
        continue;
      }
      byPage.set(item.pageNo, {
        pageNo: item.pageNo,
        markdown: item.markdown,
        provider: item.provider ?? this.mode,
        confidence: item.confidence,
        warnings: item.warnings
      });
    }

    for (const pageNo of pages) {
      if (!byPage.has(pageNo)) {
        throw new RagError("OCR_FAILED", `OCR ${this.mode} returned no content for page ${pageNo}`, {
          pages: [pageNo]
        });
      }
    }

    return pages.map((pageNo) => byPage.get(pageNo)!);
  }
}

export interface RoutingOcrProviderOptions {
  classic?: OcrProvider;
  vl?: OcrProvider;
  router?: OcrRouter;
  fallbackToVl?: boolean;
}

/**
 * Route pages between classic OCR and PaddleOCR-VL.
 *
 * Default policy sends tables, formulas and complex layout to VL, and simple
 * scans to classic OCR. If classic fails, VL can be used as a fallback.
 */
export class RoutingOcrProvider implements OcrProvider {
  private readonly classic?: OcrProvider;
  private readonly vl?: OcrProvider;
  private readonly router: OcrRouter;
  private readonly fallbackToVl: boolean;

  constructor(options: RoutingOcrProviderOptions) {
    if (!options.classic && !options.vl) {
      throw new Error("RoutingOcrProvider needs at least one backend");
    }
    this.classic = options.classic;
    this.vl = options.vl;
    this.router = options.router ?? defaultRouter;
    this.fallbackToVl = options.fallbackToVl ?? true;
  }

  private route(signal: OcrPageSignal): "classic" | "vl" {
    const preferred = this.router(signal);
    if (preferred === "vl" || preferred === "vlm") {
      return this.vl ? "vl" : "classic";
    }
    return this.classic ? "classic" : "vl";
  }

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    if (request.pages.length === 0) return [];

    const signals = new Map(request.signals?.map((signal) => [signal.pageNo, signal]));
    const groups: Record<"classic" | "vl", number[]> = { classic: [], vl: [] };
    for (const pageNo of request.pages) {
      const signal = signals.get(pageNo) ?? { pageNo, needsOcr: true };
      groups[this.route(signal)].push(pageNo);
    }

    const results: OcrPageResult[] = [];
    if (groups.classic.length > 0) {
      try {
        results.push(
          ...(await this.classic!.ocrPages({
            ...request,
            pages: groups.classic
          }))
        );
      } catch (error) {
        if (!this.fallbackToVl || !this.vl) throw error;
        results.push(
          ...(await this.vl.ocrPages({
            ...request,
            pages: groups.classic
          }))
        );
      }
    }

    if (groups.vl.length > 0) {
      results.push(
        ...(await this.vl!.ocrPages({
          ...request,
          pages: groups.vl
        }))
      );
    }

    const byPage = new Map(results.map((result) => [result.pageNo, result]));
    for (const pageNo of request.pages) {
      if (!byPage.has(pageNo)) {
        throw new RagError("OCR_FAILED", `OCR routing returned no content for page ${pageNo}`, {
          pages: [pageNo]
        });
      }
    }

    return request.pages.map((pageNo) => byPage.get(pageNo)!);
  }
}

export function createOcrProvider(config: OcrConfig): OcrProvider | null {
  const mode = config.provider ?? "auto";
  if (mode === "none") return null;

  const classic = config.classicUrl
    ? new HttpOcrProvider({
        url: config.classicUrl,
        mode: "classic",
        timeoutMs: config.timeoutMs,
        maxPagesPerRequest: config.maxPagesPerRequest,
        concurrency: config.classicConcurrency,
        maxQueueSize: config.maxQueueSize,
        headers: config.headers
      })
    : undefined;
  const vl = config.vlUrl
    ? new HttpOcrProvider({
        url: config.vlUrl,
        mode: "vl",
        timeoutMs: config.timeoutMs,
        maxPagesPerRequest: config.maxPagesPerRequest,
        concurrency: config.vlConcurrency,
        maxQueueSize: config.maxQueueSize,
        headers: config.headers
      })
    : undefined;

  if (mode === "vlm") {
    if (!config.vlm) return null;
    const fallback =
      classic || vl
        ? new RoutingOcrProvider({
            classic,
            vl,
            fallbackToVl: config.fallbackToVl ?? true
          })
        : undefined;
    return new VlmOcrProvider({ ...config.vlm, fallback });
  }
  if (mode === "classic") return classic ?? null;
  if (mode === "vl") return vl ?? null;
  if (!classic && !vl) return null;
  if (classic && !vl) return classic;
  if (vl && !classic) return vl;

  return new RoutingOcrProvider({
    classic,
    vl,
    fallbackToVl: config.fallbackToVl ?? true
  });
}

function defaultRouter(signal: OcrPageSignal): OcrRoute {
  if (signal.hasFormula || signal.isComplex || signal.hasTable) return "vl";
  return "classic";
}