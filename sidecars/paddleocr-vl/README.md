# PaddleOCR-VL sidecar

Document parsing sidecar for complex layouts, tables and formulas. The VLM runs on a local `llama-server`; this sidecar owns PDF rendering, layout detection, page orchestration and Markdown cleanup.

This path targets complex scanned pages. Simple scans should go through `../classic-ocr/` first.

## Architecture

```text
PDF pages
→ pypdfium2 render PNG
→ PaddleOCR-VL layout detection
→ llama-server VLM (GGUF + mmproj)
→ Markdown / tables
→ HTML table cleanup
→ page response
```

## llama-server

Put the Q4_K_M weights, mmproj and chat template in `models/`:

```text
models/
├── PaddleOCR-VL-1.5-Q4_K_M.gguf
├── PaddleOCR-VL-1.5-mmproj.gguf
└── chat_template.jinja
```

`docker-compose.q4.yml` starts llama-server with Q4_K_M and GPU offload:

```bash
docker compose -f docker-compose.q4.yml up
```

Model source and quantization notes are in [models/README.md](models/README.md).

Or run llama-server directly:

```bash
llama-server \
  -m /models/PaddleOCR-VL-1.5-Q4_K_M.gguf \
  --mmproj /models/PaddleOCR-VL-1.5-mmproj.gguf \
  --host 0.0.0.0 \
  --port 8080 \
  --temp 0 \
  --parallel 1 \
  -c 16384 \
  -ngl 99 \
  --jinja \
  --chat-template-file /models/chat_template.jinja
```

Some llama.cpp builds require `--jinja` and the model's chat template. Use the template shipped with the GGUF. Verify with a simple image before wiring the sidecar.

The VLM needs a GPU for practical latency. The sidecar's layout model can run on CPU.

## Sidecar

```bash
cd sidecars/paddleocr-vl
docker compose up --build
```

Environment:

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `VL_REC_SERVER_URL` | `http://host.docker.internal:8080` | llama-server 地址 |
| `VL_REC_BACKEND` | `llama-cpp-server` | PaddleOCR VLM backend |
| `VL_API_MODEL_NAME` | 空 | 远端模型名，按 llama-server 配置 |
| `VL_API_KEY` | 空 | 远端鉴权 |
| `MAX_CONCURRENCY` | `1` | sidecar 推理并发 |
| `MAX_PAGES_PER_REQUEST` | `4` | 单请求页数上限 |
| `PADDLE_DEVICE` | `cpu` | 版面模型设备 |
| `OCR_PAGE_SCALE` | `2` | PDF 渲染倍率 |

On Linux, replace `host.docker.internal` with the actual host gateway or run llama-server in the same compose network.

## Node

```bash
ON_SCANNED_PAGES=ocr
OCR_PROVIDER=auto
OCR_CLASSIC_URL=http://127.0.0.1:8081/ocr
OCR_VL_URL=http://127.0.0.1:8082/ocr
OCR_FALLBACK_TO_VL=true
```

`auto` routes tables, formulas and complex layout to `vl`, and simple scans to `classic`.

## API

Same `/ocr` contract as the classic sidecar.

## 状态

- 代码路径已按 PaddleOCR 3.8 的 `PaddleOCRVL` 接口实现。
- 接口已用 mock llama-server 跑通：单页扫描件 HTTP 200，sidecar 调用 `/v1/chat/completions` 10 次，耗时 18.7 秒。
- Q4_K_M 的 compose 配置和模型目录已就绪，但当前网络无法拉取模型和 llama.cpp 镜像，真实 Q4 推理待补。
- 需要先在 GPU 机器上跑 10 到 20 页复杂表格、公式、双栏样张，再决定默认路由阈值。
- Sidecar 没有认证，部署时限制在内网。

## 许可证

- PaddleOCR: Apache-2.0
- PaddleOCR-VL 模型: Apache-2.0
- llama.cpp / llama-server: MIT
- pypdfium2: Apache-2.0，底层 PDFium 为 BSD 系