# Contributing

Thanks for helping improve Open Mem RAG.

## Setup

```bash
npm install
npm run typecheck
npm run web:typecheck
npm test
npm run web:build
```

Use Node.js 22 when possible.

## Before a pull request

Run:

```bash
npm run typecheck
npm run web:typecheck
npm test
npm run web:build
npm run build
npm run eval:ci
npm run eval:rewrite
```

If you changed UI behavior, verify it in a browser at desktop and 375px width. Check all four themes and the command palette.

## Code guidelines

- Keep `src/core` independent of Hono and `process.env`.
- Put model access behind `Embedder` / `ChatModel` interfaces.
- Use `RagError` for typed failures.
- Do not introduce AGPL/GPL dependencies.
- Keep SQLite writes in synchronous transactions; compute embeddings before the transaction.
- Write `vec0` primary keys as `BigInt`.
- Add or update tests for behavior changes.
- Update `README.md` and the matching file in `docs/` when public behavior changes.

## Commit messages

Short and imperative:

```text
feat(core): add hybrid retrieval
fix(web): keep inspector state on mobile
docs: clarify mem0 gateway config
test: cover OCR_REQUIRED pages
```

## Issues

Please include:

- Node version and platform
- Whether the failure is on PDF, Office, EPUB, CSV, Markdown, or TXT input
- Whether Ollama or an OpenAI-compatible gateway is in use
- Relevant server log lines, without secrets
- A minimal reproduction when possible

## Security

Do not open a public issue with API keys, database files, user documents, or logs containing private data. Report security-sensitive issues privately using [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the MIT License.