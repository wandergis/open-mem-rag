import { basename, extname } from "node:path";
import { formatFromBytes, formatFromExtension, toMarkdownBytes } from "@firecrawl/anydoc";
import { chunkMarkdown, resolveChunkOptions } from "./chunker.js";
import type { BrainDatabase } from "./db.js";
import { mapAnyDocError, OcrRequiredError, RagError } from "./errors.js";
import { sha256 } from "./hash.js";
import type { Logger } from "./logger.js";
import { normalizeMarkdown } from "./normalize.js";
import {
  findLowTextPages,
  pagesToMarkdown,
  splitMarkdownPages
} from "./pdf-markdown.js";
import { getPdfPageCount } from "./pdfium.js";
import { isWikiFilename, parseWikiNote } from "./wiki.js";
import type { ChineseTokenizer } from "./tokenizer.js";
import type {
  Chunk,
  ChunkOptions,
  Embedder,
  IngestInput,
  IngestResult,
  OcrPageResult,
  OcrPageSignal,
  OcrProvider,
  PdfInspector,
  PdfParser
} from "./types.js";

type AnyDocFormat = NonNullable<ReturnType<typeof formatFromBytes>>;

export interface IngestDependencies {
  db: BrainDatabase;
  embedder: Embedder;
  tokenizer: ChineseTokenizer;
  pdfInspector: PdfInspector | null;
  pdfParser: PdfParser | null;
  ocrProvider: OcrProvider | null;
  routeComplexPages: boolean;
  ocrAllPages: boolean;
  logger: Logger;
  onScannedPages: "reject" | "skip" | "ocr";
  maxUploadBytes: number;
  maxPdfPages: number;
  chunking: Partial<ChunkOptions>;
}

interface ExtractedDocument {
  markdown: string;
  pageCount: number | null;
  skippedPages: number[];
  warnings: string[];
}

