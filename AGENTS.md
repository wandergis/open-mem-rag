# AGENTS.md

Instructions for AI coding agents working in this repository.

## Project

Open Mem RAG is an embeddable, single-instance Chinese text RAG module with a React web workspace. It ingests text PDFs and Office/EPUB/CSV files, stores chunks and vectors in SQLite + `sqlite-vec`, and chats with citations plus mem0 long-term memory.

Read these before changing behavior:

- `README.md`
- `docs/architecture.md`
- `docs/configuration.md`
- `docs/api.md`
- `docs/development.md`

## Commands

```bash
npm install

npm run typecheck
npm run web:typecheck
npm test
npm run eval:ci
npm run eval:rewrite
npm run web:build
npm run build

npm run web:dev
npm run dev
```

Run `npm test` before finishing. Run `npm run web:typecheck` after UI changes, and `npm run web:build` if the built bundle matters.

## Architecture map

```text
src/core/rag.ts        factory and dependency wiring
src/core/db.ts         SQLite, sqlite-vec, schema, queries
src/core/ingest.ts     format routing, PDF classification, OCR merge, dedupe
src/core/pdf.ts        lazy pdf-inspector loading
src/core/pdfium.ts     PDFium WASM page counting for OCR_ALL_PAGES
src/core/normalize.ts  PDF markdown cleanup
src/core/chunker.ts    heading breadcrumbs, tables, overlap
src/core/retriever.ts  query embedding, vector KNN, FTS, RRF
src/core/rewrite.ts    follow-up query rewrite, reuses ChatModel
src/core/tokenizer.ts  jieba-wasm tokenizer for FTS5
src/core/ocr.ts        OCR provider, HTTP sidecar client, classic/VL routing
src/core/memory.ts     lightweight memory backend
src/core/mem0.ts       mem0 OSS adapter
src/core/chat.ts       dual recall, prompt, SSE, citations
src/adapters/          ollama, openai, hono, liteparse
src/server.ts          example HTTP server
web/src/               React workspace
eval/                  Chinese retrieval evaluation
sidecars/classic-ocr/  PaddleOCR PP-StructureV3 sidecar
sidecars/paddleocr-vl/ PaddleOCR-VL sidecar for llama-server
```

## Invariants

