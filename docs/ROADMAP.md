# 路线图与优化项

这份文档记录后续可能做的迭代。原则是**先测量，再优化**，不为“看起来更完整”而堆功能。

当前版本 `0.11.0` 已经具备：

- 文本 PDF、Office、EPUB、CSV、Markdown、TXT 入库
- bge-m3 向量 + jieba FTS5 混合检索 + RRF
- 引用溯源、SSE 对话
- mem0 OSS 长期记忆
- 资料库、记忆、设置和移动端工作台
- 追问查询改写，复用对话模型，超时回退
- 青瓷（默认）、纸白、墨黑、炭火四套主题，`⌘K` 命令面板，乐观删除与撤销提示

后续按 P0、P1、P2 排序。

## 已完成

- [x] 检索评估集：7 份中文资料、28 个切片、47 条查询，覆盖 semantic / exact / table / multi-hop。见 [evaluation.md](evaluation.md)。
- [x] OCR provider 与路由层：`OcrProvider`、`HttpOcrProvider`、`RoutingOcrProvider`、classic/VL 回退、mock 测试；classic 与 VL sidecar 均已接入。
- [x] classic OCR sidecar：PaddleOCR PP-StructureV3、pypdfium2 渲染、HTML 表格转 Markdown、Node 与 sidecar 双层并发队列。
- [x] classic OCR 真机验收（部分）：2 vCPU/7.8 GB 环境可跑通扫描页和表格页，热请求 44 到 54 秒/页，内存约 3.3 GB；公式识别超过 12 分钟未完成，默认关闭。详见 [ocr-acceptance.md](ocr-acceptance.md)。
- [x] `ocrAllPages` + PDFium WASM：纯扫描件不依赖 pdf-inspector，通过 PDFium WASM 取页数并全页 OCR；Intel Mac 本地端到端已跑通。
- [x] PaddleOCR-VL sidecar 骨架：PaddleOCRVL 管线、pypdfium2 渲染、llama-server 远程 VLM、同一 `/ocr` contract。真实模型验收待做。
- [x] PaddleOCR-VL 接口验收：mock llama-server 下 sidecar 和 Node 全页 OCR 均跑通；Q4_K_M compose 和模型目录已就绪。真实 Q4 推理待 GPU。
- [x] 工作台 UI 重构：四套主题、命令面板、键盘焦点管理、渐进披露的设置页、文档与记忆的乐观更新和撤销、上下文感知空状态、移动端 375px 适配。
- [x] 查询改写：`auto` 模式识别追问，复用同一个对话模型补全检索问题，不新增模型服务；超时或失败回退原问题，`sources` 事件返回改写信息。
- [x] 多轮改写评估：40 条带历史追问，对比原问、人工改写和真实改写；bge-m3 + Magpie 下 auto 改写把 recall/MRR/NDCG 从 97.5/84.6/87.9 提升到 100/98.8/99.1，平均改写耗时约 1.1 秒。
- [x] 改写实体一致性校验：拒绝改换版本、添加未出现 SKU、丢失原问题数字的改写。
- [x] 原文查看 PoC：原文件写入 `FILES_DIR`，资料库可打开 PDF 或 Markdown/TXT 预览；引用面板懒加载 EmbedPDF，按页跳转并搜索高亮片段；桌面和 375px 移动端已跑通。
- [x] 可选 LiteParse/OCRia PDF 解析器：`PDF_PARSER=liteparse`、CLI 冒烟脚本、许可证和平台限制已写入文档；中文扫描件准确率对比待在支持 OCRia 的机器上完成。
- [x] OpenDataLoader PDF spike：12 份 PDF（9 份真实中文、632 页）复测；ODL 全部可解析，阅读顺序、标题和页码优于 anydoc，anydoc 有 3 份真实文档抛 `needsOcr`；Chrome/Skia 字符映射和空文本页需要守卫。详见 [opendataloader-spike.md](opendataloader-spike.md)。
- [x] 可选 OpenDataLoader 解析器：`PDF_PARSER=opendataloader`，关闭图片、保留页码、H4–H6 降级、CJK 行合并、Skia/PDF 走 PDFium、空文本页接入 OCR。默认链路不变。
- [x] 可选 MuPDF 解析器：`PDF_PARSER=mupdf`，通过 PyMuPDF 提取按页文本和表格；AGPL/商业许可，外部安装，不随仓库分发。
- [x] OpenDataLoader 常驻 JVM sidecar：`sidecars/opendataloader/`、`OPENDATALOADER_URL` 和 token 鉴权；44 页白皮书热请求约 0.9 秒，服务端不再每次启动 JVM。
- [x] VLM 整页 OCR provider：`OCR_PROVIDER=vlm`，PDFium 按页渲染 JPEG、OpenAI 兼容视觉模型、截断/空输出重试、classic/VL 回退；5 页实测表格、双栏论文、扫描件和图表均可用。
- [x] 页级 OCR 路由：`OCR_PROVIDER=auto` + `OCR_AUTO_VLM=off|fallback|complex`；简单扫描走 classic，表格/公式/复杂页走 VL 或 VLM，失败按链回退。OpenDataLoader/MuPDF 提供 `hasTable` 页级信号，`OCR_ROUTE_COMPLEX_PAGES` 可把带文本层的表格页也送 OCR。
- [x] Wiki Phase 1：Markdown frontmatter、`[[双链]]`、反向链接、标签、只读笔记页和本地图谱。
- [x] Wiki Phase 2：`source_notes` 原稿层、来源选择、预览/批准两步生成；`WikiCompiler` 从选中原稿生成带 `sources` 和来源段的页面；Markdown 编辑器原地重建索引并同步原稿；版本历史、行级 diff 和恢复；新建/删除撤销与改名别名保护。