export async function ingestDocument(
  deps: IngestDependencies,
  input: IngestInput
): Promise<IngestResult> {
  const { db, embedder, pdfInspector, logger } = deps;
  const name = basename(input.filename || "unnamed");
  const data = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data);

  if (data.length === 0) {
    throw new RagError("EMPTY_DOCUMENT", "file is empty");
  }
  if (data.length > deps.maxUploadBytes) {
    throw new RagError(
      "DOCUMENT_TOO_LARGE",
      `file is ${data.length} bytes; limit is ${deps.maxUploadBytes}`
    );
  }

  const contentFormat = formatFromBytes(data);
  const binary = looksBinary(data);
  const plainText =
    isPlainTextDocument(name, input.mime) && !contentFormat && !binary;

  const hash = sha256(data);
  const existing = db.getDocByHash(hash);
  if (existing) {
    if (plainText) {
      const markdown = extractPlainText(data, name).markdown;
      if (!db.getSourceNote(existing.id)) {
        db.upsertSourceNote({
          docId: existing.id,
          markdown,
          parser: "text",
          pageCount: null
        });
      }
      if (isWikiFilename(name) && !db.getWikiNote(existing.id)) {
        const parsed = parseWikiNote(existing.id, name, markdown);
        db.upsertWikiNote(parsed.note, parsed.links);
      }
    }
    return {
      docId: existing.id,
      name: existing.name,
      pages: existing.page_count,
      chunks: db.countChunksByDoc(existing.id),
      warnings: [],
      skippedPages: [],
      deduped: true
    };
  }

  let extracted: ExtractedDocument;
  let sourceParser = "text";
  if (plainText) {
    extracted = extractPlainText(data, name);
  } else {
    if (!contentFormat && binary) {
      throw new RagError(
        "UNSUPPORTED_FORMAT",
        `unsupported binary document: ${name}`
      );
    }
    const format =
      contentFormat ?? formatFromExtension(extname(name).toLowerCase());
    if (!format) {
      throw new RagError("UNSUPPORTED_FORMAT", `unsupported document format: ${name}`);
    }
    if (format === "pdf" && !hasPdfHeader(data)) {
      throw new RagError(
        "UNSUPPORTED_FORMAT",
        `file has a PDF name but its content is not a PDF: ${name}`
      );
    }
    sourceParser =
      format === "pdf"
        ? deps.pdfParser
          ? (deps.pdfParser.name ?? "pdf-parser")
          : "pdf-inspector"
        : "anydoc";
    extracted =
      format === "pdf"
        ? deps.pdfParser
          ? await extractWithParser(deps, deps.pdfParser, data, name, deps.maxPdfPages)
          : await extractPdf(deps, data, format)
        : await extractNonPdf(data, format, logger);
  }

  const markdown = normalizeMarkdown(extracted.markdown);
  if (!markdown.trim()) {
    throw new RagError("EMPTY_DOCUMENT", `no text could be extracted from ${name}`);
  }

  const chunkOptions = resolveChunkOptions(deps.chunking);
  const chunks = chunkMarkdown(name, markdown, chunkOptions);
  if (chunks.length === 0) {
    throw new RagError("EMPTY_DOCUMENT", `no chunks could be produced from ${name}`);
  }

  let vectors: Float32Array[];
  try {
    vectors = await embedder.embedBatch(chunks.map((chunk) => chunk.embedText));
  } catch (error) {
    throw new RagError(
      "EMBEDDING_FAILED",
      error instanceof Error ? error.message : String(error)
    );
  }

  if (vectors.length !== chunks.length) {
    throw new RagError("EMBEDDING_FAILED", "embedder returned a mismatched number of vectors");
  }
  for (const vector of vectors) {
    if (vector.length !== embedder.dimensions) {
      throw new RagError(
        "EMBEDDING_FAILED",
        `embedder returned ${vector.length}-dimensional vector; expected ${embedder.dimensions}`
      );
    }
  }

  const docId = hash;
  const chunkInserts = chunks.map((chunk: Chunk) => ({
    docId,
    pageNo: chunk.pageNo,
    chunkIndex: chunk.index,
    headingPath: chunk.headingPath,
    text: chunk.text,
    embedText: chunk.embedText,
    hash: sha256(chunk.text),
    tokenCount: Math.ceil(chunk.text.length / 1.5)
  }));

  const ftsTexts = chunks.map((chunk) =>
    deps.tokenizer
      .tokenize([chunk.headingPath ?? "", chunk.text].filter(Boolean).join("\n"))
      .join(" ")
  );

  db.insertDocument(
    {
      id: docId,
      name,
      mime: input.mime ?? null,
      size: data.length,
      hash,
      pageCount: extracted.pageCount
    },
    chunkInserts,
    vectors,
    ftsTexts
  );

  db.upsertSourceNote({
    docId,
    markdown,
    parser: sourceParser,
    pageCount: extracted.pageCount
  });

  if (isWikiFilename(name)) {
    const parsed = parseWikiNote(docId, name, extracted.markdown);
    db.upsertWikiNote(parsed.note, parsed.links);
  }

  logger.info("document ingested", {
    docId,
    name,
    chunks: chunks.length,
    pages: extracted.pageCount,
    skippedPages: extracted.skippedPages.length
  });

  return {
    docId,
    name,
    pages: extracted.pageCount,
    chunks: chunks.length,
    warnings: extracted.warnings,
    skippedPages: extracted.skippedPages,
    deduped: false
  };
}

