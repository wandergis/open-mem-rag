import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RagError } from "../core/errors.js";
import {
  OpenDataLoaderParser,
  type OpenDataLoaderConvert,
  type OpenDataLoaderParserOptions
} from "./opendataloader.js";

export interface OpenDataLoaderSidecarOptions {
  /** Base URL, for example http://127.0.0.1:8084 */
  url: string;
  /** Optional bearer token shared with ODL_SIDECAR_TOKEN. */
  token?: string;
  timeoutMs?: number;
  tableMethod?: "default" | "cluster";
  useStructTree?: boolean;
  pdfiumFallback?: boolean;
  lowTextThreshold?: number;
  demoteHeadings?: boolean;
  mergeCjk?: boolean;
}

/**
 * OpenDataLoader parser backed by a persistent Java sidecar.
 *
 * The sidecar keeps one JVM warm and exposes `POST /parse`; this adapter writes
 * the returned Markdown into the temp folder expected by `OpenDataLoaderParser`
 * so page splitting, heading demotion, CJK merging, and OCR checks stay shared.
 */
export function createOpenDataLoaderSidecarParser(
  options: OpenDataLoaderSidecarOptions
): OpenDataLoaderParser {
  const base = options.url.trim().replace(/\/+$/, "").replace(/\/parse$/, "");
  if (!base) {
    throw new Error("OpenDataLoader sidecar URL is empty");
  }

  const convert: OpenDataLoaderConvert = async (input, convertOptions) => {
    const data = await readFile(String(input));
    const headers: Record<string, string> = {
      "content-type": "application/pdf",
      accept: "application/json"
    };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.tableMethod) headers["x-odl-table-method"] = options.tableMethod;
    if (options.useStructTree) headers["x-odl-use-struct-tree"] = "true";

    let response: Response;
    try {
      response = await fetch(`${base}/parse`, {
        method: "POST",
        headers,
        body: data,
        signal: AbortSignal.timeout(options.timeoutMs ?? 300_000)
      });
    } catch (error) {
      throw new RagError(
        "OCR_FAILED",
        `OpenDataLoader sidecar request failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new RagError(
        "MALFORMED_DOCUMENT",
        `OpenDataLoader sidecar returned ${response.status}: ${detail.slice(0, 400)}`
      );
    }

    let payload: { markdown?: unknown; pageCount?: unknown; pageSignals?: unknown };
    try {
      payload = (await response.json()) as {
        markdown?: unknown;
        pageCount?: unknown;
        pageSignals?: unknown;
      };
    } catch {
      throw new RagError(
        "MALFORMED_DOCUMENT",
        "OpenDataLoader sidecar returned invalid JSON"
      );
    }

    const markdown = typeof payload.markdown === "string" ? payload.markdown : "";
    if (!markdown.trim()) {
      throw new RagError(
        "EMPTY_DOCUMENT",
        "OpenDataLoader sidecar returned no Markdown"
      );
    }

    const pageCount = Number(payload.pageCount);
    const outputDir = String(convertOptions.outputDir);
    await writeFile(join(outputDir, "input.md"), markdown);
    await writeFile(
      join(outputDir, "input.json"),
      JSON.stringify({
        "number of pages": Number.isInteger(pageCount) && pageCount > 0 ? pageCount : 0,
        pageSignals: Array.isArray(payload.pageSignals) ? payload.pageSignals : []
      })
    );
  };

  const parserOptions: OpenDataLoaderParserOptions = {
    convert,
    parserName: "opendataloader-sidecar",
    pdfiumFallback: options.pdfiumFallback ?? true,
    lowTextThreshold: options.lowTextThreshold,
    demoteHeadings: options.demoteHeadings,
    mergeCjk: options.mergeCjk
  };
  return new OpenDataLoaderParser(parserOptions);
}