- Core modules do not read `process.env`, request headers, or tenant ids. The logger may read `LOG_LEVEL`. Configuration is passed by the caller or the example server.
- `createRagModule()` requires explicit `embedder` and `chatModel`.
- `sqlite-vec` `vec0` primary keys must be written as `BigInt`.
- Use `distance_metric=cosine` and return `score = 1 - distance`.
- `better-sqlite3` transactions are synchronous. Never `await` inside `db.transaction()`.
- PDF OCR pages are 1-indexed in public errors. `classifyPdf` returns 0-indexed pages internally.
- Do not call pdf-inspector OCR functions. This project only classifies and extracts native text.
- `mem0ai/oss` has no public `close()`. Keep one mem0 instance per module and bounded module count.
- `MEM0_TELEMETRY` is forced off.
- `memoryBackend: "lightweight"` exists for offline tests and deployments without mem0.
- Hybrid retrieval uses `jieba-wasm` only for FTS5. Chunking and embeddings stay character/model based.
- Wiki is Markdown-backed (`wiki_notes` / `wiki_links`) and cascades with source documents. Phase 2 generation goes through `WikiCompiler`, reuses `ChatModel`, keeps `sources`/`generated` frontmatter, and excludes `Wiki ·` pages from its source context.
- Keep generated pages replace-by-name deterministic; do not create duplicate pages for the same topic.
- Wiki compilation reads `source_notes`, not ad-hoc chunks. Keep `/api/wiki/compile` preview-only and write through `/api/wiki/apply`.
- Wiki edits must keep the original `docId`, replace chunks/vectors/FTS in one transaction, and refresh `wiki_notes` plus `source_notes`.
- Snapshot the previous Markdown into `wiki_revisions` before editing or restoring; restoration uses the same reindex path.
- Title renames must append the old title and slug to `aliases` so existing wikilinks keep resolving. Undo delete is a delayed delete; do not recreate a different docId.
- Query rewrite must reuse `ChatModel`; do not add a second model service for it. `auto` mode only runs for likely follow-ups with history.
- Query rewrite is fail-open: timeout, model error, or empty output must fall back to the original query and log a warning.
- Keep `checkRewriteConsistency` in the rewrite path: reject changed editions, new SKUs, and dropped numbers.
- Retrieval and memory recall use the rewritten query; message history, UI, and auto-memory keep the original query. `sources.rewrite` reports a rewrite when it happened.
- Keep `fts_chunks.rowid` aligned with `doc_chunks.id`; update FTS in the same transaction as chunks and vectors.
- `HYBRID_SEARCH=false` must degrade to vector-only retrieval.
- OCR stays behind `OcrProvider`. Node must not load OCR models. `@hyzyla/pdfium` WASM is used for page counting, Skia/PDF text fallback, page-level text checks, and rendering pages for VLM OCR.
- `OCR_PROVIDER=vlm` uses `VlmOcrProvider`: render only `pagesNeedingOcr`, send JPEG to an OpenAI-compatible vision model, retry truncated/empty output, and fall back to configured classic/VL providers. Keep `max_tokens` >= 8192 and the model endpoint configurable.
- `OCR_PROVIDER=auto` routes simple scans to classic, tables/formulas/complex pages to VL, and uses `OCR_AUTO_VLM=off|fallback|complex` to decide when VLM joins. Keep parser `pageSignals` (`hasTable`/`hasFormula`) wired so ODL/MuPDF pages route correctly; `OCR_ROUTE_COMPLEX_PAGES` opts text pages into OCR.
- LiteParse is an optional external CLI (`PDF_PARSER=liteparse`). Do not vendor OCRia weights: LiteParse code is Apache-2.0, but OCRia weights use a separate modified OpenRAIL license.
- OpenDataLoader is an optional external Java SDK (`PDF_PARSER=opendataloader`, Apache-2.0). Keep it out of default dependencies; load it lazily and fail with a clear install message. Set `OPENDATALOADER_URL` to use the persistent JVM sidecar instead; keep its contract page-free and let Node own post-processing and OCR routing.
- `sidecars/opendataloader/` keeps one JVM and processes requests sequentially. Run multiple replicas for parallelism; do not assume `OpenDataLoaderPDF.processFile()` is thread-safe.
- MuPDF/PyMuPDF is an optional external Python dependency (`PDF_PARSER=mupdf`, AGPL-3.0 or Artifex commercial). Do not bundle it or make it a default; surface the license in docs and warnings.
- Original uploads are stored by the example Hono layer in `FILES_DIR/<docId>` (legacy PDFs may be `<docId>.pdf`). Keep the file endpoint behind integration-level auth; do not serve `data/files` as a public static directory.
- PDF viewing is lazy-loaded (`PdfCitationViewer`). Keep EmbedPDF out of the initial bundle; Markdown/TXT use the text viewer; other formats fall back to download.
- `ocrAllPages` requires `onScannedPages="ocr"` and bypasses pdf-inspector classification.
- Classic vs VL routing is per page: tables, formulas and complex layout go to VL; simple scans go to classic.
- Missing OCR page results must throw `OCR_FAILED`; never silently drop a page.
- OCR concurrency is enforced twice: `p-queue` in Node and `asyncio.Semaphore` in the sidecar.
- Classic OCR sidecar lives in `sidecars/classic-ocr/`; it uses PP-StructureV3 and converts HTML tables to pipe tables.
- PaddleOCR-VL sidecar lives in `sidecars/paddleocr-vl/`; it calls a remote llama-server and has not been model-verified yet.
- Do not add AGPL/GPL dependencies. Keep new dependencies MIT, Apache-2.0, BSD, or ISC.

## UI

The workspace uses a warm paper editorial direction: dark ink sidebar, vermilion accent, serif display headings, Chinese sans body, thin rules instead of generic card grids.

Rules:

- Verify changed UI in a browser at desktop and 375px width.
- Exercise behavior, not only a screenshot.
- Keep the four pages working: chat, library, memory, settings.
- Maintain the four themes (`paper`, `ink`, `jade`, `ember`) and keep new colors in CSS tokens.
- Preserve keyboard access: `⌘K` command palette, arrow/Enter navigation, Escape to close.
- Prefer optimistic updates with an undo toast over confirmation dialogs for destructive actions.
- Do not add a component library or router without a concrete reason.
- Avoid decorative gradients, glassmorphism, and template-like card grids.

## Tests

- `test/*.test.ts` uses Vitest.
- Offline tests use `HashEmbedder` and `MockChatModel`.
- `test/pdf-inspector.test.ts` skips on platforms without a native binding.
- `test/mem0-integration.test.ts` uses a local mock embedding server.
- `npm run smoke:full` requires Ollama `bge-m3` and an OpenAI-compatible gateway key.

## Data and secrets

- `data/`, `*.db`, `.env`, `dist/`, and `web/dist/` are ignored.
- Never commit API keys, `.env`, database files, or logs.
- Demo screenshots live in `docs/assets/`; keep them free of secrets.

## Docs

Update the matching doc when behavior changes:

- Architecture and data model: `docs/architecture.md`
- Env vars and providers: `docs/configuration.md`
- HTTP endpoints and SSE: `docs/api.md`
- Dev workflow and UI verification: `docs/development.md`
- Retrieval evaluation: `docs/evaluation.md`
- Roadmap and deferred work: `docs/ROADMAP.md`
- Plan and milestones: `docs/PLAN.md`

Keep README user-facing and concise. Put deep details in `docs/`.

## Commit style

Use short imperative commits:

```text
feat(core): ...
fix(web): ...
docs: ...
test: ...
chore: ...
```

Do not rewrite unrelated files. Prefer focused changes over broad refactors.
