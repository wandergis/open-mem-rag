# PDF bbox 引用测量

日期：2026-12-12

目标：判断 OpenDataLoader 的元素 `bounding box` 能否稳定映射到现有 RAG 切片，为引用高亮做准备。

## 方法

对 12 份 PDF 的 OpenDataLoader 输出做文本匹配：

1. 从 JSON 读取 paragraph、heading、list、caption、table 等元素，保留 `page number` 和 `bounding box`。
2. 用仓库现有 `chunkMarkdown` 对 Markdown 切片。
3. 对每个 chunk，在同一页的元素中做去空白、去标点的文本包含匹配。
4. 一个 chunk 可以命中多个元素，bbox 取并集；表格 chunk 优先匹配 table 元素。

表格单元格、图片页和 OCR 页没有单独处理，因此这是偏保守的下界。

## 结果

| 文档 | chunks | 命中 | 覆盖率 | 表格 chunk | 表格命中 | 平均 bbox |
| --- | --- | --- | --- | --- | --- | --- |
| 国务院白皮书 | 75 | 75 | 100% | 0 | 0 | 2.21 |
| Chrome 数字版 | 9 | 9 | 100% | 2 | 2 | 1.44 |
| Chrome fixture | 4 | 4 | 100% | 1 | 1 | 1.00 |
| 数字贸易 | 190 | 177 | 93.2% | 19 | 13 | 2.28 |
| 碳市场 | 82 | 76 | 92.7% | 4 | 0 | 1.70 |
| 数字中国 | 90 | 82 | 91.1% | 0 | 0 | 1.51 |
| 抗疫白皮书 | 125 | 111 | 88.8% | 0 | 0 | 1.48 |
| 中美经贸 | 142 | 122 | 85.9% | 0 | 0 | 1.27 |
| 计算机学报 | 166 | 137 | 82.5% | 11 | 8 | 5.78 |
| 进出口银行 | 903 | 707 | 78.3% | 0 | 0 | 2.28 |
| 人大课件 | 28 | 17 | 60.7% | 0 | 0 | 3.12 |
| 图片扫描件 | 0 | 0 | 0% | 0 | 0 | 0 |

真实文档的加权覆盖率约 83%。正文段落、目录和列表匹配最好；表格、整页图片和 OCR 页是主要缺口。

批量输出使用 `keepLineBreaks: true` 时会略有差异：进出口银行 74.4%、计算机学报 80.4%、中美经贸 84.1%。结论不变。

## 结论

Bbox 可以作为**可选精度层**，不能作为唯一引用方式。

- 正文 chunk：覆盖率足够，能把引用从“第 N 页”细化到段落框。
- 表格 chunk：碳市场 0/4、数字贸易 13/19、计算机学报 8/11；表格需要按单元格或 table 元素单独映射。
- 图片页/课件：人大课件只有 60.7%；这些页应继续用页码 + 文本搜索兜底。
- 坐标是 PDF point，原点在左下角；查看器要做 Y 轴翻转、页码索引和缩放换算。

## 决策

暂不进入数据库和查看器改造。触发条件：

- 需要审计级引用或段落级高亮；
- 或者用户明确要求点击引用直接高亮原文区域。

实现时的最小路径：

1. `PdfParseResult` 增加 `blocks: Array<{ pageNo, bbox, text, type }>`。
2. `doc_chunks` 增加 `bbox TEXT`（JSON），`ChunkInsert` 和 `Source` 增加 `bboxes`。
3. 入库后用与本文相同的匹配逻辑生成 bboxes；未命中时保留 `null`，查看器回退到页码和文本搜索。
4. 查看器用 EmbedPDF annotation layer 创建 highlight，或叠加绝对定位的框；先做段落框，表格单元格后做。
5. 老库通过 `ALTER TABLE doc_chunks ADD COLUMN bbox TEXT` 迁移，未回填的 chunk 继续走页码。

## 复现

```bash
npm run measure:bbox -- /path/to/opendataloader-output
```

目录结构要求：

```text
<output>/
  <name>/
    <name>.md
    <name>.json
```

脚本会把结果写入 `<output>/bbox-measure.json`。
