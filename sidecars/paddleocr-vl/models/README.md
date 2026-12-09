# Models

Place the PaddleOCR-VL GGUF and vision projector here.

Expected filenames used by `docker-compose.q4.yml`:

```text
PaddleOCR-VL-1.5-Q4_K_M.gguf
PaddleOCR-VL-1.5-mmproj.gguf
chat_template.jinja
```

Recommended starting point is Q4_K_M with an F16 mmproj. Source files are
published under `PaddlePaddle/PaddleOCR-VL-1.5-GGUF` on ModelScope and
Hugging Face. If a repository only ships a higher-precision GGUF, quantize it
locally:

```bash
llama-quantize PaddleOCR-VL-1.5.gguf PaddleOCR-VL-1.5-Q4_K_M.gguf Q4_K_M
```

Keep the matching `chat_template.jinja` from the same release. Verify the
projector and chat template work with a single table image before loading a
full PDF.
