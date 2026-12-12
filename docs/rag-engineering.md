# RAG 工程地图

这份文档不是 RAG 教程，而是把本仓库放回完整的 RAG Pipeline 里，说明我们做了什么、主动不做什么，以及从 Demo 到生产还缺什么。

一句话结论：RAG 的难点在数据解析、检索质量、评测和可观测性，不在把 LLM 接上向量库。

## 这套系统在 Pipeline 里的位置

### 索引阶段

| 阶段 | 本仓库 | 说明 |
| --- | --- | --- |
| 接入 | HTTP 上传、文件目录、模块 `ingest()` | PDF、Office、EPUB、CSV、Markdown、TXT |
| PDF 解析 | `pdf-inspector` + anydoc；可选 OpenDataLoader、MuPDF、LiteParse | 页级分类、扫描页检测、页码和标题路径 |
| 扫描页 | classic OCR、PaddleOCR-VL、VLM 整页 OCR | 按 `pagesNeedingOcr` 和页级信号路由 |
| 清洗 | `normalizeMarkdown`、表格保护、CJK 行合并 | 保留标题层级和表格，去掉格式噪声 |
| 切片 | `chunkMarkdown` | 结构感知，默认 500 字、80 重叠，表格单独处理 |
| Embedding | Ollama `bge-small-zh-v1.5` / `bge-m3` | 512 维 CPU 默认，1024 维质量优先 |
| 关键词索引 | jieba-wasm + SQLite FTS5 | 型号、编号、专有词不靠语义猜 |
| 存储 | SQLite + sqlite-vec + FTS5 | 单文件、本地优先，没有外部向量数据库 |

### 检索与生成阶段

| 阶段 | 本仓库 | 说明 |
| --- | --- | --- |
| Query 理解 | `QueryRewriter` | 多轮追问改写成独立问题；失败回退原问题 |
| Query Embedding | 与索引同一个 Embedder | 维度必须和库一致 |
| 召回 | Dense KNN + FTS5 + RRF | 默认混合检索，可按配置关闭 |
| Rerank | 暂缓 | 实测 topK 6 → 20 的差距约 0.3–2.1 个百分点，先不加模型 |
| 上下文组装 | 文档片段 + 页码 + 标题路径 | 资料和记忆分轨，引用单独展示 |
| 生成 | Ollama / OpenAI 兼容网关 | 流式 SSE，提示词要求基于资料回答 |
| 引用 | 页级引用 + 原文查看 | 没有自动 Faithfulness 校验 |

## 我们自己的几个判断

**SQLite 是默认，不是妥协。** 一个知识库一个文件，备份和迁移就是拷目录。代价是横向扩展和并发能力有限；多租户、高并发场景需要按租户分片或换共享存储。

**解析是 RAG 的一等公民。** 中文 PDF 的扫描页、跨页表格、丢失的标题层级和 Chrome 打印件的字符映射，都会直接影响后面的切片和召回。我们为 PDF 做了页级分类、OCR/VLM 路由和页码保留，而不是把所有 PDF 都丢给一个文本提取器。

**混合检索是默认，不是可选优化。** 纯向量对型号、合同编号和专有词不稳定；jieba + FTS5 补上关键词召回，RRF 融合两路结果。

**追问改写复用主对话模型。** 多轮追问先改写成独立检索问题，超时或失败回退原问题，不新增模型服务。

**Reranker 先测量再决定。** 当前召回在 topK 6 已经较高，topK 20 的提升有限；加 Cross-Encoder 会增加模型、延迟和部署复杂度，暂时不做。

**引用做到页级，暂不承诺事实级校验。** 回答展示文档、页码、标题路径和片段；是否被资料支持仍需要人工抽查或额外的 claim-level 校验。

**记忆和 Wiki 不是文档检索的替代品。** 记忆保存用户偏好，Wiki 保存可编辑的双链笔记；两者都进入索引，但召回时和资料分轨展示。

**Wiki 图谱不是 GraphRAG。** 当前图谱是笔记之间的链接关系，不是实体抽取和关系推理；跨文档多跳分析需要单独的 GraphRAG 设计。

