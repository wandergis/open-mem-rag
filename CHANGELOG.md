# Changelog

All notable changes are documented here. The project uses semantic versioning;
while the major version is `0`, minor releases may include breaking changes.

## Unreleased

### Added

- Optional `OCR_PROVIDER=vlm` page OCR through an OpenAI-compatible vision
  model: PDFium renders only requested pages to JPEG, empty/truncated output is
  retried with a larger token budget, and failures fall back to configured
  classic/VL providers.
- Page-level OCR routing across classic, VL, and VLM: `OCR_AUTO_VLM=off|fallback|complex`,
  `OCR_ROUTE_COMPLEX_PAGES`, and `pageSignals` from OpenDataLoader/MuPDF for
  table/formula pages.
- `jpeg-js` for PDF page JPEG encoding, with `renderPdfPagesToJpeg()` exported
  for custom VLM pipelines.
- Optional LiteParse/OCRia-nano PDF parser behind `PDF_PARSER=liteparse`,
  with a CLI smoke script and license/platform notes.
- Optional OpenDataLoader PDF parser behind `PDF_PARSER=opendataloader`:
  image-free Markdown, page markers, H4–H6 demotion, CJK line merging,
  PDFium fallback for Skia/PDF files, and page-level OCR routing.
- OpenDataLoader table mode (`OPENDATALOADER_TABLE_METHOD=cluster`) and
  tagged-PDF structure tree (`OPENDATALOADER_USE_STRUCT_TREE=true`) options.
- `npm run measure:bbox` to measure chunk-to-bbox coverage on OpenDataLoader
  output; see `docs/pdf-bbox-spike.md`.
- `npm run odl:batch` to convert a directory of PDFs with one OpenDataLoader
  JVM, reusing the Java process across files.
- Optional `sidecars/opendataloader/` persistent JVM with
  `OPENDATALOADER_URL` / `OPENDATALOADER_TOKEN`, avoiding JVM startup on every
  server upload. The sidecar returns raw Markdown; Node keeps page splitting,
  heading demotion, CJK merging, and OCR routing.
- Optional MuPDF/PyMuPDF parser behind `PDF_PARSER=mupdf`: page text and
  table extraction through an external Python dependency (AGPL-3.0 or
  commercial; not bundled).
- Page-level OCR merging for optional PDF parsers via `pagesNeedingOcr` and
  `ON_SCANNED_PAGES=ocr`.
- Jade theme as the default workspace theme.
- Wiki Phase 1: Markdown frontmatter, `[[wikilinks]]`, backlinks, tags,
  note reader, and a force-directed local graph.
- `npm run wiki:backfill` to create notes for Markdown files ingested before
  the Wiki tables existed.
- Wiki Phase 2 MVP: generate source-grounded pages from existing documents
  with the configured chat model, stable replacement, and RAG indexing.
- Source-note layer (`source_notes`) for normalized Markdown, source picker,
  and two-step compile preview/apply.
- Wiki Markdown editor with preview, Cmd/Ctrl+S save, in-place reindexing, and
  source-note synchronization.
- Wiki revision history with line diff, restore, and a 50-version cap per note.
- Wiki create/delete with undo, plus automatic old-title aliases so renames
  do not break inbound links.

### Fixed

- Content sniffing now runs before plain-text decoding: a PDF renamed `.txt`
  is routed as PDF, while binary data renamed `.txt/.md` and text renamed
  `.pdf` are rejected instead of being decoded or sent to the PDF parser.
- Optional PDF parsers now report every page as needing OCR when the whole
  document has no text, instead of returning `EMPTY_DOCUMENT` and bypassing the
  OCR routing path.
- Reject rewrites that merge the previous question into a topic switch.
- Stop the answer model from incorrectly correcting earlier grounded answers
  when the current turn has different sources.
- Warn when LiteParse is configured with Tesseract; Chinese scans should keep
  using PaddleOCR classic.

## 0.11.0 - 2026-12-11

### Added

- Query rewrite for multi-turn follow-ups, reusing the configured chat model
  with timeout and fail-open behavior.
- Entity consistency guard for rewritten queries (editions, SKUs, numbers).
- 40-case multi-turn rewrite evaluation with baseline, reference, and live
  modes, plus an offline CI gate.
- Original-file storage under `FILES_DIR` and a library viewer: PDF through a
  lazy-loaded EmbedPDF viewer, Markdown/TXT through a text modal, other
  formats as downloads.
- Four workspace themes (`paper`, `ink`, `jade`, `ember`), command palette,
  optimistic delete/undo, and mobile layout.
- Markdown, MDX, TXT, and LOG ingestion with UTF-8/UTF-16 decoding.
- OCR provider routing, classic OCR and PaddleOCR-VL sidecars, and
  `OCR_ALL_PAGES` through PDFium WASM.
- CPU-friendly `bge-small-zh-v1.5` embedding profile and embedding retries.

### Changed

- Upgraded `@hono/node-server` to 2.x, Vitest to 5.x, and pinned zod 4.6.7
  for `mem0ai`; `npm audit` is clean.
- Documented the example server's authentication, CORS, and file-access
  boundaries.
- Added security, conduct, changelog, and issue-template files.

### Known limitations

- No authentication or tenancy in the example server.
- PaddleOCR-VL Q4 and reranker evaluation remain pending.
- `mem0ai` currently carries a transitive `zod` advisory; see `SECURITY.md`.

## Earlier releases

- `0.9.0`: workspace redesign, four themes, command palette, citation viewer
  foundation, and open-source documentation.
- `0.8.0`: OCR provider/routing layer, classic OCR sidecar, and PaddleOCR-VL
  interface.
- `0.7.x`: Chinese hybrid retrieval with jieba FTS5, RRF fusion, and the
  retrieval evaluation harness.
- `0.1.0`–`0.6.x`: core ingest, SQLite/sqlite-vec storage, chat streaming,
  mem0 memory, and the initial web workspace.