async function extractWithParser(
  deps: IngestDependencies,
  parser: PdfParser,
  data: Buffer,
  name: string,
  maxPages: number
): Promise<ExtractedDocument> {
  const totalPages = await getPdfPageCount(data).catch(() => null);
  if (totalPages && totalPages > maxPages) {
    throw new RagError(
      "TOO_MANY_PAGES",
      `${name} has ${totalPages} pages; limit is ${maxPages}`
    );
  }

  const parsed = await parser.parse({ data, filename: name, maxPages });
  if (parsed.pageCount && parsed.pageCount > maxPages) {
    throw new RagError(
      "TOO_MANY_PAGES",
      `${name} has ${parsed.pageCount} pages; limit is ${maxPages}`
    );
  }

  const pages = parsed.pages?.length
    ? [...parsed.pages].sort((a, b) => a.pageNo - b.pageNo)
    : splitMarkdownPages(parsed.markdown);
  const lowPages = [...new Set(parsed.pagesNeedingOcr ?? findLowTextPages(pages))].sort(
    (a, b) => a - b
  );
  const lowSet = new Set(lowPages);
  const signalByPage = new Map(
    (parsed.pageSignals ?? []).map((signal) => [signal.pageNo, signal])
  );
  const complexPages =
    deps.onScannedPages === "ocr" && deps.routeComplexPages
      ? (parsed.pageSignals ?? [])
          .filter((signal) => signal.hasTable || signal.hasFormula || signal.isComplex)
          .map((signal) => signal.pageNo)
      : [];
  const ocrPages = [...new Set([...lowPages, ...complexPages])].sort((a, b) => a - b);
  let markdown = parsed.pages?.length ? pagesToMarkdown(pages) : parsed.markdown;
  let skippedPages = [...(parsed.skippedPages ?? [])];
  const warnings = [...(parsed.warnings ?? [])];

  if (lowPages.length > 0 && deps.onScannedPages === "reject") {
    throw new OcrRequiredError(lowPages);
  }

  if (deps.onScannedPages === "ocr" && ocrPages.length > 0) {
    if (!deps.ocrProvider) {
      throw new RagError(
        "OCR_REQUIRED",
        "PDF needs OCR but no OCR provider is configured",
        { pages: ocrPages }
      );
    }

    const signals: OcrPageSignal[] = ocrPages.map((pageNo) => {
      const signal = signalByPage.get(pageNo);
      return {
        pageNo,
        needsOcr: lowSet.has(pageNo),
        hasTable: signal?.hasTable,
        hasFormula: signal?.hasFormula,
        isComplex: signal?.isComplex,
        textQuality: lowSet.has(pageNo) ? "low" : "good"
      };
    });
    let results: OcrPageResult[];
    try {
      results = await deps.ocrProvider.ocrPages({
        pdf: data,
        pages: ocrPages,
        signals
      });
    } catch (error) {
      if (error instanceof RagError) throw error;
      throw new RagError(
        "OCR_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }

    const byPage = new Map(results.map((result) => [result.pageNo, result]));
    for (const pageNo of ocrPages) {
      if (!byPage.has(pageNo)) {
        throw new RagError("OCR_FAILED", `OCR returned no content for page ${pageNo}`, {
          pages: [pageNo]
        });
      }
    }

    const merged = new Map(pages.map((page) => [page.pageNo, page]));
    for (const pageNo of ocrPages) {
      const ocr = byPage.get(pageNo)!;
      const pageMarkdown = normalizeMarkdown(ocr.markdown);
      if (!pageMarkdown) {
        throw new RagError("OCR_FAILED", `OCR returned empty content for page ${pageNo}`, {
          pages: [pageNo]
        });
      }
      merged.set(pageNo, { pageNo, markdown: pageMarkdown });
    }

    markdown = pagesToMarkdown([...merged.values()]);
    const providers = [...new Set(results.map((result) => result.provider))];
    if (providers.length > 0) {
      warnings.push(`OCR: ${providers.join(", ")}`);
    }
    skippedPages = [];
  } else if (lowPages.length > 0) {
    skippedPages = [...new Set([...skippedPages, ...lowPages])].sort((a, b) => a - b);
    markdown = pagesToMarkdown(pages.filter((page) => !lowSet.has(page.pageNo)));
    warnings.push(`skipped scanned pages: ${lowPages.join(", ")}`);
  }

  if (!markdown.trim()) {
    if (lowPages.length > 0) throw new OcrRequiredError(lowPages);
    throw new RagError("EMPTY_DOCUMENT", `no text could be extracted from ${name}`);
  }

  return {
    markdown,
    pageCount: parsed.pageCount ?? totalPages,
    skippedPages,
    warnings
  };
}

const PDF_HEADER = Buffer.from("%PDF-");

function hasPdfHeader(data: Buffer): boolean {
  return data.subarray(0, 1024).includes(PDF_HEADER);
}

/** Avoid decoding a renamed binary file as UTF-8 text. */
function looksBinary(data: Buffer): boolean {
  if (
    (data[0] === 0xff && data[1] === 0xfe) ||
    (data[0] === 0xfe && data[1] === 0xff)
  ) {
    return false;
  }
  const sample = data.subarray(0, 64 * 1024);
  if (sample.includes(0)) return true;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(sample);
    let control = 0;
    for (const char of text) {
      const code = char.codePointAt(0)!;
      if (
        code < 0x20 &&
        char !== "\n" &&
        char !== "\r" &&
        char !== "\t" &&
        char !== "\u001b" &&
        char !== "\f"
      ) {
        control += 1;
      }
    }
    return control / Math.max(1, text.length) > 0.01;
  } catch {
    return true;
  }
}

const PLAIN_TEXT_EXTENSIONS = new Set([".md", ".markdown", ".mdx", ".txt", ".text", ".log"]);

function isPlainTextDocument(filename: string, mime?: string): boolean {
  const extension = extname(filename).toLowerCase();
  if (PLAIN_TEXT_EXTENSIONS.has(extension)) return true;
  if (extension) return false;
  const mediaType = mime?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "text/plain" || mediaType === "text/markdown";
}

function extractPlainText(data: Buffer, filename: string): ExtractedDocument {
  const markdown = decodeText(data).replace(/^\uFEFF/, "");
  if (!markdown.trim()) {
    throw new RagError("EMPTY_DOCUMENT", `no text could be extracted from ${filename}`);
  }
  return { markdown, pageCount: null, skippedPages: [], warnings: [] };
}

function decodeText(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(data);
  }
  if (data[0] === 0xfe && data[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(data);
  }
  return new TextDecoder("utf-8").decode(data);
}

async function extractNonPdf(
  data: Buffer,
  format: AnyDocFormat,
  logger: Logger
): Promise<ExtractedDocument> {
  try {
    const markdown = await toMarkdownBytes(data, format);
    return { markdown, pageCount: null, skippedPages: [], warnings: [] };
  } catch (error) {
    logger.warn("anydoc conversion failed", {
      format,
      error: error instanceof Error ? error.message : String(error)
    });
    throw mapAnyDocError(error);
  }
}

async function extractAllPagesWithOcr(
  deps: IngestDependencies,
  data: Buffer
): Promise<ExtractedDocument> {
  if (!deps.ocrProvider) {
    throw new RagError(
      "OCR_REQUIRED",
      "PDF OCR requested but no OCR provider is configured"
    );
  }

  const pageCount = await getPdfPageCount(data);
  if (pageCount > deps.maxPdfPages) {
    throw new RagError(
      "TOO_MANY_PAGES",
      `PDF has ${pageCount} pages; limit is ${deps.maxPdfPages}`
    );
  }

  const pages = Array.from({ length: pageCount }, (_, index) => index + 1);
  let results;
  try {
    results = await deps.ocrProvider.ocrPages({
      pdf: data,
      pages,
      signals: pages.map((pageNo) => ({
        pageNo,
        needsOcr: true,
        textQuality: "low" as const
      }))
    });
  } catch (error) {
    if (error instanceof RagError) throw error;
    throw new RagError(
      "OCR_FAILED",
      error instanceof Error ? error.message : String(error)
    );
  }

  const byPage = new Map(results.map((result) => [result.pageNo, result]));
  const parts: string[] = [];
  for (const pageNo of pages) {
    const result = byPage.get(pageNo);
    if (!result) {
      throw new RagError("OCR_FAILED", `OCR returned no content for page ${pageNo}`, {
        pages: [pageNo]
      });
    }
    const markdown = normalizeMarkdown(result.markdown);
    if (!markdown) {
      throw new RagError("OCR_FAILED", `OCR returned empty content for page ${pageNo}`, {
        pages: [pageNo]
      });
    }
    parts.push(`<!-- page:${pageNo} -->\n${markdown}`);
  }

  const providers = [...new Set(results.map((result) => result.provider))];
  deps.logger.info("OCR processed all PDF pages", { pages: pageCount, providers });
  return {
    markdown: parts.join("\n\n"),
    pageCount,
    skippedPages: [],
    warnings: [`OCR all pages: ${providers.join(", ") || "unknown"}`]
  };
}

async function extractPdf(
  deps: IngestDependencies,
  data: Buffer,
  format: AnyDocFormat
): Promise<ExtractedDocument> {
  const { pdfInspector, logger, onScannedPages, maxPdfPages } = deps;

  if (onScannedPages === "ocr" && deps.ocrAllPages) {
    return extractAllPagesWithOcr(deps, data);
  }

  if (pdfInspector) {
    try {
      const classification = await pdfInspector.classify(data);
      if (classification.pageCount > maxPdfPages) {
        throw new RagError(
          "TOO_MANY_PAGES",
          `PDF has ${classification.pageCount} pages; limit is ${maxPdfPages}`
        );
      }
      if (classification.pagesNeedingOcr.length > 0 && onScannedPages === "reject") {
        throw new OcrRequiredError(classification.pagesNeedingOcr);
      }

      const extraction = await pdfInspector.extractPagesMarkdown(data);
      const skippedPages = [
        ...new Set([...classification.pagesNeedingOcr, ...extraction.pagesNeedingOcr])
      ].sort((a, b) => a - b);

      if (skippedPages.length > 0 && onScannedPages === "reject") {
        throw new OcrRequiredError(skippedPages);
      }

      const ocrPages = new Set<number>();
      if (onScannedPages === "ocr") {
        for (const pageNo of skippedPages) ocrPages.add(pageNo);
        if (deps.routeComplexPages) {
          for (const pageNo of extraction.pagesWithTables) ocrPages.add(pageNo);
        }
        if (ocrPages.size > 0 && !deps.ocrProvider) {
          throw new RagError(
            "OCR_REQUIRED",
            "PDF needs OCR but no OCR provider is configured",
            { pages: [...ocrPages].sort((a, b) => a - b) }
          );
        }
      }

      const ocrResults = new Map<number, OcrPageResult>();
      const warnings: string[] = [];
      if (ocrPages.size > 0 && deps.ocrProvider) {
        const signals: OcrPageSignal[] = [...ocrPages]
          .sort((a, b) => a - b)
          .map((pageNo) => {
            const page = extraction.pages.find((item) => item.pageNo === pageNo);
            return {
              pageNo,
              needsOcr: page?.needsOcr ?? true,
              hasTable: extraction.pagesWithTables.includes(pageNo),
              isComplex: Boolean(extraction.isComplex && (page?.needsOcr ?? true)),
              textQuality: page?.needsOcr === false ? "good" : "low"
            };
          });

        const results = await deps.ocrProvider.ocrPages({
          pdf: data,
          pages: [...ocrPages].sort((a, b) => a - b),
          signals
        });
        for (const result of results) {
          ocrResults.set(result.pageNo, result);
        }
        for (const pageNo of ocrPages) {
          if (!ocrResults.has(pageNo)) {
            throw new RagError("OCR_FAILED", `OCR returned no content for page ${pageNo}`, {
              pages: [pageNo]
            });
          }
        }
        const providers = [...new Set(results.map((result) => result.provider))];
        if (providers.length > 0) {
          warnings.push(`OCR: ${providers.join(", ")}`);
        }
      }

      const parts: string[] = [];
      for (const page of extraction.pages) {
        if (page.needsOcr && !ocrPages.has(page.pageNo)) continue;
        const ocr = ocrResults.get(page.pageNo);
        if (ocrPages.has(page.pageNo) && !ocr) {
          throw new RagError("OCR_FAILED", `OCR returned no content for page ${page.pageNo}`, {
            pages: [page.pageNo]
          });
        }
        const pageMarkdown = normalizeMarkdown(ocr?.markdown ?? page.markdown);
        if (!pageMarkdown) {
          if (ocrPages.has(page.pageNo)) {
            throw new RagError("OCR_FAILED", `OCR returned empty content for page ${page.pageNo}`, {
              pages: [page.pageNo]
            });
          }
          continue;
        }
        parts.push(`<!-- page:${page.pageNo} -->\n${pageMarkdown}`);
      }

      if (parts.length === 0) {
        throw new OcrRequiredError(skippedPages.length > 0 ? skippedPages : [1]);
      }

      return {
        markdown: parts.join("\n\n"),
        pageCount: classification.pageCount,
        skippedPages: onScannedPages === "ocr" ? [] : skippedPages,
        warnings:
          onScannedPages === "ocr"
            ? warnings
            : skippedPages.length > 0
              ? [`skipped scanned pages: ${skippedPages.join(", ")}`]
              : []
      };
    } catch (error) {
      if (error instanceof RagError) throw error;
      logger.warn("pdf-inspector failed; falling back to anydoc", {
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  // pdf-inspector is unavailable (or failed). anydoc's PDF path is text-only
  // and rejects with `needsOcr` when it encounters scanned pages.
  try {
    const markdown = await toMarkdownBytes(data, format);
    return {
      markdown,
      pageCount: null,
      skippedPages: [],
      warnings: [
        pdfInspector
          ? "pdf-inspector failed; used anydoc PDF fallback"
          : "pdf-inspector unavailable on this platform; used anydoc PDF fallback"
      ]
    };
  } catch (error) {
    throw mapAnyDocError(error);
  }
}