**VLM 是复杂页的一条路由，不是默认解析器。** 数字版优先文本层；扫描页和复杂版面按页选择 classic、VL 或 VLM。没有 VL sidecar 时，可以复用主问答的多模态模型。

**评测放在仓库里。** 检索评估和追问改写评估都有数据集和脚本，改检索或提示词后可以复跑；没有完整 RAG Golden Set 之前，不把离线指标当成生产质量。

## 主动不做的部分

| 能力 | 现状 | 原因 / 触发条件 |
| --- | --- | --- |
| 认证、租户、文档 ACL | 不做，交给集成方 | 核心是模块；企业权限模型差异大 |
| 分布式向量数据库 | 不做，SQLite 单实例 | 当前定位是单机/单租户；多副本按租户分片 |
| GraphRAG | 未实现 | 需要实体/关系 schema 和多跳评测；Wiki 图谱不替代 |
| Agentic RAG | 未实现 | 当前是固定检索链路；多步骤任务需要 planner/tool loop |
| HyDE、Contextual Retrieval、Parent-Child | 未实现 | 需要针对语料评测收益，不能默认堆技术 |
| Reranker | 暂缓 | 实测提升有限；先扩大评估集再决定 |
| 完整 tracing / token 仪表盘 | 只有请求 ID 和结构化日志 | 生产需要接入 OpenTelemetry 或现有 APM |
| 持久任务队列、流式上传 | 示例上传在进程内 | 生产需要可恢复队列、取消、重试和限流 |

## Demo 到生产还缺什么

| 能力 | 当前 | 生产要求 |
| --- | --- | --- |
| 检索质量 | 47 条中文查询 + 40 条追问改写 | 按业务建 Golden Set，覆盖真实问法、型号、日期和多跳 |
| 答案忠实度 | 页级引用，人工抽查 | claim-level 校验、拒答策略、引用覆盖率 |
| 权限 | 无认证和 ACL | API key/JWT、租户隔离、文档级权限 |
| 任务可靠性 | 进程内任务状态 | 持久队列、重试、取消、进度和失败原因 |
| 可观测性 | 请求 ID、日志、基础耗时 | 检索/重排/Prompt/模型/token 全链路 tracing |
| 备份与迁移 | SQLite 文件 | schema 版本、备份恢复演练、静态加密 |
| 扩展性 | 单 SQLite 实例 | 按租户分片或共享存储；连接池和限流 |
| 模型治理 | 固定模型和 prompt | 模型版本、prompt 版本、回归评测和灰度 |

## 如何评估

- [检索评估](evaluation.md)：47 条中文查询，覆盖语义、型号、表格和多跳；输出 Recall、MRR、NDCG、Phrase。
- 追问改写评估：40 条多轮对话，比较原问题和改写后的检索指标。
- `npm run eval:ci` 跑离线评估；真实 embedding 用 `npm run eval:real`。
- 当前评测覆盖“检索是否召回到正确片段”，不覆盖答案忠实度、拒答、权限和端到端任务完成率。

建议的扩展顺序：

1. 按真实业务问题建 Golden Set，先覆盖检索和引用。
2. 加答案忠实度和拒答评估。
3. 再做 rerank / HyDE / contextual retrieval 的 A/B，不先堆技术。
4. 最后考虑 GraphRAG 或 Agentic RAG。

## 阅读顺序

- [架构与数据模型](architecture.md)
- [配置与环境变量](configuration.md)
- [模块用法](usage.md)
- [检索评估](evaluation.md)
- [HTTP API](api.md)
- [路线图](ROADMAP.md)
- [OpenDataLoader spike](opendataloader-spike.md)
- [VLM OCR spike](vlm-ocr-spike.md)
- [PDF bbox 测量](pdf-bbox-spike.md)

## 最后

RAG 不是“把文档塞进向量库再问模型”。它是一套信息检索与知识组织工程：解析决定数据质量，切片决定召回边界，混合检索和改写决定能否找到正确信息，评测和可观测性决定系统能不能持续变好。

先把这些基础做扎实，再谈 GraphRAG 和 Agentic RAG。
