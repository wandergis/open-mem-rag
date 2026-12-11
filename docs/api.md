# HTTP API

示例服务由 `src/adapters/hono.ts` 和 `src/server.ts` 提供。它不包含认证、租户路由或配额，集成方需要在外层完成。

## 健康检查

```http
GET /health
```

```json
{
  "ok": true,
  "documents": 1,
  "uptimeSeconds": 762
}
```

## 公开配置

```http
GET /api/config
```

返回模型、记忆后端、解析能力、限制和检索参数，不包含密钥。

## 上传文档

```http
POST /api/documents/ingest
Content-Type: multipart/form-data
```

字段：

- `file`：必填，单个文件。支持 PDF、Office、EPUB、CSV、Markdown、MDX、TXT、LOG；纯文本按 UTF-8 或 UTF-16 解码。

响应：

```json
{
  "taskId": "6c280f1b-d39a-48a0-a596-49ddd814c6a1",
  "status": "processing"
}
```

状态码 `202`。任务在后台处理，需轮询任务接口。

```bash
curl -F "file=@test/fixtures/text-zh.pdf;type=application/pdf" \
  http://localhost:3000/api/documents/ingest
```

## 查询任务

```http
GET /api/tasks/:id
```

处理中：

```json
{
  "id": "task-id",
  "status": "processing",
  "createdAt": "2026-12-09T01:18:06.375Z",
  "updatedAt": "2026-12-09T01:18:15.000Z"
}
```

完成：

```json
{
  "id": "task-id",
  "status": "completed",
  "result": {
    "docId": "8fb880a...",
    "name": "text-zh.pdf",
    "pages": null,
    "chunks": 4,
    "warnings": ["pdf-inspector unavailable on this platform; used anydoc PDF fallback"],
    "skippedPages": [],
    "deduped": false
  }
}
```

失败：

```json
{
  "id": "task-id",
  "status": "failed",
  "error": {
    "code": "OCR_REQUIRED",
    "message": "PDF contains scanned or image-only pages that need OCR: 2, 3",
    "pages": [2, 3]
  }
}
```

## 文档列表

```http
GET /api/documents
```

```json
{
  "documents": [
    {
      "id": "8fb880a...",
      "name": "text-zh.pdf",
      "mime": "application/pdf",
      "size": 119923,
      "pageCount": null,
      "status": "ready",
      "chunkCount": 4,
      "createdAt": "2026-12-09T01:18:21.383Z",
      "fileAvailable": true
    }
  ]
}
```

`fileAvailable` 表示 `FILES_DIR` 中是否存在该文档的原始文件。

## 原始文件

```http
GET /api/documents/:id/file
```

按文档扩展名和 MIME 返回内容：PDF 为 `application/pdf`，Markdown 为 `text/markdown`，TXT/CSV 为文本类型，其他格式作为附件下载。文件不存在或 `FILES_DIR` 未配置时返回 404。

示例服务不包含认证；生产接入时必须在外层保护这个端点，避免未授权下载原文。

## 删除文档

```http
DELETE /api/documents/:id
```

返回 `{ "deleted": true }`，同时删除切片和向量。

## 对话

```http
POST /api/chat
Content-Type: application/json
```

```json
{
  "query": "退款政策是什么？",
  "sessionId": "session-1",
  "userId": "demo-user",
  "topK": 6,
  "useMemory": true
}
```

字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `query` | 是 | 1 到 8000 字符 |
| `sessionId` | 否 | 不传则生成新会话 |
| `userId` | 否 | 记忆作用域；不传则不召回/写入记忆 |
| `topK` | 否 | 1 到 50，默认取服务端配置 |
| `useMemory` | 否 | `false` 时跳过本轮记忆召回和自动写入 |

响应为 `text/event-stream`。

### SSE 事件

每个事件都有 `event:` 和 JSON `data:`。

`sources`：

```json
{
  "type": "sources",
  "sources": [
    {
      "index": 1,
      "chunkId": 1,
      "docId": "8fb880a...",
      "docName": "text-zh.pdf",
      "pageNo": null,
      "headingPath": "员工手册",
      "score": 0.75,
      "distance": 0.25,
      "text": "一、退款政策 ...",
      "snippet": "一、退款政策 ...",
      "retrieval": {
        "vectorRank": 1,
        "ftsRank": 2,
        "vectorScore": 0.75,
        "rrfScore": 0.032
      }
    }
  ],
  "memories": [
    {
      "id": "97093245-...",
      "text": "用户喜欢简洁的回答，并希望先给出结论。",
      "score": 0.8,
      "distance": 0.2,
      "createdAt": "2026-12-09T01:18:31.249Z"
    }
  ],
  "sessionId": "session-1",
  "rewrite": {
    "original": "那退款呢？",
    "query": "退款政策包含哪些条件？"
  }
}
```

`rewrite` 只在检索前改写了追问时出现；原始问题仍保存在会话历史中。

`token`：

```json
{ "type": "token", "token": "退款" }
```

`done`：

```json
{
  "type": "done",
  "sessionId": "session-1",
  "messageId": 12,
  "citations": { "valid": [1], "invalid": [] }
}
```

`error`：

```json
{ "type": "error", "code": "CHAT_MODEL_FAILED", "message": "..." }
```

示例：

