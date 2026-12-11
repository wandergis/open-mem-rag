# Open Mem RAG

可嵌入 Node.js 的本地知识库与长期记忆模块，带一个可直接使用的 Web 工作台。

文档会转成 Markdown，切片后写入本地 SQLite。问答先并行召回资料和记忆，再交给本地 Ollama 或 OpenAI 兼容网关生成带引用的流式回答。

> 状态：`0.x`。核心模块和 API 已经可用，但接口、存储结构和默认 embedding 配置在 `1.0` 前仍可能调整。

[![CI](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/wandergis/open-mem-rag/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-1f1d1a)

<img src="docs/assets/ui-chat-light.png" alt="Open Mem RAG 对话工作台" width="100%" />

## 能做什么

- **本地优先**：文档、向量、会话和记忆都保存在本机，适合私有部署。
- **多格式入库**：文本 PDF、Office、EPUB、CSV、Markdown、TXT；扫描页会检测并交给可选的 OCR 服务，未配置时返回页码。
- **混合检索**：语义向量负责同义表达，中文关键词负责型号、编号和专有词，两路结果融合排序。
- **追问改写**：多轮追问复用对话模型补全成独立检索问题，超时或失败自动回退，不新增模型服务。
- **资料与记忆分轨**：引用和长期偏好分开展示，避免把用户偏好当成资料事实。
- **Wiki**：Markdown 双链、反向链接、标签、图谱、原稿和 LLM 生成页；笔记同时进入问答索引，支持编辑、历史版本与撤销删除。
- **自带工作台**：对话、资料库、Wiki、记忆和设置；四套主题、命令面板与移动端布局。

## 界面

<table>
  <tr>
    <td width="50%"><img src="docs/assets/ui-library.png" alt="资料库" /><br /><sub>资料库：上传、索引、原文查看与删除</sub></td>
    <td width="50%"><img src="docs/assets/ui-wiki.png" alt="Wiki 双链与图谱" /><br /><sub>Wiki：双链、反向链接、图谱与生成页</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/ui-chat-dark.png" alt="墨黑主题" /><br /><sub>墨黑主题</sub></td>
    <td width="50%"><img src="docs/assets/ui-mobile.png" alt="移动端" /><br /><sub>移动端：底部导航与引用面板</sub></td>
  </tr>
</table>

## 快速开始

需要 Node.js 22+ 和 [Ollama](https://ollama.com)。对话也可以换成任意 OpenAI 兼容网关。

```bash
ollama pull quentinz/bge-small-zh-v1.5
ollama pull qwen2.5:7b
```

`bge-small-zh-v1.5` 是 CPU 友好的 512 维默认示例；`qwen2.5:7b` 用于本地对话。质量优先或有多余算力时，可换用 `bge-m3`（1024 维）。

```bash
git clone https://github.com/wandergis/open-mem-rag.git
cd open-mem-rag

npm install
cp .env.example .env

npm run web:build
npm run dev
```

打开 <http://localhost:3000>。

模型网关、向量维度、OCR sidecar、LiteParse 和全部环境变量见 [配置](docs/configuration.md)。

## 作为模块使用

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

一个实例对应一个逻辑租户或知识库。认证、配额和连接池由集成方负责。仓库尚未发布到 npm；先执行 `npm run build`，再通过本地路径或 `npm link` 引入。完整参数、Wiki 接口和自定义适配器见 [模块用法](docs/usage.md)。

## 架构

```mermaid
flowchart LR
  File[文件] --> Parse[解析为 Markdown]
  Parse --> Chunk[中文切片]
  Chunk --> Index[(SQLite<br/>向量 + 全文索引)]
  Question[问题] --> Rewrite[追问改写]
  Rewrite --> Recall[资料与记忆并行召回]
  Index --> Recall
  Recall --> Answer[带引用的流式回答]
  Answer -.偏好写入.-> Memory[(长期记忆)]
```

示例服务只是一个 HTTP 适配器，核心模块不依赖 Web 框架。PDF 路由、OCR 分流、数据模型和记忆链路的细节见 [架构与数据模型](docs/architecture.md)。

## 文档

- [架构与数据模型](docs/architecture.md)
- [配置与环境变量](docs/configuration.md)
- [模块用法](docs/usage.md)
- [HTTP API 与 SSE](docs/api.md)
- [开发、测试与调试](docs/development.md)
- [检索评估](docs/evaluation.md)
- [路线图](docs/ROADMAP.md)

## 限制

- 扫描件 OCR 需要单独部署 sidecar；未部署时返回 `OCR_REQUIRED` 和页码。
- 不做多租户连接池、认证、计费、审计；这些属于集成方。
- SQLite 单实例；多副本需要按租户分片或替换共享存储。
- 示例上传会读入内存，任务状态存在进程内；生产需要持久队列和流式上传。
- 示例的原文端点没有认证，文件按整文件读入内存；生产需要鉴权并改为流式或 Range 响应。

## 贡献

欢迎 issue 和 pull request。提交前请运行 `npm run typecheck`、`npm run web:typecheck`、`npm test` 和 `npm run web:build`。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

安全问题请走私密报告，范围与依赖说明见 [SECURITY.md](SECURITY.md)。

## License

[MIT](LICENSE)