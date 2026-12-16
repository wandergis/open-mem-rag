# Open Mem RAG

[English](README.en.md) | 简体中文

可嵌入 Node.js 的本地 RAG 与长期记忆模块，自带 React 工作台。

支持 PDF、Office、EPUB、CSV、Markdown、TXT 入库，内置中文分词和混合检索；引用问答、长期记忆和 Wiki 共用一套本地索引。数据落在 SQLite 与本地文件目录，核心模块不依赖 Web 框架。

> 状态：`0.x`。核心模块和 API 已经可用，但接口、存储结构和默认 embedding 配置在 `1.0` 前仍可能调整。

[![CI](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-1f1d1a)

<img src="docs/assets/ui-chat-light.png" alt="Open Mem RAG 对话工作台" width="100%" />

## 为什么做这个

- **本地优先**：文档、向量、会话和记忆都在本机 SQLite 与 Ollama 中，适合私有部署。一个实例对应一个知识库或租户，`dbPath` 由调用方传入。
- **PDF 分层处理**：`pdf-inspector` 做页级分类和 Markdown 提取；扫描页与复杂版面按页路由到 classic OCR 或 PaddleOCR-VL，未配置 OCR 时返回 `OCR_REQUIRED` 和页码。
- **混合检索**：bge-small-zh / bge-m3 向量负责语义召回，jieba + FTS5 负责中文关键词、型号、编号和专有词，RRF 融合两路结果。默认 512 维，CPU 可跑。
- **引用问答**：引用包含文档、页码、标题路径、片段和召回分数；原文件保存在 `FILES_DIR`，可在内置查看器中按页定位。
- **长期记忆**：mem0 OSS 或内置 lightweight 后端按 `userId` 隔离；资料与记忆分轨召回，偏好不会混进引用。
- **Wiki**：Markdown 双链、反向链接、标签、图谱、原稿和 LLM 生成页；笔记与问答共用索引，支持编辑、50 版历史和撤销删除。
- **追问改写**：多轮追问复用当前对话模型改写成独立检索问题，超时或失败回退原问题，不新增模型服务。
- **可嵌入**：核心入口是 `createRagModule()`；Hono 与 React 只是示例适配器，认证、租户和配额由集成方实现。

## 界面

<table>
  <tr>
    <td width="50%"><img src="docs/assets/ui-library.png" alt="资料库" /><br /><sub>资料库：上传、索引、原文查看与删除</sub></td>
    <td width="50%"><img src="docs/assets/ui-wiki.png" alt="Wiki 双链与图谱" /><br /><sub>Wiki：双链、反向链接、图谱与生成页</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/ui-chat-dark.png" alt="墨黑主题" /><br /><sub>墨黑主题</sub></td>
    <td width="50%" align="center"><img src="docs/assets/ui-mobile.png" alt="移动端" width="220" /><br /><sub>移动端：底部导航与引用面板</sub></td>
  </tr>
</table>

## 快速开始

环境要求：

- Node.js 22+
- [Ollama](https://ollama.com)，用于默认 embedding 和本地对话
- 可选：任意 OpenAI 兼容网关，例如 vLLM、LM Studio、OpenAI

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

打开 <http://localhost:3000>。

默认使用 512 维 `bge-small-zh-v1.5`。质量优先时改用 `bge-m3` + `EMBED_DIM=1024`，并换一个 `DB_PATH`。OpenAI 网关、OCR sidecar 和全部环境变量见 [配置](docs/configuration.md)。

默认 PDF 链路是 `pdf-inspector + anydoc`。需要更强版面分析时可选 `PDF_PARSER=opendataloader`（Java 11+ 和 `@opendataloader/pdf`）或 `PDF_PARSER=mupdf`（Python + PyMuPDF，AGPL/商业许可）；扫描件仍走 OCR sidecar。没有 OCR VL sidecar 时，可以复用主问答的多模态模型做 VLM 整页 OCR，`OCR_AUTO_VLM` 控制复杂页路由。需要常驻 JVM 时设置 `OPENDATALOADER_URL` 并启动 `sidecars/opendataloader/`。

## 模块用法

```ts
import { createRagModule, OllamaEmbedder, OllamaChatModel } from "open-mem-rag";

const rag = createRagModule({
  dbPath: "./data/tenant_a.db",
  embedder: new OllamaEmbedder({ model: "quentinz/bge-small-zh-v1.5", dimensions: 512 }),
  chatModel: new OllamaChatModel({ model: "qwen2.5:7b" })
});

await rag.ingest({ filename: "manual.pdf", data: pdfBuffer });

for await (const event of rag.chat({ query: "退款政策是什么？", userId: "user-1" })) {
  if (event.type === "token") process.stdout.write(event.token);
}

await rag.close();
```

仓库尚未发布到 npm；先执行 `npm run build`，再通过本地路径或 `npm link` 引入。完整参数、事件类型、Wiki 接口和自定义适配器见 [模块用法](docs/usage.md)。

## 架构

```mermaid
flowchart LR
  File[文件] --> Parse[解析为 Markdown]
  Parse --> Chunk[中文切片]
  Chunk --> Index[(SQLite<br/>向量 + 全文索引)]
  Question[问题] --> Rewrite[追问改写]
  Rewrite --> Recall[资料与记忆并行召回]
  Index --> Recall
  Recall --> Answer[带页码的回答]
  Answer -.偏好写入.-> Memory[(长期记忆)]
```

示例服务只是 HTTP 适配器。PDF 路由、OCR 分流、数据模型和记忆链路见 [架构与数据模型](docs/architecture.md)。

## 检索评估

| 配置 | Recall@6 | MRR | NDCG@6 | Phrase |
| --- | --- | --- | --- | --- |
| HashEmbedder + 混合检索（CI） | 97.2% | 95.4% | 95.4% | 87.2% |
| bge-small-zh-v1.5 + 混合检索（默认） | 97.9% | 94.7% | 95.7% | 100% |
| bge-m3 + 混合检索 | 97.9% | 96.8% | 97.3% | 97.9% |

47 条中文查询，覆盖语义、型号、表格和多跳。多轮追问集 40 条：原问题 `97.5 / 84.6 / 87.9`，auto 改写后 `100 / 98.8 / 99.1`（Recall / MRR / NDCG）。指标定义、用例和 2 vCPU 实测见 [检索评估](docs/evaluation.md)。

## 文档

- [RAG 工程地图](docs/rag-engineering.md)
- [架构与数据模型](docs/architecture.md)
- [配置与环境变量](docs/configuration.md)
- [模块用法](docs/usage.md)
- [HTTP API 与 SSE](docs/api.md)
- [开发、测试与调试](docs/development.md)
- [检索评估](docs/evaluation.md)
- [路线图](docs/ROADMAP.md)

## 限制

- 扫描件 OCR 需要单独部署 sidecar；未部署时返回 `OCR_REQUIRED` 和页码。
- `PDF_PARSER=opendataloader` 需要 Java 11+ 和额外 npm 包；`PDF_PARSER=mupdf` 需要 Python + PyMuPDF，许可证为 AGPL-3.0 或商业许可。
- `OCR_PROVIDER=vlm` 用配置的视觉模型做页级 OCR；`OCR_AUTO_VLM` 控制复杂页优先和失败回退。
- 不做多租户连接池、认证、计费、审计；这些属于集成方。
- SQLite 单实例；多副本需要按租户分片或替换共享存储。
- 示例上传会读入内存，任务状态存在进程内；生产需要持久队列和流式上传。
- 示例的原文端点没有认证，文件按整文件读入内存；生产需要鉴权并改为流式或 Range 响应。

## 贡献

欢迎 issue 和 pull request。提交前请运行 `npm run typecheck`、`npm run web:typecheck`、`npm test` 和 `npm run web:build`。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

安全问题请走私密报告，范围与依赖说明见 [SECURITY.md](SECURITY.md)。

## License

[MIT](LICENSE)
