# Security Policy

## Supported versions

Security fixes are provided for the latest `0.x` release. The project is
pre-1.0, so breaking changes may still happen between minor versions.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub's private vulnerability reporting on the repository Security tab:

<https://github.com/wandergis/open-mem-rag/security/advisories/new>

Include the affected version, a minimal reproduction, and the impact. We will
acknowledge the report and coordinate a fix and disclosure.

## Scope

The repository includes an example HTTP server and a React workspace. They are
reference integrations, not a hardened multi-tenant deployment.

- `GET /api/documents/:id/file` has no authentication in the example server.
  Put it behind authentication and per-document authorization before exposing
  it to users.
- CORS defaults to `*` in the example. Restrict it in production.
- Original files, SQLite databases, and mem0 data live under `data/` and must
  be protected like any other document store.
- OCR sidecars accept PDFs over HTTP. Do not expose them directly to the
  public internet; keep them on a private network.
- Uploaded documents and retrieved chunks are untrusted input. Prompt
  injection can influence model output; keep tool permissions and data access
  outside the model.
- The optional LiteParse/OCRia parser is an external installation. Its code is
  Apache-2.0, but OCRia weights use a separate modified OpenRAIL license with
  commercial thresholds and a competing-product restriction. The weights are
  not distributed with this repository.
- The optional OpenDataLoader parser is Apache-2.0 and requires a separately
  installed Java 11+ runtime.
- The OpenDataLoader sidecar accepts PDFs over HTTP. Keep it on a private
  network or set `ODL_SIDECAR_TOKEN` and `OPENDATALOADER_TOKEN`. It writes
  request bodies to a temp directory and removes it after each request.
- The optional MuPDF/PyMuPDF parser is licensed AGPL-3.0 or Artifex commercial.
  It is not bundled with this repository. If you expose it as a network
  service, review AGPL obligations or obtain a commercial license before
  enabling `PDF_PARSER=mupdf`.
- `OCR_PROVIDER=vlm` sends rendered page images to the configured vision model.
  A remote endpoint receives document content; use a local endpoint or confirm
  the data boundary before enabling it on private documents. Keep `VLM_API_KEY`
  in the environment or a secret manager.

## Dependency overrides

`mem0ai` 3.3.1 still declares zod 3.x, which carries a validation advisory.
The repository pins zod 4.6.7 for `mem0ai` through an npm override so the
production audit is clean. The mem0 add/search integration tests run against
this override. Re-check after dependency upgrades:

```bash
npm audit
npm test
```

If a future `mem0ai` release changes its zod usage, update or remove the
override rather than keeping a stale pin.

## Third-party licenses

The project itself is MIT. Runtime dependencies use compatible licenses:

| Package | License |
| --- | --- |
| `@firecrawl/anydoc` | MIT |
| `@firecrawl/pdf-inspector` | MIT |
| `jieba-wasm` | MIT |
| `@hyzyla/pdfium` | MIT (PDFium BSD) |
| `mem0ai` | Apache-2.0 |
| `sqlite-vec` | MIT OR Apache-2.0 |
| `hono` | MIT |
| `@embedpdf/*` | Apache-2.0 (PDFium BSD) |
| `jpeg-js` | BSD-3-Clause |
| LiteParse | Apache-2.0 |
| OpenDataLoader | Apache-2.0 (Java runtime separate) |
| PyMuPDF / MuPDF | AGPL-3.0 or Artifex commercial (optional, not bundled) |

OCRia-nano model weights are not distributed with this repository and use a
separate modified OpenRAIL license, covered under Scope above.

## Secret handling

Never commit `.env`, SQLite files, uploaded documents, model files, or API
keys. The example `.env.example` contains placeholders only.
