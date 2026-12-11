# OpenDataLoader PDF spike

日期：2026-12-12

测试版本：`@opendataloader/pdf` 2.6.0，OpenJDK 17，Docker `node:22-bookworm-slim`。

对比链路：`@firecrawl/anydoc` 0.2.5。当前 macOS x64 没有 `pdf-inspector` 原生包，PDF 默认走 anydoc 兜底。

## 结论

Fast 模式值得做成可选 `PDF_PARSER`，暂时不建议替换默认链路。

- 真实中文 PDF 上，阅读顺序、标题和页码明显优于 anydoc；44 页 3.6 秒，Apache-2.0。
- Chrome/Skia 导出的 PDF 会出现 CJK 兼容字符和多余空格，属于上游 ToUnicode 映射问题。
- 扫描件 fast 模式只输出图片，不抛 `OCR_REQUIRED`；接进现值链路前需要额外的空文本守卫。
- Node SDK 需要 Java 11+，每次转换启动一个 JVM；对 Node 优先的部署是新增依赖。
- Hybrid 模式未测。它需要 Python + Docling + 模型，等表格/公式需求明确后再单独评估。
- 本次没有在 Linux 上跑 `pdf-inspector`，对比对象是 anydoc 兜底，不是完整原生 PDF 链路。

## 样本

| 样本 | 生成方式 | 页数 | 覆盖点 |
| --- | --- | --- | --- |
| `real-text-zh.pdf` | Chrome/Skia 打印 | 1 | 现有 fixture，标题、表格、段落 |
| `digital-zh.pdf` | Chrome/Skia 打印 | 3 | 多级标题、表格、双栏 |
| `scan-zh.pdf` | 数字页转 JPEG 再包 PDF | 1 | 无文本层扫描件 |
| `real-whitepaper.pdf` | Word/PDF 公开白皮书 | 44 | 真实中文长文档、目录、多级标题 |

白皮书来源：<https://cn.chinadiplomacy.org.cn/pdf/A_Global_Community_of_Shared_Future:_China's_Proposals_and_Actions.pdf>

## 结果

| 样本 | OpenDataLoader fast | anydoc | 观察 |
| --- | --- | --- | --- |
| `real-text-zh.pdf` | 711 ms，8 个 CJK 兼容字符 | 23 ms，字符正常 | 表格结构都正确；ODL 标题层级更完整 |
| `digital-zh.pdf` | 1149 ms，64 个 CJK 兼容字符 | 25 ms，字符正常 | ODL 双栏顺序正确；anydoc 左右栏逐行交错 |
| `scan-zh.pdf` | 808 ms | 失败：`needsOcr page 1` | ODL 只输出图片引用，没有 OCR 错误 |
| `real-whitepaper.pdf` | 3595 ms，22.5k 字符 | 138 ms，21.1k 字符 | ODL 识别 4 个 H1、页码 1–44；anydoc 0 个标题、无页码 |

用仓库的 `normalizeMarkdown` + `chunkMarkdown` 处理两种输出：

| 输出 | chunks | 页码 | 带标题路径的 chunk | CJK 兼容字符 | 中文间空格 |
| --- | --- | --- | --- | --- | --- |
| 白皮书 ODL | 76 | 1–44 | 76 | 0 | 548 |
| 白皮书 anydoc | 61 | 无 | 0 | 0 | 568 |
| 数字版 ODL | 9 | 1–3 | 9 | 64 | 16 |
| 数字版 anydoc | 9 | 无 | 9 | 0 | 17 |

页码和标题路径是 ODL 的主要收益。白皮书 44 页全部保留页码，引用能落到具体页；anydoc 兜底路径没有页码。

## 关键发现

### 1. 真实 PDF 的版面分析明显更好

白皮书能识别 `一、`、`二、` 这类一级标题，正文阅读顺序正确。双栏样本里，ODL 先读完左栏再读右栏；anydoc 会按页面横坐标逐行读取，把左右栏句子交错在一起。

标题层级仍有缺口：`（一）`、`（二）` 这类小节没有被识别为标题，目录也被压成一段。对 RAG 来说，这比 anydoc 的 0 个标题好，但还不能当完整大纲用。

### 2. Chrome/Skia PDF 是已知坑