## P0：下一轮优先

| 项目 | 为什么 | 验收 |
| --- | --- | --- |
| PaddleOCR-VL Q4 真机验收 | 接口已通，还没有真实模型质量数据 | 复杂表格、公式、双栏样张；表格完整率、公式 LaTeX、显存和延迟达标 |
| Classic OCR 吞吐 | 2 vCPU 下延迟高，公式不可用 | 4 vCPU 或 GPU 复测；公式走 GPU 或 VL |
| Reranker（暂缓，见备忘） | RRF 只解决召回融合，不能判断最终相关性 | 先等 recall@20 与 recall@6 出现明显差距 |
| FTS 调优（暂缓，见备忘） | 中文 2 字词、型号、专有名词仍可能召回不稳 | 先等真实型号/编号漏召回 |
| 引用定位增强（测量完成） | Bbox 测量：真实文档正文覆盖率约 83%，表格和图片页较弱；见 [pdf-bbox-spike.md](pdf-bbox-spike.md)。暂缓数据库和查看器改造 | 触发：审计级引用、段落级高亮，或用户明确要求点击引用高亮原文区域 |
| 入库任务持久化 | 进程重启会丢失任务状态 | 任务落 SQLite，重启后继续或明确失败，可查询进度 |

### 备忘：暂缓项与触发条件（2026-12-09）

**引用定位**

- Bbox 测量已完成：12 份 PDF 中正文覆盖率约 83%，国务院白皮书 100%，进出口银行 78.3%，人大课件 60.7%。详见 [pdf-bbox-spike.md](pdf-bbox-spike.md)。
- 结论：bbox 适合作为可选精度层，不能替代页码和文本搜索。表格 chunk 命中较弱（碳市场 0/4、数字贸易 13/19），图片页和 OCR 页仍要靠页码兜底。
- 字符坐标/段落框暂缓。触发条件：审计级引用、用户明确要求段落级高亮，或扫描件必须精确高亮到段落或单元格。实现需要 `PdfParseResult.blocks`、`doc_chunks.bbox`、`Source.bboxes`、查看器高亮层和旧库迁移。
- Chrome/Skia PDF 的页码补齐已通过 PDFium 文本兜底实现；anydoc 兜底路径仍无页码，后续可用 PDFium 按页文本建立映射。
- 文件端点接入产品前补鉴权和文档级权限；整文件读内存改成流式或 Range 响应。
- EmbedPDF 保持懒加载。当前 viewer chunk 约 103 KB gzip，PDFium WASM 约 3.2 MB gzip；升级时关注包体积和移动端内存。

