# OpenDataLoader PDF spike

日期：2026-12-12

测试版本：`@opendataloader/pdf` 2.6.0，OpenJDK 17，Docker `node:22-bookworm-slim`。

对比链路：`@firecrawl/anydoc` 0.2.5。当前 macOS x64 没有 `pdf-inspector` 原生包，PDF 默认走 anydoc 兜底。

## 结论

Fast 模式可以作为可选 `PDF_PARSER`，暂时不替换默认链路。

- 9 份真实中文 PDF、632 页：ODL 全部处理成功，累计约 33 秒，约 0.05 秒/页；每份文档都有页码。
- anydoc 在 3 份真实文档上直接抛 `needsOcr`：碳市场报告、计算机学报论文、人大统计检索课件。ODL 能从其中两份提取可用文本。
- ODL 不是免 OCR 方案：人大课件 93 页里 65 页没有文本层，碳市场报告有 3 页，数字贸易报告有 10 页。需要按页检测空文本并交给 OCR。
- 必须设置 `imageOutput: "off"`。China-US 白皮书默认输出 1609 个图片引用，chunk 从 550 降到 142，耗时从 16 秒降到 3.9 秒。
- 标题会过检：粗体小标题常被标成 H4–H6，eximbank 年报 184 页里有 222 个 H6。接进 RAG 前建议只保留 H1–H3，其余降级为正文。
- Chrome/Skia PDF 的 CJK 兼容字符可以用现有 PDFium 按页取文本修掉，实测 0 个；MuPDF 也能修，但 AGPL/commercial 许可不适合进核心。
- Hybrid 模式未测，复杂表格、公式和图片描述仍需要它或 PaddleOCR 链路。

对比口径：关注页码、阅读顺序、标题、表格和空页处理，不评估 OCR 识别率和回答质量。anydoc 是更快的文本提取器，ODL 是版面解析器。

## 样本

| 文档 | 页数 | 类型 |
| --- | --- | --- |
| `carbon-market-2025.pdf` | 47 | 生态环境部报告，图表多 |
| `china-us-trade-white-paper.pdf` | 49 | 政府白皮书，段落为主 |
| `cjc-blockchain-paper.pdf` | 20 | 计算机学报论文，双栏、公式 |
| `covid-white-paper.pdf` | 69 | 政府白皮书 |
| `digital-china-2025.pdf` | 52 | 数字中国发展报告 |
| `digital-trade-2025.pdf` | 74 | 商务部报告，表格多 |
| `eximbank-annual-2025.pdf` | 184 | 进出口银行年报，中英混排 |
| `ruc-stats-guide.pdf` | 93 | 人大图书馆课件，大量图片页 |
| `real-whitepaper.pdf` | 44 | 国务院白皮书，Word/PDF |
| `digital-zh.pdf` | 3 | Chrome 打印，标题/表格/双栏 |
| `real-text-zh.pdf` | 1 | Chrome 打印，现有 fixture |
| `scan-zh.pdf` | 1 | 数字页转 JPEG，无文本层 |

来源：

- 碳市场：<https://www.mee.gov.cn/ywgz/ydqhbh/wsqtkz/202509/W020250927515316322073.pdf>
- 中美经贸：<http://images.mofcom.gov.cn/lgj/201906/20190605184244727.pdf>
- 计算机学报：<http://cjc.ict.ac.cn/online/onlinepaper/wcx-2025218105947.pdf>
- 抗疫白皮书：<http://tougao.chim.org.cn:81/uploadfile/zgwsxxglzz/20200624/%E6%8A%97%E5%87%BB%E6%96%B0%E5%86%A0%E8%82%BA%E7%82%8E%E7%96%AB%E6%83%85%E7%9A%84%E4%B8%AD%E5%9B%BD%E8%A1%8C%E5%8A%A8-%E7%99%BD%E7%9A%AE%E4%B9%A6.pdf>
- 数字中国：<https://www.nda.gov.cn/sjj/ywpd/sjzg/0608/ff808081-9e81e847-019e-a7020a06-00a9.pdf>
- 数字贸易：<https://cif.mofcom.gov.cn/cif/html/upload/20251013094931676_%E4%B8%AD%E5%9B%BD%E6%95%B0%E5%AD%97%E8%B4%B8%E6%98%93%E5%8F%91%E5%B1%95%E6%8A%A5%E5%91%8A2025.pdf>
- 进出口银行：<http://www.eximbank.gov.cn/aboutExim/annals/2025_1232/202604/P020260430583547617706.pdf>
- 人大课件：<https://lib.ruc.edu.cn/docs/2023-11/988d14e700f140f28a0361a1e3e27b6f.pdf>
- 国务院白皮书：<https://cn.chinadiplomacy.org.cn/pdf/A_Global_Community_of_Shared_Future:_China's_Proposals_and_Actions.pdf>