本次两个 Chrome/Skia 样本都出现了 `⻚`、`⻅`、`⻓` 这类 CJK Radicals Supplement 字符。`normalizeMarkdown` 的 NFKC 能修一部分，对 `U+2E80–U+2EFF` 这一段覆盖不全。空格也会在换行处膨胀。

上游已有相关 issue：Chrome “Print to PDF” 的空格被写成 `U+0001`，`/ActualText` 被忽略（#977，2026-12-10）。我们的样本没有出现控制字符，但字符映射异常很可能来自同一类 ToUnicode 问题。现有 fixture 正好是 Chrome 生成的，所以单看它会高估问题；真实 Word/PDF 白皮书没有这个现象。

### 3. 扫描件需要额外守卫

Fast 模式对纯图片页只输出：

```markdown
![](imageFile1.png)
```

没有文本、没有错误。直接接入会走到 `EMPTY_DOCUMENT`，而不是我们想要的 `OCR_REQUIRED` 和页码。需要检测“只有图片引用”的输出并主动抛 `OcrRequiredError`。需要 OCR 时得上 hybrid + `--force-ocr`，本次没有验证。

### 4. 中文换行空格需要后处理

ODL 默认把版面换行合并成空格，白皮书里有 548 处“汉字 空格 汉字”。anydoc 也有同样问题，568 处。这些空格会拆坏 jieba 关键词和短语匹配。

`keepLineBreaks: true` 可以保留原始换行，但会把段落拆成硬换行，需要再做段落合并。`spaceRatio` 调到 0.45 会连“1. 产品概览”“199 元”里的空格一起删掉，不能直接用。

### 5. JVM 启动成本可控，但依赖是真的

小文件单次 0.7–1.1 秒，其中约 0.6 秒是 JVM 启动。44 页白皮书 3.6 秒，约 0.08 秒/页。批量转换三份样本 1.5 秒，因为共用一个 JVM。

入库是异步任务，这个延迟可以接受。部署上需要系统有 Java 11+，并且给 JVM 留内存预算；内存没有单独测量。

### 6. 表格只验证了简单边框表

数字版里的 4×5 表格，ODL 和 anydoc 都输出正确的 pipe table。ODL 自己的 benchmark 里 fast 模式表格分只有 0.489，hybrid 才是 0.928；无边框、合并单元格和跨页表格需要 hybrid 再测。

## 集成判断

建议做成可选适配器，触发条件是 20 份真实中文 PDF 的复测结果。

建议实现：

- 新增 `PDF_PARSER=opendataloader`，通过 `@opendataloader/pdf` 的 `convertBytes` 或 `convert` 调用。
- 输出 Markdown 时传 `markdownPageSeparator: "\n<!-- page:%page-number% -->\n"`，继续复用现有页码解析和切片。
- 入库前用 PDFium 检查页数，沿用 `maxPdfPages`。
- 检测只有图片引用的输出，抛 `OcrRequiredError(pages)`，交给现有 OCR provider。
- 对 `Producer` 包含 `Skia/PDF` 的文件先走 anydoc，或者等上游修复 ToUnicode 映射。
- Bbox 引用先不做。JSON 里每个元素都有 `page number` 和 `bounding box`，但要把 bbox 映射到 chunk，需要扩展 `Source` 和数据库结构，另开一项。

不建议现在做：

- 不替换默认 `pdf-inspector + anydoc` 链路。
- 不接 hybrid。除非 20 份样本里复杂表格明显失败，再拿 Docling hybrid 和 PaddleOCR-VL 做同表对比。
- 不为了 Chrome PDF 写一套脆弱的字符映射表；优先按 Producer 路由到 anydoc。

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
# 1. Node + Java 容器
docker build -t odl-spike /tmp/odl-spike

# 2. 安装 SDK
docker run --rm -v /tmp/odl-spike:/spike -w /spike odl-spike \
  sh -lc 'npm init -y && npm install @opendataloader/pdf'

# 3. 转换
docker run --rm -v /tmp/odl-spike:/spike -w /spike odl-spike \
  node run-odl.mjs
```

核心调用：

```ts
await convert("samples/real-whitepaper.pdf", {
  outputDir: "out/odl",
  format: ["markdown", "json"],
  markdownPageSeparator: "\n<!-- page:%page-number% -->\n",
  quiet: true
});
```

## 决策

Spike 结果：**conditional go**。先做 20 份真实 PDF 的复测，再决定是否合入可选适配器。默认链路保持现状。