**检索**

- Reranker 暂缓。实测 bge-m3 混合检索 `topK=20` 为 recall 100% / MRR 97.1% / NDCG 98.0%，`topK=6` 为 97.9% / 96.8% / 97.3%，候选里的正确文档基本都在，排序提升空间很小。等真实长文档集出现 recall@20 与 recall@6 明显差距时再评估。
- FTS 调优暂缓到出现真实型号、编号或中文短词漏召回；当前 exact / table 评估均为 100%。
- 多轮改写集继续扩到 60–80 条，覆盖话题切换和更长的历史；实体一致性 guard 继续补规则。

**Embedding 性能**

- Intel CPU 上 `bge-m3` 单条 500 字文本约 20 秒，39 KB / 150 切片文件会超过 10 分钟。CPU-only 部署推荐 `quentinz/bge-small-zh-v1.5`（512 维，约快 12 倍，recall 持平，NDCG 低 1.6 个点），并换新的 `DB_PATH`。
- 代码默认仍保留 `bge-m3`；切换模型需要显式配置 `EMBED_MODEL`、`EMBED_DIM` 和新库。后续如果做自动迁移，再补 reindex 工具。

**OCR**

- LiteParse/OCRia-nano 已接为可选 `PDF_PARSER=liteparse`；下一步在 Linux/Apple Silicon 上用中文扫描件、表格和公式页对比 PaddleOCR-VL，记录准确率、耗时和内存。
- OCRia 权重是修改版 OpenRAIL，超过收入/融资阈值或用于竞争产品需要商业许可；保持外部安装，不随仓库分发。
- LiteParse 的 Tesseract 回退只用于冒烟；中文扫描件继续用 PaddleOCR classic，复杂版面用 VL。
- PaddleOCR-VL Q4 真机验收仍受 GPU、模型文件和网络限制；接口和 mock 链路已通。
- Classic OCR 的公式识别默认关闭，等 GPU 或 VL 路径可用后再评估。
- GPU 能力已预留接口：
  - `PdfParser` 可接 MinerU 或其他整份 PDF 解析器，不绑定具体模型。
  - `OcrProvider` / `OcrRouter` 可按页接 classic、VL 或新后端。
  - VL sidecar 已暴露 `USE_CHART_RECOGNITION`、`USE_SEAL_RECOGNITION`，可直接打开图表和印章识别。
  - 跨页表格还缺一个整份 PDF 的 sidecar 入口：后续增加 `/parse`，内部调用 `pipeline.predict(pdf)` + `restructure_pages(merge_tables=True)`，再接回现有页码和 Markdown。
  - 有 GPU 后先用同一批中文扫描件、表格、公式和印章页对比 PaddleOCR-VL、MinerU，再决定是否引入第二解析器。

### 评估指标

建议先固定一组指标，再改检索：

- `recall@6`：正确片段是否进入前 6
- `nDCG@10`：排序质量
- `citation accuracy`：回答引用是否指向真正依据
- `answer faithfulness`：回答是否只使用资料
- `p95 first token`：首 token 延迟
- `ingest p95`：单文档入库耗时

初始目标可以是 `recall@6 >= 0.9`、`citation accuracy >= 0.95`，但先以真实基线为准。

### Reranker 方案

候选实现：

1. `bge-reranker-v2-m3` 通过 llama.cpp 或 ONNX 服务。
2. 独立 rerank HTTP 适配器，支持超时、并发上限和熔断。
3. 不引入 AGPL/GPL 依赖。

接口建议：

```ts
interface Reranker {
  rerank(query: string, candidates: Source[], topK: number): Promise<Source[]>;
}
```

RRF 之后重排，失败时保留原顺序。

### FTS 调优方向

- 加载领域词典，补充产品名、合同字段和内部缩写。
- 对型号和编号使用短语查询，避免被拆成过宽的单字。
- 给标题、章节路径和正文不同权重。
- 返回 FTS highlight，用于引用卡片高亮。
- 评估 OR 查询与 AND 查询在不同问题类型上的表现。

