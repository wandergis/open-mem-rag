# Open Mem RAG

English | [简体中文](README.md)

A local knowledge base and long-term memory module for Node.js, with a React workspace.

It ingests PDF, Office, EPUB, CSV, Markdown, and TXT files, stores chunks and vectors in SQLite, and answers questions from retrieved passages and user memory. The core is a library (`createRagModule()`); the Hono server and React UI are reference adapters.

> Status: `0.x`. Core APIs are usable, but interfaces, schema, and default embedding settings may change before `1.0`.

[![CI](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-1f1d1a)

<img src="docs/assets/ui-chat-light.png" alt="Open Mem RAG chat workspace" width="100%" />

## Features

- **Local-first storage**: documents, vectors, sessions, and memory stay on the machine. One module instance maps to one knowledge base or tenant; the caller passes `dbPath`.
- **PDF pipeline**: `pdf-inspector` classifies pages and extracts Markdown. Scanned or complex pages can be routed to classic OCR or PaddleOCR-VL per page. Without OCR, ingest fails with `OCR_REQUIRED` and page numbers.
- **Chinese hybrid retrieval**: bge-small-zh or bge-m3 for dense retrieval, jieba + SQLite FTS5 for model numbers, IDs, and domain terms, fused with RRF. The default 512-d model runs on CPU.
- **Page-level citations**: sources include document, page, heading path, snippet, and score. Originals stay in `FILES_DIR` and open in the built-in viewer.
- **Long-term memory**: mem0 OSS or the built-in lightweight backend, scoped by `userId`. Retrieved memory is shown separately from document citations.
- **Wiki**: wikilinks, backlinks, tags, graph view, source notes, LLM-generated pages, and per-note edit history with a 50-revision cap.
- **Follow-up rewrites**: multi-turn questions are rewritten with the existing chat model. Timeouts and failures fall back to the original query, with no extra model service.
- **Embeddable**: `createRagModule()` is the entry point. Hono and React are example adapters; auth, tenant routing, and quotas belong to the host application.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/assets/ui-library.png" alt="Library" /><br /><sub>Library: upload, indexing, original viewer, delete</sub></td>
    <td width="50%"><img src="docs/assets/ui-wiki.png" alt="Wiki" /><br /><sub>Wiki: wikilinks, backlinks, graph, generated pages</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/ui-chat-dark.png" alt="Dark theme" /><br /><sub>Dark theme</sub></td>
    <td width="50%" align="center"><img src="docs/assets/ui-mobile.png" alt="Mobile layout" width="220" /><br /><sub>Mobile: bottom navigation and citation panel</sub></td>
  </tr>
</table>

## Quick start

Requirements:

- Node.js 22+
- [Ollama](https://ollama.com) for the default embedding and chat models
- Optional: an OpenAI-compatible gateway such as vLLM, LM Studio, or OpenAI

```bash
ollama pull quentinz/bge-small-zh-v1.5
ollama pull qwen2.5:7b

git clone https://github.com/wandergis/open-mem-rag.git
cd open-mem-rag

npm install
cp .env.example .env

npm run web:build
npm run dev
```

Open <http://localhost:3000>.

The default embedding is 512-d `bge-small-zh-v1.5`. For higher recall, use `bge-m3` with `EMBED_DIM=1024` and a new `DB_PATH`. Gateways, OCR sidecars, and all environment variables are listed in [Configuration](docs/configuration.md) (Chinese).

The default PDF path is `pdf-inspector + anydoc`. Optional full-document parsers:

- `PDF_PARSER=opendataloader` (Java 11+ and `@opendataloader/pdf`)
- `PDF_PARSER=mupdf` (Python + PyMuPDF; AGPL-3.0 or commercial)

Scanned pages still go through the OCR sidecar. Without a PaddleOCR-VL sidecar, a multimodal chat model can be reused for VLM page OCR; `OCR_AUTO_VLM` controls complex-page routing. Set `OPENDATALOADER_URL` to use the persistent JVM sidecar in `sidecars/opendataloader/`.

## Usage as a module

```ts
import { createRagModule, OllamaEmbedder, OllamaChatModel } from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder: new OllamaEmbedder({ model: "quentinz/bge-small-zh-v1.5", dimensions: 512 }),
  chatModel: new OllamaChatModel({ model: "qwen2.5:7b" })
});

await rag.ingest({ filename: "manual.pdf", data: pdfBuffer });

for await (const event of rag.chat({ query: "What is the refund policy?", userId: "user-1" })) {
  if (event.type === "token") process.stdout.write(event.token);
}

await rag.close();
```

The package is not published to npm. Run `npm run build`, then import it through a local path or `npm link`. API details, event types, Wiki methods, and custom adapters are in [Module usage](docs/usage.md) (Chinese).

## Architecture

```mermaid
flowchart LR
  File[File] --> Parse[Parse to Markdown]
  Parse --> Chunk[Chunker]
  Chunk --> Index[(SQLite<br/>vectors + FTS)]
  Question[Question] --> Rewrite[Query rewrite]
  Rewrite --> Recall[Retrieve documents + memory]
  Index --> Recall
  Recall --> Answer[Answer with page citations]
  Answer -.preferences.-> Memory[(Long-term memory)]
```

The HTTP server is only an adapter. See [Architecture and data model](docs/architecture.md) (Chinese) for PDF routing, OCR dispatch, the schema, and the memory path.

## Evaluation

| Configuration | Recall@6 | MRR | NDCG@6 | Phrase |
| --- | --- | --- | --- | --- |
| HashEmbedder + hybrid (CI) | 97.2% | 95.4% | 95.4% | 87.2% |
| bge-small-zh-v1.5 + hybrid (default) | 97.9% | 94.7% | 95.7% | 100% |
| bge-m3 + hybrid | 97.9% | 96.8% | 97.3% | 97.9% |

47 Chinese queries covering semantic, model-number, table, and multi-hop cases. The 40-case follow-up set scores `97.5 / 84.6 / 87.9` with the original question and `100 / 98.8 / 99.1` after `auto` rewrite (Recall / MRR / NDCG). Definitions, cases, and 2-vCPU measurements are in [Evaluation](docs/evaluation.md) (Chinese).

## Documentation

Detailed documentation is currently in Chinese.

- [RAG engineering map](docs/rag-engineering.md)
- [Architecture and data model](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [Module usage](docs/usage.md)
- [HTTP API and SSE](docs/api.md)
- [Development, testing, and debugging](docs/development.md)
- [Evaluation](docs/evaluation.md)
- [Roadmap](docs/ROADMAP.md)

## Limitations

- OCR requires a separate sidecar. Without one, scanned pages fail with `OCR_REQUIRED` and page numbers.
- `PDF_PARSER=opendataloader` requires Java 11+ and an extra npm package; `PDF_PARSER=mupdf` requires Python and PyMuPDF under AGPL-3.0 or a commercial license.
- `OCR_PROVIDER=vlm` sends page images to the configured vision model; `OCR_AUTO_VLM` selects complex-page priority or fallback behavior.
- No multi-tenant connection pool, authentication, billing, or audit log. These are left to the host application.
- SQLite runs as a single instance. Multiple replicas require per-tenant sharding or shared storage.
- The example upload path reads files into memory and keeps task state in-process. Production use needs a durable queue and streaming uploads.
- The example file endpoint is unauthenticated and reads full files. Production use needs authentication and streaming or Range responses.

## Contributing

Issues and pull requests are welcome. Before submitting, run `npm run typecheck`, `npm run web:typecheck`, `npm test`, and `npm run web:build`. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