## 结果

`imageOutput: "off"`，输出 Markdown + JSON，带页码标记。

| 文档 | ODL 耗时 | ODL 字符 | ODL chunks | chunk 页码 | 空文本页 | anydoc |
| --- | --- | --- | --- | --- | --- | --- |
| 碳市场 | 2.7s | 22.9k | 82 | 1–47 | 3 | `needsOcr` |
| 中美经贸 | 3.9s | 48.0k | 142 | 1–49 | 2 | 0.17s，段落被包成表格 |
| 计算机学报 | 3.7s | 46.3k | 165 | 1–20 | 0 | `needsOcr` |
| 抗疫白皮书 | 2.9s | 42.8k | 125 | 1–69 | 1 | 0.19s，0 个标题 |
| 数字中国 | 2.8s | 29.6k | 90 | 1–52 | 2 | 0.22s，5 个标题 |
| 数字贸易 | 5.5s | 60.3k | 190 | 1–73 | 10 | 0.49s，34 个标题 |
| 进出口银行 | 7.3s | 316.5k | 903 | 1–184 | 1 | 0.64s，83 个标题 |
| 人大课件 | 1.7s | 6.7k | 28 | 1–93 | 65 | `needsOcr` |
| 国务院白皮书 | 2.3s | 22.0k | 75 | 1–44 | 0 | 0.13s，0 个标题 |
| Chrome 数字版 | 1.1s | 1.1k | 9 | 1–3 | 0 | 26ms，0 个兼容字符 |
| Chrome fixture | 0.7s | 216 | 4 | 1–1 | 0 | 7ms，0 个兼容字符 |
| 扫描件 | 0.4s | 15 | 0 | 无 | 1 | `needsOcr` |

“空文本页”指该页去掉 Markdown 标记后少于 20 个字符。它们是封面、整页图表或纯图片扫描页，需要单独判断是否送 OCR。

真实文档合计 632 页、约 33 秒。小文件 0.4–1.1 秒，主要是 JVM 启动；184 页年报 7.3 秒。

## 关键发现

### 1. 页码和结构是主要收益

ODL 每份文档都有 `<!-- page:N -->`，chunk 能落到具体页。anydoc 兜底路径没有页码，引用只能回到文档级。

标题数量通常也更多：

| 文档 | ODL 标题 | anydoc 标题 |
| --- | --- | --- |
| 国务院白皮书 | 4 | 0 |
| 抗疫白皮书 | 3 | 0 |
| 数字中国 | 22 | 5 |
| 进出口银行 | 242 | 83 |
| 计算机学报 | 100 | `needsOcr` |

### 2. 标题会过检

ODL 会把粗体小标题和强调行标成 H4–H6：

- 计算机学报：89 个 H4、7 个 H5、1 个 H6。
- 进出口银行：222 个 H6。
- 碳市场报告：49 个 H6。

这些标题进入 `headingPath` 后会让切片路径变得很碎。建议只保留 H1–H3，H4–H6 降级为正文或段落前缀。

### 3. 表格质量因文档而异

- 数字贸易报告：表头、数字、行结构都正确，139 行 pipe table。
- 进出口银行：财务摘要被拆成纯文本行，结构丢失。
- 中美经贸白皮书：anydoc 把大段正文包成 pipe table，ODL 输出干净段落。
- 碳市场报告：只有 9 行表格，图表页多为图片。

Fast 模式适合普通边框表；复杂表格、合并单元格和图表仍需要 hybrid 或视觉模型。

### 4. 必须关闭图片输出