## P1：有明确需求后做

| 项目 | 说明 |
| --- | --- |
| OCR 质量控制 | classic/VL 的 CER、表格完整率、公式匹配、路由升级率和页面级缓存 |
| VLM OCR 质量评测 | provider 已接；下一步用 20–50 页对比 PaddleOCR classic/VL、OpenDataLoader 和 VLM 的字符准确率、表格完整率、延迟和成本，再决定默认路由。5 页参考数据见 [vlm-ocr-spike.md](vlm-ocr-spike.md) |
| 认证与租户 | API key/JWT、租户注册、配额、按租户 `dbPath`、文档级 ACL |
| 持久任务队列 | 入库和记忆写入可恢复，支持取消、重试、进度和失败原因 |
| 流式上传 | 不把整个文件读进内存；限制大小、页数、MIME 和压缩炸弹 |
| 可观测性 | 结构化日志、请求 ID、模型延迟、FTS/向量召回数、OCR 队列深度、每租户 token 用量 |
| 记忆治理 | 用户查看/删除/导出记忆、PII 脱敏、记忆同意开关和保留期 |
| 备份与迁移 | 每租户 schema 版本、`VACUUM INTO` 备份、恢复演练、静态加密 |
| 部署 | Dockerfile、compose 示例（Ollama、llama-server、应用）、健康检查和资源限制 |
| PDF 页面预览 | 引用跳转到原 PDF 页；需要页面图片或 PDF viewer，仍不引入 AGPL PDF 库 |
| OpenAPI | 为 HTTP API 生成规范文档，附 curl 示例 |

### OCR 的边界

OCR 不进入核心依赖。建议形态：

```ts
interface OcrProvider {
  ocrPages(input: { pdf: Buffer; pages: number[] }): Promise<Array<{
    pageNo: number;
    markdown: string;
  }>>;
}
```

由集成方提供实现。核心只负责识别 `OCR_REQUIRED`、传递页码和合并结果。

## P2：规模或产品需要时再做

| 项目 | 说明 |
| --- | --- |
| 多副本 | SQLite 单实例不适合共享写入；评估 Postgres + pgvector、libSQL/Turso 或按租户分片 |
| SDK | Node SDK、浏览器 SDK、Python 客户端 |
| Webhook | 文档入库完成、任务失败、记忆更新事件 |
| 多查询与 HyDE | 对复杂问题生成多个检索查询，成本更高，需要评估收益 |
| 会话摘要 | 长对话压缩，控制 `maxHistoryChars` 和上下文预算 |
| 分享与导出 | 会话导出 Markdown、引用导出、只读分享链接 |
| 负载与模糊测试 | 并发上传、长 PDF、损坏 PDF、超大表格、恶意提示词 |
| 供应链 | SBOM、依赖许可证扫描、镜像扫描、模型文件哈希 |
| 国际化 | 英文 UI 和英文文档，检索仍以中文为主 |
| 插件化适配器 | Embedding、Chat、Reranker、OCR 的独立 provider 包 |

## 不建议现在做

- 不要为了“完整”引入通用 Agent 框架。
- 不要在核心进程内加载 OCR 模型。
- 不要在没有评估集的情况下连续调 RRF 参数。
- 不要把 SQLite 换成 Postgres，除非部署确实需要多副本。
- 不要为少量页面加复杂设计系统或组件库。

## 选择下一项的方法

1. 用真实文档建立评估集。
2. 记录当前 recall、citation accuracy 和延迟。
3. 只做影响最大的一项。
4. 用同一评估集对比，不靠主观感觉。
5. 保留回退开关，例如 `HYBRID_SEARCH=false`。

## 相关文档

- [RAG 工程地图](rag-engineering.md)
- [架构与数据模型](architecture.md)
- [配置](configuration.md)
- [HTTP API](api.md)
- [开发与测试](development.md)
- [OpenDataLoader PDF spike](opendataloader-spike.md)
- [PDF bbox 引用测量](pdf-bbox-spike.md)
- [VLM 整页 OCR spike](vlm-ocr-spike.md)
- [实施计划](PLAN.md)
