export type RagErrorCode =
  | "OCR_REQUIRED"
  | "OCR_FAILED"
  | "UNSUPPORTED_FORMAT"
  | "ENCRYPTED_DOCUMENT"
  | "MALFORMED_DOCUMENT"
  | "RESOURCE_LIMIT"
  | "DOCUMENT_TOO_LARGE"
  | "TOO_MANY_PAGES"
  | "EMPTY_DOCUMENT"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "EMBEDDING_FAILED"
  | "CHAT_MODEL_FAILED";

export class RagError extends Error {
  readonly code: RagErrorCode;
  readonly details?: unknown;

  constructor(code: RagErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "RagError";
    this.code = code;
    this.details = details;
  }
}

export class OcrRequiredError extends RagError {
  /** 1-indexed page numbers that need OCR. */
  readonly pages: number[];

  constructor(pages: number[]) {
    const sorted = [...new Set(pages)].sort((a, b) => a - b);
    super(
      "OCR_REQUIRED",
      `PDF contains scanned or image-only pages that need OCR: ${sorted.join(", ")}`,
      { pages: sorted }
    );
    this.name = "OcrRequiredError";
    this.pages = sorted;
  }
}

export function toRagError(error: unknown): RagError {
  if (error instanceof RagError) return error;
  if (error instanceof Error) {
    return new RagError("MALFORMED_DOCUMENT", error.message);
  }
  return new RagError("MALFORMED_DOCUMENT", String(error));
}

/** Map anydoc's typed error codes to this module's error contract. */
export function mapAnyDocError(error: unknown): RagError {
  const code = (error as { code?: string } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);

  switch (code) {
    case "needsOcr": {
      const pages = (error as { pages?: number[] }).pages ?? [];
      return new OcrRequiredError(pages);
    }
    case "unsupported":
      return new RagError("UNSUPPORTED_FORMAT", message, { cause: code });
    case "encrypted":
      return new RagError("ENCRYPTED_DOCUMENT", message, { cause: code });
    case "malformed":
    case "missingPart":
      return new RagError("MALFORMED_DOCUMENT", message, { cause: code });
    case "resourceLimit":
      return new RagError("RESOURCE_LIMIT", message, { cause: code });
    case "io":
      return new RagError("MALFORMED_DOCUMENT", message, { cause: code });
    default:
      return new RagError("MALFORMED_DOCUMENT", message, { cause: code });
  }
}