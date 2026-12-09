# Classic OCR sidecar

PaddleOCR PP-StructureV3 sidecar for simple and medium-complexity scanned pages. It renders PDF pages with `pypdfium2`, runs layout, OCR and table recognition, converts HTML tables to pipe tables, and returns page-level Markdown.

The Node process never loads PaddleOCR or PDF models.

## API

```http
POST /ocr
Content-Type: application/json

{
  "pdf": "<base64>",
  "pages": [2, 3],
  "mode": "classic",
  "signals": [{ "pageNo": 2, "needsOcr": true }]
}
```

```json
{
  "pages": [
    {
      "pageNo": 2,
      "markdown": "# 扫描页内容",
      "provider": "classic",
      "warnings": []
    }
  ]
}
```

`GET /health` does not load models.

## Run

```bash
cd sidecars/classic-ocr
docker compose up --build
```

First request downloads PP-StructureV3 models into the mounted `/root/.paddlex` volume. Model download can take a while.

Or locally:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

uvicorn app:app --host 127.0.0.1 --port 8081 --workers 1
```

## Environment

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PADDLE_DEVICE` | `cpu` | `cpu` 或 `gpu:0` |
| `PADDLE_LANG` | `ch` | OCR 语言 |
| `MAX_CONCURRENCY` | `1` | 进程内推理并发 |
| `MAX_PAGES_PER_REQUEST` | `8` | 单请求页数上限 |
| `OCR_PAGE_SCALE` | `2` | PDF 渲染倍率 |
| `USE_TABLE_RECOGNITION` | `true` | 表格识别 |
| `USE_FORMULA_RECOGNITION` | `false` | 公式识别，CPU 上默认关闭 |
| `LOG_LEVEL` | `INFO` | 日志级别 |

## 并发

有两层限制：

1. Node 的 `HttpOcrProvider` 用 `p-queue` 限制出站请求，默认 classic 并发 1。
2. sidecar 用 `asyncio.Semaphore(MAX_CONCURRENCY)` 限制推理。

PaddleOCR pipeline 默认按单 worker 运行。需要更高吞吐时，优先启动多个 sidecar 副本，而不是在同一个进程里多线程共享一个 pipeline。

节点侧：

```bash
ON_SCANNED_PAGES=ocr
OCR_PROVIDER=classic
OCR_CLASSIC_URL=http://127.0.0.1:8081/ocr
OCR_CLASSIC_CONCURRENCY=1
OCR_MAX_QUEUE=64
```

## 质量边界

- 适合打印体、简单表格、票据和合同。
- HTML 表格会转成 Markdown pipe table。
- 公式默认关闭。打开 `USE_FORMULA_RECOGNITION=true` 会引入 PP-FormulaNet，CPU 上更慢。
- 复杂双栏、跨页表格和公式建议走 PaddleOCR-VL sidecar。
- 页面没有识别出文本时直接报错，不静默返回空页。

## 实测

完整记录见 [../../docs/ocr-acceptance.md](../../docs/ocr-acceptance.md)。

测试环境：

- Intel i7-9750H
- Docker linux/amd64，2 vCPU，7.8 GB 内存
- PaddleOCR 3.8.0，PaddlePaddle 3.2.2
- PP-StructureV3，CPU，页面 scale 2

结果：

| 页面 | 耗时 | 内存 | 输出 |
| --- | --- | --- | --- |
| 中文报纸扫描页，冷启动后首请求 | 65.4 秒 | 3.3 GB | 2581 字，图片占位符已清理 |
| 同一页热请求 | 44.1 秒 | 3.3 GB | 正常 Markdown |
| 中文教材表格页 | 53.8 秒 | 约 3.3 GB | HTML 表格已转 pipe table |
| 低质扫描公式页，`USE_FORMULA_RECOGNITION=true` | 超过 12 分钟未完成 | 4.3 GB | 已停止，公式识别在当前 CPU 环境不可用 |

结论：

- 这台机器可以启动并跑通 classic OCR，但不适合要求低延迟的公式识别。
- 公式识别默认关闭。需要公式时建议使用 GPU，或交给 PaddleOCR-VL。
- 两页以上批量入库应按页排队，当前冷启动和单页耗时都在几十秒级。

## 已知问题

`paddlepaddle` 3.3.x 在 CPU + oneDNN 下会触发 `ConvertPirAttribute2RuntimeAttribute` 回归。`requirements.txt` 固定为 `paddlepaddle==3.2.2`。如果必须使用 3.3.x，可在引擎构造时设置 `enable_mkldnn=False`，但 CPU 推理会明显变慢。

## 测试

```bash
python -m unittest discover -s tests -v
```

测试只覆盖 Markdown 表格转换，不加载 PaddleOCR 模型。

## 许可证

- PaddleOCR: Apache-2.0
- pypdfium2: Apache-2.0，底层 PDFium 为 BSD 系
- FastAPI / Uvicorn: MIT / BSD 系

不引入 MuPDF、Poppler、Ghostscript 或 AGPL OCR 依赖。