默认 `imageOutput: "external"` 会把 PDF 里的图片全部写出来，并在 Markdown 里插入引用。China-US 白皮书的对比：

| 配置 | 耗时 | 图片引用 | chunks |
| --- | --- | --- | --- |
| 默认 | 16.0s | 1609 | 550 |
| `imageOutput: "off"` | 3.9s | 0 | 142 |

RAG 只需要文本，接适配器时默认关闭图片。

### 5. 空文本页需要 OCR 守卫

Fast 模式不会对纯图片页报错，只输出空页或图片引用。人大课件 93 页里 65 页没有文本，扫描件 1 页只有 15 个字符。直接接入会得到“成功但内容缺失”的文档。

建议按页统计文本量，低于阈值（例如 20 字符）的页加入 `pagesNeedingOcr`，交给现有 OCR provider。这样能保留 ODL 的文本页和 anydoc 拒绝页，同时不静默丢页。

### 6. Chrome/Skia 问题仍在

两个 Chrome 样本分别有 8 和 64 个 `U+2E80–U+2FDF` 兼容字符，`normalizeMarkdown` 的 NFKC 修不全。9 份真实 PDF 为 0。上游 issue #977 报告了 Chrome “Print to PDF” 的 ToUnicode 和空格问题；按 `Producer: Skia/PDF` 路由到 anydoc 仍然是最稳的规避方式。

### 7. 中文换行空格需要后处理

所有真实文档都有“汉字 空格 汉字”，例如国务院白皮书 535 处、数字贸易 876 处。ODL 和 anydoc 都有这个问题。`keepLineBreaks: true` 可以保留原始换行，但需要再做段落合并；`spaceRatio` 调高会误删“1. 产品概览”“199 元”里的空格。

## 改进措施

P0 已实现，P1 留作后续。按成本排序：

### P0：在现有依赖内解决

1. **关闭图片输出**：适配器默认 `imageOutput: "off"`。图片只影响耗时和 Markdown 噪声，RAG 不需要。
2. **Chrome/Skia 走 PDFium**：用已有的 `@hyzyla/pdfium`（MIT wrapper，PDFium BSD）按页 `getText()`，加 `<!-- page:N -->`。实测两个 Chrome 样本 0 个兼容字符，1 页 39ms、3 页 64ms、44 页 249ms。
3. **空文本页守卫**：用 PDFium 按页取文本，少于 20 字符的页加入 `pagesNeedingOcr`。人大课件 65/93 页、数字贸易 10/74 页、碳市场 3/47 页会被识别出来，不再静默丢页。
4. **标题降级**：只保留 H1–H3，H4–H6 改成正文或粗体前缀。也可以读 JSON 的 `heading level` 和字号，合并连续的短标题。
5. **中文行合并**：ODL 用 `keepLineBreaks: true` 输出原始换行，再做 CJK-aware 拼接：两侧都是汉字/中文标点时直接连接，两侧是英文/数字时保留空格。白皮书前 5 页实测可以得到干净段落，中文间空格消失。

### P1：需要额外对比

1. **批量转换与常驻 JVM**：`npm run odl:batch -- <目录> <输出目录>` 一次 `convert(files[])` 共用 JVM；服务端可设 `OPENDATALOADER_URL` 走 `sidecars/opendataloader/`，44 页白皮书热请求约 0.9 秒。示例服务未设置 URL 时仍按文件转换。
2. **表格**：先试 `tableMethod: "cluster"`。eximbank 财务摘要能恢复顶部两行表，但完整表格仍不够；复杂表格继续用 ODL hybrid 或 PaddleOCR PP-StructureV3。两者应在同一批表格页上比较。
3. **Bbox 引用**：ODL JSON 已有 `page number` 和 `bounding box`。已完成可映射性测量：正文覆盖率约 83%，见 [pdf-bbox-spike.md](pdf-bbox-spike.md)；暂不进入数据库和查看器改造。要把 bbox 落到 chunk，需要扩展 `Source` 和数据库结构，单独做。
4. **标题层级**：tagged PDF 可以试 `useStructTree`；本次样本没有收益，保持默认启发式。

### MuPDF 要不要上

PyMuPDF 2.2 实测：

