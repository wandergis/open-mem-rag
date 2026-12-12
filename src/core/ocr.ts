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
  vlm?: OcrProvider;
  router?: OcrRouter;
  fallbackToVl?: boolean;
  /** off: never use VLM; fallback: only after classic/VL; complex: complex pages first. */
  vlmPolicy?: "off" | "fallback" | "complex";
}

type OcrBackend = "classic" | "vl" | "vlm";

/**
 * Route pages between classic OCR, PaddleOCR-VL, and VLM OCR.
 *
 * Default policy sends tables, formulas and complex layout to VL, simple scans
 * to classic OCR, and uses VLM only after the traditional backends fail. The
 * `complex` policy sends complex pages to VLM first; `off` disables VLM.
 */
export class RoutingOcrProvider implements OcrProvider {
  private readonly classic?: OcrProvider;
  private readonly vl?: OcrProvider;
  private readonly vlm?: OcrProvider;
  private readonly router: OcrRouter;
  private readonly fallbackToVl: boolean;
  private readonly vlmPolicy: "off" | "fallback" | "complex";

  constructor(options: RoutingOcrProviderOptions) {
    if (!options.classic && !options.vl && !options.vlm) {
      throw new Error("RoutingOcrProvider needs at least one backend");
    }
    this.classic = options.classic;
    this.vl = options.vl;
    this.vlm = options.vlm;
    this.router = options.router ?? defaultRouter;
    this.fallbackToVl = options.fallbackToVl ?? true;
    this.vlmPolicy = options.vlmPolicy ?? "fallback";
  }

  private provider(backend: OcrBackend): OcrProvider | undefined {
    if (backend === "classic") return this.classic;
    if (backend === "vl") return this.vl;
    return this.vlm;
  }

  private route(signal: OcrPageSignal): OcrBackend {
    const preferred = this.router(signal);
    const complex = Boolean(signal.hasTable || signal.hasFormula || signal.isComplex);

    if (preferred === "vlm" && this.vlm) return "vlm";

    if (complex) {
      if (this.vlmPolicy === "complex" && this.vlm) return "vlm";
      if (this.vl) return "vl";
      if (this.vlmPolicy !== "off" && this.vlm) return "vlm";
      if (this.classic) return "classic";
      return "vlm";
    }

    if (preferred === "vl" && this.vl) return "vl";
    if (this.classic) return "classic";
    if (this.vl) return "vl";
    return "vlm";
  }

  private fallbackChain(primary: OcrBackend): OcrBackend[] {
    const candidates: OcrBackend[] =
      primary === "classic"
        ? ["classic", this.fallbackToVl ? "vl" : null, "vlm"]
            .filter((item): item is OcrBackend => Boolean(item))
        : primary === "vl"
          ? ["vl", "vlm", "classic"]
          : ["vlm", "vl", "classic"];
    const chain: OcrBackend[] = [];
    for (const backend of candidates) {
      if (backend === "vlm" && this.vlmPolicy === "off" && primary !== "vlm") continue;
      if (!this.provider(backend) || chain.includes(backend)) continue;
      chain.push(backend);
    }
    return chain;
  }

  private async runChain(
    pages: number[],
    chain: OcrBackend[],
    request: OcrRequest
  ): Promise<OcrPageResult[]> {
    let remaining = [...pages];
    const results: OcrPageResult[] = [];
    let lastError: unknown;

    for (const backend of chain) {
      if (remaining.length === 0) break;
      const provider = this.provider(backend);
      if (!provider) continue;
      try {
        const batch = await provider.ocrPages({ ...request, pages: remaining });
        results.push(...batch);
        const returned = new Set(batch.map((result) => result.pageNo));
        remaining = remaining.filter((pageNo) => !returned.has(pageNo));
      } catch (error) {
        lastError = error;
      }
    }

    if (remaining.length > 0) {
      if (lastError instanceof RagError) throw lastError;
      throw new RagError(
        "OCR_FAILED",
        `OCR routing failed for pages ${remaining.join(", ")}`,
        { pages: remaining }
      );
    }
    return results;
  }

  async ocrPages(request: OcrRequest): Promise<OcrPageResult[]> {
    if (request.pages.length === 0) return [];

    const signals = new Map(request.signals?.map((signal) => [signal.pageNo, signal]));
    const groups: Record<OcrBackend, number[]> = {
      classic: [],
      vl: [],
      vlm: []
    };
    for (const pageNo of request.pages) {
      const signal = signals.get(pageNo) ?? { pageNo, needsOcr: true };
      groups[this.route(signal)].push(pageNo);
    }

    const results: OcrPageResult[] = [];
    for (const backend of ["classic", "vl", "vlm"] as const) {
      if (groups[backend].length === 0) continue;
      results.push(
        ...(await this.runChain(groups[backend], this.fallbackChain(backend), request))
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
  const vlm = config.vlm ? new VlmOcrProvider({ ...config.vlm }) : undefined;

  if (mode === "vlm") {
    if (!vlm) return null;
    const fallback =
      classic || vl
        ? new RoutingOcrProvider({
            classic,
            vl,
            fallbackToVl: config.fallbackToVl ?? true
          })
        : undefined;
    return fallback
      ? new VlmOcrProvider({ ...config.vlm!, fallback })
      : vlm;
  }
  if (mode === "classic") return classic ?? null;
  if (mode === "vl") return vl ?? null;
  if (!classic && !vl && !vlm) return null;
  if (!classic && !vl) return vlm!;
  if (!vlm) {
    if (classic && !vl) return classic;
    if (vl && !classic) return vl;
  }

  return new RoutingOcrProvider({
    classic,
    vl,
    vlm,
    vlmPolicy: config.autoVlm ?? "fallback",
    fallbackToVl: config.fallbackToVl ?? true
  });
}

function defaultRouter(signal: OcrPageSignal): OcrRoute {
  if (signal.hasFormula || signal.isComplex || signal.hasTable) return "vl";
  return "classic";
}