# OpenDataLoader sidecar

Persistent Java wrapper around the OpenDataLoader PDF parser. One JVM stays
warm and handles `POST /parse` requests, avoiding the Node SDK's per-call JVM
startup.

OpenDataLoader is Apache-2.0. The JAR is downloaded from the
`@opendataloader/pdf` npm package during the Docker build; it is not committed
to this repository.

## API

```http
POST /parse
Content-Type: application/pdf
Authorization: Bearer <ODL_SIDECAR_TOKEN>   # optional
X-ODL-Table-Method: cluster                  # optional: default | cluster
X-ODL-Use-Struct-Tree: true                  # optional
```

The request body is the raw PDF. Response:

```json
{
  "markdown": "<!-- page:1 -->\n...",
  "pageCount": 44,
  "pageSignals": [{ "pageNo": 9, "hasTable": true }],
  "elapsedMs": 1902,
  "warnings": []
}
```

`GET /health` returns `{"ok":true,"service":"opendataloader-sidecar"}`.

Markdown is generated with images disabled, original line breaks preserved,
and page markers enabled. Heading demotion, CJK line merging, and OCR page
detection stay in the Node adapter so local and sidecar parsing produce the
same chunks.

## Run

```bash
cd sidecars/opendataloader
docker compose up --build
```

Then in the Node process:

```bash
PDF_PARSER=opendataloader
OPENDATALOADER_URL=http://127.0.0.1:8084
OPENDATALOADER_TOKEN=change-me
ON_SCANNED_PAGES=ocr   # optional: send empty pages to the OCR provider
```

Without `OPENDATALOADER_URL`, `PDF_PARSER=opendataloader` loads the Node SDK and
starts a JVM per conversion.

## Environment

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8084` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `MAX_PDF_BYTES` | `104857600` | Request body limit |
| `ODL_THREADS` | `1` | OpenDataLoader per-document worker threads |
| `ODL_SIDECAR_TOKEN` | empty | Optional bearer token; set the same value in `OPENDATALOADER_TOKEN` |

## Concurrency

The HTTP server uses one worker and processes documents sequentially. The
OpenDataLoader Java API is not documented as safe for concurrent
`processFile()` calls.

For parallel throughput, start multiple sidecar replicas and put them behind a
queue or reverse proxy. A single JVM still removes the per-request startup cost
for sequential uploads.

## Memory

The runtime defaults to `-Xmx1g`. Raise it for large PDFs or many worker
threads. Watch container memory after loading 100+ page documents.

## License

OpenDataLoader is Apache-2.0. The Java runtime (Eclipse Temurin) has its own
license. Do not vendor the JAR into a release without keeping its notices.
