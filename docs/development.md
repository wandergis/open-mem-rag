# 开发、测试与调试

## 环境

- Node.js 22+
- npm 11+
- Ollama 可选，用于真实 embedding 和本地对话
- Chrome 可选，用于浏览器验证

```bash
npm install
npm run typecheck
npm run web:typecheck
npm test
npm run web:build
npm run build
```

## 项目结构

```text
src/
  core/        # 数据库、切片、入库、检索、对话、记忆与 Wiki
  adapters/    # Ollama、OpenAI 兼容网关、Hono、LiteParse
  server.ts    # 示例 HTTP 服务
web/           # React + Vite 工作台
sidecars/      # classic OCR、PaddleOCR-VL 与 OpenDataLoader sidecar
test/          # 离线测试与 fixtures
eval/          # 中文检索与追问改写评估集
docs/          # 架构、配置、API、用法与计划
scripts/       # 冒烟测试、完整 E2E、Wiki 回填、PDF 批处理与 bbox 测量
```

各核心模块的职责见 [architecture.md](architecture.md#模块边界)。

OpenDataLoader sidecar 的单元测试用本地 HTTP mock，不需要 Java。真实镜像构建和健康检查见 `sidecars/opendataloader/README.md`。

## 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | `tsx watch src/server.ts`，API 与静态文件 |
| `npm run web:dev` | Vite 开发服务器，端口 5173，代理 `/api` |
| `npm run web:build` | 构建 `web/dist` |
| `npm run web:typecheck` | 前端 TypeScript 检查 |
| `npm run typecheck` | 后端与脚本 TypeScript 检查 |
| `npm test` | Vitest 离线测试 |
| `npm run build` | 编译 `src` 到 `dist` |
| `npm start` | 运行 `dist/server.js` |
| `npm run smoke:gateway` | OpenAI 兼容网关冒烟，HashEmbedder |
| `npm run smoke:liteparse` | LiteParse/OCRia 解析单个 PDF，打印耗时与预览 |
| `npm run measure:bbox` | 测量 OpenDataLoader 输出中 chunk 到 bbox 的映射覆盖率 |
| `npm run odl:batch` | 用一个 JVM 批量转换目录内 PDF，输出 Markdown + JSON |
| `npm run bench:vlm` | 按 manifest 跑 VLM 整页 OCR，输出 Markdown、PDFium 文本和 token/耗时 |
| `npm run wiki:backfill` | 从已保存的 Markdown 原文补建 Wiki 笔记和双链 |
| `npm run smoke:full` | bge-m3 + OpenAI 兼容网关 + mem0 完整 E2E |

## 测试结构

| 文件 | 覆盖 |
| --- | --- |
| `test/chunker.test.ts` | 标题、表格、重叠、代码围栏、normalize |
| `test/ingest.test.ts` | 文本 PDF、CSV、Markdown、TXT、UTF-16、去重、扫描页 reject/skip、隔离、删除 |
| `test/chat.test.ts` | 事件顺序、历史、记忆开关、自动记忆、引用校验、错误 |
| `test/hybrid.test.ts` | 混合检索、FTS 元数据、关闭混合、老库回填 |
| `test/rewrite.test.ts` | 追问识别、改写调用、超时/错误回退、输出清洗 |
| `test/ocr.test.ts` | OCR 路由、classic/VL 回退、HTTP provider 并发、全页 OCR、入库合并 |
| `test/liteparse.test.ts` | LiteParse JSON 映射、CLI 调用、注入 PDF parser 入库 |
| `test/opendataloader.test.ts` | OpenDataLoader 选项、PDFium 兜底、标题降级、空页检测 |
| `test/opendataloader-sidecar.test.ts` | sidecar HTTP 契约、鉴权头、选项转发、错误映射 |
| `test/mupdf.test.ts` | MuPDF JSON 映射、表格开关、空页检测 |
| `test/pdf-markdown.test.ts` | 页面拆分、CJK 行合并、H4–H6 降级、表格换行清理 |
| `test/pdfium-text.test.ts` | Skia/PDF 识别、PDFium 按页文本、CJK 兼容字符、页面 JPEG 渲染 |
| `test/vlm-ocr.test.ts` | VLM 请求、截断重试、classic/VL 回退、表格换行清理 |
| `test/parser-ocr.test.ts` | 解析器空文本页的 reject/skip/OCR 合并 |
| `test/wiki.test.ts` | frontmatter、标签、双链、反向链接、图谱、删除级联、LLM 生成页替换 |
| `test/api.test.ts` | 上传任务、SSE、413、配置与记忆接口 |
| `test/ollama.test.ts` | `/api/embed` 批处理、`/api/chat` NDJSON |
| `test/openai.test.ts` | SSE content 解析、reasoning 忽略、参数 |
| `test/mem0.test.ts` | mem0 适配器的 add/search/list/forget 参数 |
| `test/mem0-integration.test.ts` | 真实 mem0 OSS + mock embedding，模块接线 |
| `test/pdf-inspector.test.ts` | 真实 pdf-inspector，平台不可用时跳过 |
| `eval/run.ts` | 单轮中文检索评估，输出 recall、MRR、NDCG、phrase |
| `eval/run-rewrite.ts` | 多轮追问评估，对比原问、人工改写和真实改写 |

测试默认使用 `HashEmbedder` 和 `MockChatModel`，不会访问网络。

## 检索评估

```bash
npm run eval              # HashEmbedder + 混合检索
npm run eval:vector       # 纯向量对照
npm run eval:real         # 真实 bge-m3
npm run eval:ci           # CI 阈值，不写结果文件
npm run eval:rewrite      # 多轮追问 reference 对照
npm run eval:rewrite:real # bge-m3 + 真实改写模型
```

评估集和指标定义见 [evaluation.md](evaluation.md)。改检索、分词、改写或 reranker 后，先跑同一套评估，再决定是否保留。

## 真实链路

### OpenAI 兼容网关 + 真实 LLM

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8000/v1
export OPENAI_API_KEY=...
export OPENAI_MODEL=your-model
npm run smoke:gateway
```

### bge-m3 + OpenAI 兼容网关 + mem0

```bash
ollama pull bge-m3

export OPENAI_BASE_URL=http://127.0.0.1:8000/v1
export OPENAI_API_KEY=...
export OPENAI_MODEL=your-model
npm run smoke:full
```

完整 E2E 会验证：

- 中文文本 PDF 入库和语义检索
- 带引用编号的流式回答
- 第一轮偏好写入 mem0
- 新 session 仅靠 mem0 记忆回答偏好

### Linux 原生依赖

`pdf-inspector` 在 macOS x64 没有预编译包。需要验证真实路径时，用 Linux 容器：

```bash
docker run --rm --platform linux/amd64 \
  -v "$PWD":/app -w /app node:22-bookworm-slim \
  sh -lc "npm ci && npm test"
```

## 混合检索

中文检索默认使用 `jieba-wasm` 生成 FTS5 词项，再用 RRF 与 bge-m3 向量结果融合。Jieba 只用于 FTS，不参与切片和 embedding。

```bash
HYBRID_SEARCH=true
HYBRID_CANDIDATES=4
RRF_K=60
```

关闭混合检索：

```bash
HYBRID_SEARCH=false
```

老数据库打开时会自动补齐缺失的 `fts_chunks` 行。新增或删除文档时，`doc_chunks`、`vec_chunks`、`fts_chunks` 在同一个事务里更新。

## 查询改写

```bash
QUERY_REWRITE=auto
QUERY_REWRITE_TIMEOUT_MS=3000
QUERY_REWRITE_HISTORY_TURNS=4
```

改写复用 `ChatModel`，不新增模型服务。`auto` 只在有历史且问题像追问时触发；超时或失败回退原问题。调试时把 `LOG_LEVEL=debug` 打开可以看到原问题和改写结果。

## OCR provider

OCR sidecar 不在 Node 进程内运行。`RoutingOcrProvider` 按页选择 classic 或 VL，`HttpOcrProvider` 只负责 HTTP 和结果校验。

```bash
ON_SCANNED_PAGES=ocr
OCR_PROVIDER=auto
OCR_CLASSIC_URL=http://127.0.0.1:8081/ocr
OCR_VL_URL=http://127.0.0.1:8082/ocr
```

测试不需要模型，`test/ocr.test.ts` 使用 fake provider 和 mock HTTP 服务。

classic sidecar：

```bash
cd sidecars/classic-ocr
docker compose up --build
python -m unittest discover -s tests -v
```

Sidecar 的 Markdown 表格转换测试不加载 PaddleOCR。真实 OCR 模型验证需要单独准备 PDF 样张和 CPU/GPU。

## Web 界面

前端在 `web/`，React 19 + Vite 7。设计方向：

- 暖纸色背景、墨色侧栏、朱砂强调
- 宋体标题配中文无衬线正文
- 卡片克制，更多使用细分隔线、编号和留白
- 引用面板作为回答的证据区，不做装饰性卡片网格
- 移动端底部导航，引用面板变成可开合浮层
- 纸白、墨黑、青瓷、炭火四套主题，`⌘K` 命令面板，删除先执行再给撤销窗口

关键文件：

- `web/src/App.tsx`：页面切换、本地偏好、文档刷新、命令面板动作
- `web/src/api.ts`：HTTP 与 SSE 解析
- `web/src/theme.ts`：主题列表、迁移和循环顺序
- `web/src/components/CommandPalette.tsx`：键盘命令面板与焦点管理
- `web/src/components/Toast.tsx`：带撤销动作的提示
- `web/src/views/ChatView.tsx`：流式对话、引用、记忆标签
- `web/src/views/LibraryView.tsx`：上传、任务轮询、文档管理
- `web/src/views/MemoryView.tsx`：mem0 记忆管理
- `web/src/views/SettingsView.tsx`：只读服务端配置和本地偏好
- `web/src/styles.css`：设计 Token、响应式、四套主题

### 浏览器验证清单

1. 上传一份中文文本 PDF、Markdown 或 TXT，确认任务状态从 processing 到 completed。
2. 提问，确认先出现 `sources`，再逐字出现 `token`，最后 `done`。
3. 点击引用编号，确认右侧资料卡高亮。
4. 回到资料库，点击眼睛图标：PDF 打开 EmbedPDF，Markdown/TXT 打开文本弹层；Markdown 可切换预览/源码。没有原文的旧文档显示“补存原文”。
5. 展开完整片段，点击“查看原文并定位”，确认 PDF 打开、跳到命中页并高亮片段；Esc 关闭。
6. 完成一轮问答后追问“那物流呢？”，确认引用面板显示改写后的检索词；单轮问题不显示。
7. 说一句偏好，确认记忆标签出现，刷新后仍在。
8. 关闭记忆，再提问，确认不召回 mem0。
9. 上传两篇带 `[[双链]]` 的 Markdown，打开 Wiki：确认笔记、原稿、反向链接和图谱节点可跳转。
10. 打开“生成笔记”，取消一份原稿，生成预览，确认草稿来源和正文后再保存。
11. 打开一篇笔记点“编辑”，修改正文和双链，`⌘S` 保存；确认切片和问答检索同步。
12. 打开“历史”，选择上一版查看 diff，再恢复；确认当前版本也进入历史。
13. 新建一篇笔记并改名，确认旧标题仍能通过双链跳转；删除后 5 秒内撤销。
14. 检查 375px 宽度：底部导航、Wiki、原稿、引用浮层、提示词按钮、设置页无横向溢出。
15. 切换纸白、墨黑、青瓷、炭火四套主题，刷新后保持。
16. 按 `⌘K` 打开命令面板，用方向键选择、Enter 执行、Esc 关闭。
17. 删除文档和记忆，确认列表立即更新，撤销后恢复。
18. 检查控制台无报错。

## 调试

### 服务端

```bash
tail -f data/server.log
curl -sS http://localhost:3000/health
curl -sS http://localhost:3000/api/config
```

### Ollama

```bash
ollama list
curl -sS http://localhost:11434/api/embed \
  -H 'content-type: application/json' \
  -d '{"model":"bge-m3","input":["测试"]}'
```

### 数据库

```bash
sqlite3 data/demo.db '.tables'
sqlite3 data/demo.db 'select id, name, chunk_count from docs;'
```

### 常见问题

| 现象 | 排查 |
| --- | --- |
| `Cannot find native binding` | `pdf-inspector` 没有当前平台预编译包，Linux 运行或使用 anydoc 回退 |
| `Only integers are allows for primary key` | `vec0` 主键必须传 `BigInt` |
| 回答没有引用 | 检查 `sources` 是否为空、`maxDistance` 是否过严 |
| 记忆页为空 | 检查 `userId`、`MEMORY_BACKEND`、mem0 的 embed/LLM 网关 |
| 上传一直 processing | 看 `data/server.log`，确认 Ollama embedding 可用 |
| Intel Mac 扫描页检测不可用 | `pdf-inspector` 无 darwin-x64 预编译包 |

## 代码约定

- 核心模块不读取 `process.env`，不依赖 Hono。
- 外部模型通过 `Embedder` / `ChatModel` 注入。
- 错误使用 `RagError` 和 `OcrRequiredError`。
- 公共 API 变更同步更新 `src/core/types.ts`、README 和 docs。
- 新增适配器放在 `src/adapters/`，并补 mock HTTP 测试。
- 不在核心路径引入 AGPL/GPL 依赖。

## 发布

```bash
npm version patch
npm run typecheck
npm run web:typecheck
npm test
npm run web:build
npm run build
git push --follow-tags
```