```bash
curl -N -X POST http://localhost:3000/api/chat \
  -H 'content-type: application/json' \
  -d '{"query":"退款政策是什么？","sessionId":"s1","userId":"demo-user"}'
```

## Wiki

Markdown 笔记上传后会自动建立 Wiki 索引。支持 frontmatter：

```yaml
---
title: 退款政策
tags: [客服, 政策]
aliases: [退款]
---
```

正文中的 `[[物流时效]]` 和 `[[物流时效|配送]]` 会生成双链。

### 笔记列表

```http
GET /api/wiki
```

返回 `notes`，包含 `docId`、`title`、`slug`、`tags`、`updatedAt`、`backlinkCount`。

### 新建笔记

```http
POST /api/wiki
Content-Type: application/json

{ "title": "售后处理手册" }
```

创建 Markdown 笔记并返回完整详情；标题必须唯一，包括已有别名。删除仍使用 `DELETE /api/documents/:id`，前端提供 5 秒撤销窗口。

### 笔记详情

```http
GET /api/wiki/:id
```

返回 `body`、`markdown`、`aliases`、`frontmatter`、`links` 和 `backlinks`。`links[].targetDocId` 为 `null` 表示目标笔记尚未创建。`markdown` 包含 frontmatter，可直接编辑。

### 编辑笔记

```http
PUT /api/wiki/:id
Content-Type: application/json

{ "markdown": "---\ntitle: ...\n---\n\n# ..." }
```

保存后原地替换切片、向量和 FTS，保留原 `docId`；标题、标签、双链和原稿会同步更新。首次编辑前会自动保存上一版。修改标题时，旧标题和旧 slug 会自动加入别名，已有 `[[旧标题]]` 链接继续解析。

### 版本历史

```http
GET /api/wiki/:id/revisions
GET /api/wiki/:id/revisions/:revisionId
```

列表返回 `id`、`title`、`chars`、`createdAt`；详情额外返回完整 `markdown`。每个笔记只保留最近 50 个版本。恢复版本会走同一条编辑流程，并先把当前版本写入历史。

### 图谱

```http
GET /api/wiki/graph
```

返回 `{ nodes, edges }`，边来自已解析的双链。删除文档时对应 Wiki 笔记和边会一起移除。

### 原稿

```http
GET /api/sources
GET /api/sources/:id
```

每次入库后的规范化 Markdown 会保存为原稿，包含 `parser`、`pageCount`、`chars` 和 `markdown`。列表会排除 `Wiki · ` 生成页。

### 生成 Wiki 笔记

先生成预览，不写入：

```http
POST /api/wiki/compile
Content-Type: application/json

{ "topic": "退款流程", "docIds": ["doc-a", "doc-b"] }
```

`docIds` 省略时使用所有原稿。响应是 `{ title, markdown, sources }` 草稿。

确认后保存：

```http
POST /api/wiki/apply
Content-Type: application/json

{ "title": "退款流程", "markdown": "...", "sources": ["refund-policy.md"] }
```

保存会写入 Wiki、切片和 RAG 索引；相同主题会替换旧页面。

## 记忆

### 列表

```http
GET /api/memories?userId=demo-user&topK=100
```

```json
{
  "memories": [
    {
      "id": "97093245-6a51-48c0-b0cb-a7790a4429ab",
      "text": "用户喜欢简洁的回答，并希望先给出结论。",
      "score": 0,
      "distance": 0,
      "createdAt": "2026-12-09T01:18:31.249Z"
    }
  ]
}
```

### 新增

```http
POST /api/memories
Content-Type: application/json
```

```json
{ "userId": "demo-user", "text": "回答保持简洁，先给结论" }
```

返回 `201` 和新建的记忆。mem0 开启 `infer` 时可能改写为抽取后的文本。

### 删除

```http
DELETE /api/memories/:id?userId=demo-user
```

返回 `{ "deleted": true }`。不存在时返回 404。

## 错误码

| 错误码 | HTTP | 说明 |
| --- | --- | --- |
| `INVALID_INPUT` | 400 | 参数不合法 |
| `NOT_FOUND` | 404 | 文档或记忆不存在 |
| `DOCUMENT_TOO_LARGE` | 413 | 超过上传限制 |
| `UNSUPPORTED_FORMAT` | 415 | 不支持的文件格式 |
| `OCR_REQUIRED` | 422 | 含扫描页且没有可用 OCR provider，`pages` 为 1-indexed |
| `OCR_FAILED` | 502 | OCR sidecar 失败或缺少页结果，`pages` 为相关页码 |
| `TOO_MANY_PAGES` | 422 | 超过页数限制 |
| `ENCRYPTED_DOCUMENT` | 422 | 加密文档 |
| `MALFORMED_DOCUMENT` | 422 | 结构损坏 |
| `RESOURCE_LIMIT` | 422 | 解析资源超限 |
| `EMPTY_DOCUMENT` | 422 | 没有可入库文本 |
| `EMBEDDING_FAILED` | 502 | 嵌入服务失败 |
| `CHAT_MODEL_FAILED` | 502 | 对话模型失败 |

错误响应：

```json
{
  "error": "PDF contains scanned or image-only pages that need OCR: 2, 3",
  "code": "OCR_REQUIRED",
  "pages": [2, 3]
}
```

未知的 `/api/*` 路径返回 JSON 404，不会落到前端 `index.html`。