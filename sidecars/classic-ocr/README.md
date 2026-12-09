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