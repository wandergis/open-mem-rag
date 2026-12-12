import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { RagError } from "../core/errors.js";
import { preparePdfPages } from "../core/pdf-markdown.js";
import type { PdfParseRequest, PdfParseResult, PdfParser } from "../core/types.js";

const execFileAsync = promisify(execFile);

const MUPDF_SCRIPT = String.raw`
import json
import sys

try:
    import pymupdf as fitz
except ImportError:
    import fitz


def clean(value):
    if value is None:
        return ""
    return " ".join(str(value).replace("|", "\\|").split())


def table_markdown(rows):
    rows = [[clean(cell) for cell in row] for row in rows if row]
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "|" + "---|" * width]
    for row in rows[1:]:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def main():
    path = sys.argv[1]
    use_tables = len(sys.argv) > 2 and sys.argv[2] == "1"
    doc = fitz.open(path)
    pages = []
    for index, page in enumerate(doc, 1):
        tables = []
        boxes = []
        if use_tables:
            try:
                found = page.find_tables()
                for table in found.tables:
                    markdown = table_markdown(table.extract())
                    if markdown:
                        tables.append(markdown)
                        boxes.append(fitz.Rect(table.bbox))
            except Exception:
                tables = []
                boxes = []
        if boxes:
            kept = []
            for block in page.get_text("blocks"):
                rect = fitz.Rect(block[:4])
                if not any(rect.intersects(box) for box in boxes):
                    kept.append(block[4])
            text = "\n".join(kept)
        else:
            text = page.get_text("text")
        body = text.strip()
        if tables:
            body = (body + "\n\n" + "\n\n".join(tables)).strip()
        pages.append({"pageNo": index, "text": body, "tableCount": len(tables)})
    print(json.dumps({"pageCount": doc.page_count, "pages": pages}, ensure_ascii=False))
    doc.close()


if __name__ == "__main__":
    main()
`;

interface MuPdfJsonPage {
  pageNo?: number;
  text?: string;
  tableCount?: number;
}

interface MuPdfJson {
  pageCount?: number;
  pages?: MuPdfJsonPage[];
}

export interface MuPdfParserOptions {
  /** Python executable with PyMuPDF installed. Defaults to `python3` on PATH. */
  pythonBin?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Extract tables with PyMuPDF's find_tables(). Defaults to true. */
  tables?: boolean;
  /** Injected for tests. Returns the Python script's JSON stdout. */
  run?: (input: { pdfPath: string; tables: boolean }) => Promise<string>;
  lowTextThreshold?: number;
  demoteHeadings?: boolean;
  mergeCjk?: boolean;
}

/**
 * Optional MuPDF parser backed by PyMuPDF.
 *
 * PyMuPDF is AGPL-3.0 or Artifex commercial; it is an external dependency and
 * is not bundled with this project. The Python bridge extracts page text and,
 * optionally, tables. Ink/scan pages without text are reported for OCR.
 */
export class MuPdfParser implements PdfParser {
  readonly name = "mupdf";
  private readonly pythonBin: string;
  private readonly timeoutMs: number;
  private readonly maxBuffer: number;
  private readonly tables: boolean;
  private readonly run?: MuPdfParserOptions["run"];
  private readonly lowTextThreshold: number;
  private readonly demoteHeadings: boolean;
  private readonly mergeCjk: boolean;
  private warned = false;

  constructor(options: MuPdfParserOptions = {}) {
    this.pythonBin = options.pythonBin ?? "python3";
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.maxBuffer = options.maxBuffer ?? 64 * 1024 * 1024;
    this.tables = options.tables ?? true;
    this.run = options.run;
    this.lowTextThreshold = options.lowTextThreshold ?? 20;
    this.demoteHeadings = options.demoteHeadings ?? true;
    this.mergeCjk = options.mergeCjk ?? true;
  }