- Chrome 样本 0 个兼容字符。
- 数字贸易 13 张表，eximbank 47 张表，财务摘要能还原成 11×4。
- 表格检测比 ODL fast 强；文本提取同样能修 Chrome 字符。

问题是许可证：PyMuPDF 是 **AGPL-3.0 或 Artifex 商业许可**。项目当前明确避免 AGPL/GPL，所以它不能进核心依赖，也不能作为默认解析器。

MIT 的 `pdfplumber` 也试了：数字贸易 13 张表正常，eximbank 财务摘要被拆成 1 行表，暂不作为表格方案。

如果确实需要 MuPDF 的表格能力，建议作为外部可选组件：

- `PDF_PARSER=mupdf`，由集成方自行安装并承担 AGPL/商业许可。
- 只处理表格密集的文档，不进入默认链路。
- 更优先的方案还是 PDFium + ODL + PaddleOCR，三者都在现有许可证边界内。

PDFium 的实测：

| 文档 | 页数 | 文本提取耗时 | 兼容字符 |
| --- | --- | --- | --- |
| 碳市场报告 | 47 | 1.1s | 0 |
| 计算机学报 | 20 | 0.42s | 0 |
| 数字贸易 | 74 | 0.51s | 0 |
| 进出口银行 | 184 | 2.5s | 0 |
| Chrome 数字版 | 3 | 64ms | 0 |
| Chrome fixture | 1 | 39ms | 0 |

PDFium 没有标题、表格和 bbox，适合做文本兜底、页码和空页检测；结构仍由 ODL 提供。

## 集成建议

现在可以进入可选适配器实现，默认链路保持不变。

建议实现：

- 新增 `PDF_PARSER=opendataloader`，通过 `@opendataloader/pdf` 调用。
- `format: ["markdown", "json"]`，`markdownPageSeparator: "\n<!-- page:%page-number% -->\n"`，`imageOutput: "off"`，`keepLineBreaks: true`。
- 用 PDFium 先检查 `maxPdfPages`，再调用 ODL。
- 用 PDFium 按页统计文本量，空文本页抛 `OcrRequiredError(pages)` 或交给现有 OCR provider 合并。
- 对 `Producer` 包含 `Skia/PDF` 的文件走 PDFium 文本兜底；需要表格结构时再走 anydoc。
- H4–H6 降级为正文，避免 `headingPath` 过碎。
- 中文行用 CJK-aware 规则合并，保留表格、标题和列表块。
- Bbox 引用先不做。JSON 里有 `page number` 和 `bounding box`，但需要扩展 `Source` 和数据库结构。
- 后续：入库队列批量调用 `convert(files[])` 摊薄 JVM 启动；当前仍按文件转换。

暂时不做：

- 不替换默认 `pdf-inspector + anydoc`。
- 不接 hybrid。人大课件和扫描件已经证明需要 OCR；复杂表格再单独对比 Docling hybrid 和 PaddleOCR-VL。
- 不为 Chrome PDF 写字符映射表，按 Producer 路由更稳。

## 复现

```dockerfile
# /tmp/odl-spike/Dockerfile
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openjdk-17-jre-headless \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /spike
```

```bash
docker build -t odl-spike /tmp/odl-spike

docker run --rm -v /tmp/odl-spike:/spike -w /spike odl-spike \
  sh -lc 'npm init -y && npm install @opendataloader/pdf'

docker run --rm -v /tmp/odl-spike:/spike -w /spike odl-spike \
  node run-corpus-odl.mjs
```

核心调用：

```ts
await convert(file, {
  outputDir,
  format: ["markdown", "json"],
  markdownPageSeparator: "\n<!-- page:%page-number% -->\n",
  imageOutput: "off",
  keepLineBreaks: true,
  quiet: true
});
```

## 决策

已实现为可选的 `PDF_PARSER=opendataloader` 和 `PDF_PARSER=mupdf`：

- OpenDataLoader：关闭图片、保留页码、H4–H6 降级、CJK 行合并、Skia/PDF 走 PDFium、空文本页交给 OCR。
- MuPDF/PyMuPDF：外部 Python 依赖，按页文本和表格；AGPL/商业许可，不随仓库分发。
- 默认链路和 OCR 路由保持现状。9 份真实 PDF、632 页的结果支持这个范围。
