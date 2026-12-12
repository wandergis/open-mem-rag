# VLM 整页 OCR spike

日期：2026-12-12

目标：验证把 PDF 页面渲染成图片，交给多模态模型直接转 Markdown，能否替代传统 OCR 处理复杂排版。

参考：[magicrew/doc7](https://github.com/magicrew/doc7) 的整页视觉理解思路。

## 模型

网关 `qwen-token-plan/deepseek-v4.1-flash-1017`：

- `modalities.input`: `["text", "image"]`
- 1M context，384k max output
- 价格：prompt `$0.15/M`，completion `$0.60/M`
- 支持 `reasoning_effort`: `low` / `high` / `max`

测试请求：`temperature: 0`，`max_tokens: 8192`，`reasoning_effort: "low"`，图片 150 DPI JPEG。

## 样本与结果

| 页面 | 类型 | 耗时 | 输出字符 | completion tokens | reasoning tokens | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 星云仓储 p1 | 数字版，标题+表格 | 5.0s | 488 | 1147 | 835 | 完整，表格 4 行正确 |
| 数字贸易 p9 | 数字版，16 行表格 | 11.4s | 1283 | 2933 | 2176 | 表头、15 行数据、数字全部正确 |
| 计算机学报 p1 | 双栏学术页 | 12.5s | 2547 | 2633 | 1620 | 标题、作者、上标、摘要、关键词、英文摘要、脚注正确 |
| 扫描件 p1 | 无文本层图片 | 6.6s | 483 | 1456 | 1149 | 完整转录，无传统 OCR |
| 数字中国 p10 | 柱状图+正文+脚注 | 19.7s | 742 | 3692 | 3233 | 图表数值、趋势、正文和脚注正确 |

成本按网关价格估算约 `$0.0008–$0.0024/页`，平均约 `$0.0016/页`；1000 页约 `$1.6`。reasoning token 占 completion 的 60–88%，是主要成本。

## 24 页复测

用 `scripts/vlm-bench.ts` 跑了 24 页，覆盖表格、双栏论文、政府报告、课件、扫描件、Chrome 打印件、双语年报和空白页，并发 1：

- 成功 24/24，失败 0。
- 总耗时 320 秒，平均 13.3 秒/页。
- prompt 30,612 token，completion 62,199 token，其中 reasoning 51,277 token（82.4%）。
- 按网关价格估算总成本 `$0.0419`，平均 `$0.00175/页`。
- 空白页输出「不可读」，没有编造内容。
- 表格页 17–18 行 pipe table；扫描件 6 行表格；年报财务摘要 9 行。
- 课件页补出了背景视觉描述；图表页补出了坐标轴、图例、数值和趋势。

平均字符数与 PDFium 文本层接近；VLM 在课件、图表和视觉描述上更长。正文页没有明显漏段。

## 观察

### 1. 复杂版面确实能处理

- 数字版表格：16 行完整重建，列对齐，数字没有错位。
- 双栏论文：阅读顺序正确，作者上标、摘要、英文摘要和脚注都保留；ODL fast 在作者行会碎片化，anydoc 直接 `needsOcr`。
- 扫描件：不依赖 PaddleOCR，整页直接识别，字符正常，没有 CJK 兼容字符。
- 柱状图：能读出 2021–2025 五个数值、纵轴刻度、图例和趋势，并以 `> [Visual]` 描述。
- 中文换行空格自然消失，输出比 ODL 默认换行更干净。

### 2. `max_tokens` 必须给够

第一次用 `max_tokens: 4096` 时：

- 数字贸易表格页把 4014 token 全花在 reasoning，正文只输出 140 字后被截断。
- 计算机学报页直接返回 502，错误信息是“whole output spent on reasoning”。

调到 `8192` 并设 `reasoning_effort: "low"` 后两页都正常。整页 OCR 的默认预算至少 8192，密集页面可以给 12288。

### 3. 延迟与并发

单页 5–20 秒。44 页文档串行约 4–14 分钟；4 个页面 worker 可以把墙钟时间压到 1–4 分钟，但要受模型端并发和速率限制约束。

### 4. 质量与风险

- 这是生成式转录，不是确定性 OCR。需要 `temperature: 0`、固定 prompt、固定模型版本，并保留每页的模型和 prompt hash。
- 数字、单位、表格关系仍可能出错；有文本层时可以拿 PDFium/ODL 文本做数值校验，doc7 也单独做了 numeric grounding。
- 不提供 bbox，只能做到页级引用。
- 页眉页脚、印章、手写、超小字号仍需单独测试；150 DPI 对这些内容可能不够，doc7 默认 220 DPI。

## 推荐接入方式

优先做 `VlmOcrProvider`，不要先替换整个 PDF 链路。

1. 保留现有 `pdf-inspector` / OpenDataLoader 文本提取和 `pagesNeedingOcr` 判断。
2. 只把扫描页、低文本页和复杂表格页渲染成图片，交给 VLM。
3. 通过现有 `OcrProvider.ocrPages()` 接口返回页级 Markdown，复用 `ON_SCANNED_PAGES=ocr` 的合并逻辑。
4. 新增 `OCR_PROVIDER=vlm` 或 `OCR_PROVIDER=auto` 的 VLM 路由：
   - `VLM_BASE_URL`
   - `VLM_API_KEY`
   - `VLM_MODEL`
   - `VLM_DPI=150..220`
   - `VLM_MAX_TOKENS=8192`
   - `VLM_REASONING_EFFORT=low`
   - `VLM_CONCURRENCY=2..4`
5. 页面级重试：空输出、`finish_reason=length`、502 时提高 `max_tokens` 或降低图片尺寸后重试。
6. 失败页回退到 PaddleOCR classic/VL，不静默丢页。

整份文档都走 VLM 的 `PDF_PARSER=vlm` 可以作为第二阶段，用于纯扫描件或用户明确要求视觉理解的文件；数字版 PDF 继续优先用文本层，结果更确定。

## 结论

**可行，且质量足够好。** 在我们测试的 5 页上，DeepSeek V4.1 Flash 1017 对表格、双栏论文、扫描件和图表都给出了可用结果，明显优于当前 anydoc 在这些页面上的表现。

它适合作为**复杂页/扫描页的可选 OCR 后端**，不适合无条件替换所有 PDF 解析。没有 PaddleOCR-VL sidecar 时，直接复用主问答的多模态模型最省事；有 GPU 或已部署 VL 时，VL 通常更快、更便宜。24 页复测已完成；剩余工作是把同一批页面交给 PaddleOCR classic、PaddleOCR-VL 和 OpenDataLoader，做字符准确率、表格完整率和延迟的同页对比，再决定默认路由。

## 实现状态

已实现 `OCR_PROVIDER=vlm`：

- `VlmOcrProvider` 只渲染 `pagesNeedingOcr`，或 `OCR_ALL_PAGES=true` 时渲染整本。
- PDFium WASM + `jpeg-js` 渲染 JPEG，`maxDimension` 默认 1800。
- `max_tokens` 默认 8192；`finish_reason=length` 时翻倍到 16384 重试一次。
- 配置 classic/VL 时自动回退；没有回退才抛 `OCR_FAILED`。
- 服务器环境变量入口和模块注入入口都已接好。
- `OCR_PROVIDER=auto` 支持 `OCR_AUTO_VLM=off|fallback|complex`：简单扫描走 classic，表格/公式/复杂页走 VL 或 VLM，失败按链回退。
- OpenDataLoader/MuPDF 会返回页级 `hasTable`/`hasFormula` 信号；`OCR_ROUTE_COMPLEX_PAGES=true` 可把带文本层的表格页也送 OCR。
- `npm run bench:vlm -- <manifest.json> <output-dir>` 可复跑页级对比；manifest 每项是 `{ "pdf": "...", "page": 1, "label": "..." }`。
- 服务端在 `CHAT_PROVIDER=openai|magpie` 且主模型支持 image 时，`VLM_*` 留空会复用 `OPENAI_*`/`MAGPIE_*`；没有 VL sidecar 也能直接接入 VLM。
- 24 页复测见上文；结果写入 `<output-dir>/results.json`，每页 Markdown 和 PDFium 文本分别保存。
