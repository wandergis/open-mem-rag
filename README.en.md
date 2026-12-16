# Open Mem RAG

English | [简体中文](README.md)

An embeddable local RAG and long-term memory module for Node.js, with a React workspace.

Supports PDF, Office, EPUB, CSV, Markdown, and TXT ingestion, with Chinese tokenization and hybrid retrieval built in. Cited answers, long-term memory, and Wiki share one local index. Data stays in SQLite and local files; the core module does not depend on a web framework.

> Status: `0.x`. Core APIs are usable, but interfaces, schema, and default embedding settings may change before `1.0`.

[![CI](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-1f1d1a)

<img src="docs/assets/ui-chat-light.png" alt="Open Mem RAG chat workspace" width="100%" />

## Why this exists

- **Local-first**: documents, vectors, sessions, and memory stay in local SQLite and Ollama, which suits private deployments. One instance maps to one knowledge base or tenant; the caller passes `dbPath`.
- **Layered PDF handling**: `pdf-inspector` handles page-level classification and Markdown extraction. Scanned pages and complex layouts can be routed per page to classic OCR or PaddleOCR-VL. Without OCR configured, ingest returns `OCR_REQUIRED` with page numbers.
- **Hybrid retrieval**: bge-small-zh or bge-m3 handles semantic recall, while jieba + FTS5 handles Chinese keywords, model numbers, IDs, and domain terms; RRF fuses both result sets. The default 512-d model runs on CPU.
- **Cited answers**: citations include document, page, heading path, snippet, and retrieval score. Original files stay in `FILES_DIR` and can be located by page in the built-in viewer.
- **Long-term memory**: mem0 OSS or the built-in lightweight backend, isolated by `userId`. Documents and memory are retrieved separately so preferences do not leak into document citations.
- **Wiki**: Markdown wikilinks, backlinks, tags, graph view, source notes, and LLM-generated pages. Notes share the RAG index and support editing, 50 revisions, and undoable deletion.
- **Follow-up rewriting**: multi-turn questions are rewritten into standalone retrieval queries with the current chat model. Timeouts and failures fall back to the original question, with no extra model service.
- **Embeddable**: the entry point is `createRagModule()`. Hono and React are example adapters; authentication, tenant routing, and quotas belong to the host application.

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
- [Ollama](https://ollama.com) for the default embedding and local chat models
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

The default embedding is 512-d `bge-small-zh-v1.5`. For higher quality, switch to `bge-m3` with `EMBED_DIM=1024` and a new `DB_PATH`. Gateways, OCR sidecars, and all environment variables are listed in [Configuration](docs/configuration.md) (Chinese).

The default PDF pipeline is `pdf-inspector + anydoc`. For stronger layout analysis, enable an optional full-document parser:

- `PDF_PARSER=opendataloader` (Java 11+ and `@opendataloader/pdf`)
- `PDF_PARSER=mupdf` (Python + PyMuPDF; AGPL-3.0 or commercial license)

Scanned pages still go through the OCR sidecar. When no PaddleOCR-VL sidecar is available, a multimodal chat model can be reused for VLM page OCR; `OCR_AUTO_VLM` controls complex-page routing. Set `OPENDATALOADER_URL` and start `sidecars/opendataloader/` to reuse a persistent JVM.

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

The package is not published to npm. Run `npm run build`, then import it through a local path or `npm link`. Parameters, event types, Wiki methods, and custom adapters are documented in [Module usage](docs/usage.md) (Chinese).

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

The example server is only an HTTP adapter. PDF routing, OCR dispatch, the data model, and the memory path are documented in [Architecture and data model](docs/architecture.md) (Chinese).

## Evaluation

| Configuration | Recall@6 | MRR | NDCG@6 | Phrase |
| --- | --- | --- | --- | --- |
| HashEmbedder + hybrid (CI) | 97.2% | 95.4% | 95.4% | 87.2% |
| bge-small-zh-v1.5 + hybrid (default) | 97.9% | 94.7% | 95.7% | 100% |
| bge-m3 + hybrid | 97.9% | 96.8% | 97.3% | 97.9% |

47 Chinese queries cover semantic, model-number, table, and multi-hop cases. On the 40-case follow-up set, the original question scores `97.5 / 84.6 / 87.9` and `auto` rewrite scores `100 / 98.8 / 99.1` (Recall / MRR / NDCG). Definitions, cases, and 2-vCPU measurements are in [Evaluation](docs/evaluation.md) (Chinese).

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

- Scanned pages require a separately deployed OCR sidecar. Without one, ingest returns `OCR_REQUIRED` with page numbers.
- `PDF_PARSER=opendataloader` requires Java 11+ and an extra npm package; `PDF_PARSER=mupdf` requires Python and PyMuPDF under AGPL-3.0 or a commercial license.
- `OCR_PROVIDER=vlm` uses the configured vision model for page OCR; `OCR_AUTO_VLM` controls complex-page priority and fallback.
- No multi-tenant connection pool, authentication, billing, or audit log; these belong to the host application.
- SQLite runs as a single instance. Multiple replicas require per-tenant sharding or shared storage.
- The example upload path reads files into memory and keeps task state in-process. Production use needs a durable queue and streaming uploads.
- The example original-file endpoint is unauthenticated and reads full files into memory. Production use needs authentication and streaming or Range responses.

## Contributing

Issues and pull requests are welcome. Before submitting, run `npm run typecheck`, `npm run web:typecheck`, `npm test`, and `npm run web:build`. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