  async parse(request: PdfParseRequest): Promise<PdfParseResult> {
    const directory = await mkdtemp(join(tmpdir(), "open-mem-rag-mupdf-"));
    const pdfPath = join(directory, "input.pdf");
    await writeFile(pdfPath, request.data);

    try {
      const stdout = this.run
        ? await this.run({ pdfPath, tables: this.tables })
        : await this.runPython(pdfPath, request.signal);

      let parsed: MuPdfJson;
      try {
        parsed = JSON.parse(stdout) as MuPdfJson;
      } catch {
        throw new RagError(
          "MALFORMED_DOCUMENT",
          `MuPDF returned invalid JSON for ${request.filename}`
        );
      }

      const tableCounts = new Map<number, number>();
      const pages = (parsed.pages ?? [])
        .map((page, index) => {
          const pageNo = Number(page.pageNo ?? index + 1);
          const tableCount = Number(page.tableCount ?? 0);
          if (Number.isInteger(pageNo) && tableCount > 0) {
            tableCounts.set(pageNo, tableCount);
          }
          return {
            pageNo,
            markdown: page.text ?? ""
          };
        })
        .filter((page) => Number.isInteger(page.pageNo) && page.pageNo > 0)
        .sort((a, b) => a.pageNo - b.pageNo);
      if (pages.length === 0) {
        throw new RagError(
          "EMPTY_DOCUMENT",
          `MuPDF returned no pages for ${request.filename}`
        );
      }

      const pageCount = parsed.pageCount && parsed.pageCount > 0 ? parsed.pageCount : pages.length;
      if (pageCount > request.maxPages) {
        throw new RagError(
          "TOO_MANY_PAGES",
          `${request.filename} has ${pageCount} pages; limit is ${request.maxPages}`
        );
      }

      const prepared = preparePdfPages(pages, {
        mergeCjk: this.mergeCjk,
        demoteHeadings: this.demoteHeadings,
        lowTextThreshold: this.lowTextThreshold
      });

      const warnings: string[] = [];
      if (!this.warned) {
        warnings.push(
          "MuPDF/PyMuPDF is AGPL-3.0 or commercial; optional external dependency, not bundled"
        );
        this.warned = true;
      }

      const low = new Set(prepared.pagesNeedingOcr);
      const pageSignals = prepared.pages
        .filter(
          (page) => low.has(page.pageNo) || (tableCounts.get(page.pageNo) ?? 0) > 0
        )
        .map((page) => ({
          pageNo: page.pageNo,
          needsOcr: low.has(page.pageNo),
          hasTable: (tableCounts.get(page.pageNo) ?? 0) > 0,
          textQuality: low.has(page.pageNo) ? ("low" as const) : ("good" as const)
        }));

      return {
        markdown: prepared.markdown,
        pages: prepared.pages,
        pagesNeedingOcr: prepared.pagesNeedingOcr,
        pageSignals,
        pageCount,
        skippedPages: [],
        warnings
      };
    } catch (error) {
      if (error instanceof RagError) throw error;
      const caught = error as Error & { code?: string; stderr?: string };
      if (caught.code === "ENOENT") {
        throw new RagError(
          "OCR_FAILED",
          `MuPDF Python not found (${this.pythonBin}); install Python 3 and PyMuPDF (pip install pymupdf)`
        );
      }
      const detail = caught.stderr || caught.message;
      if (/ModuleNotFoundError|No module named/i.test(detail)) {
        throw new RagError(
          "OCR_FAILED",
          `PyMuPDF is not installed for ${this.pythonBin}; run "pip install pymupdf". PyMuPDF is AGPL-3.0 or commercial.`
        );
      }
      throw new RagError(
        "MALFORMED_DOCUMENT",
        `MuPDF failed for ${request.filename}: ${detail}`.slice(0, 900)
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async runPython(pdfPath: string, signal?: AbortSignal): Promise<string> {
    const { stdout } = await execFileAsync(
      this.pythonBin,
      ["-c", MUPDF_SCRIPT, pdfPath, this.tables ? "1" : "0"],
      {
        timeout: this.timeoutMs,
        maxBuffer: this.maxBuffer,
        signal
      }
    );
    return stdout;
  }
}
