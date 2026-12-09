"""PaddleOCR-VL sidecar engine.

The VLM itself runs on a llama.cpp server. This process owns PDF rendering,
layout detection, page orchestration and Markdown cleanup. Layout models can
run on CPU; the VLM server usually needs a GPU for acceptable latency.
"""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass
from typing import Any

import pypdfium2 as pdfium

from markdown import clean_markdown, html_tables_to_markdown


@dataclass
class PageResult:
    page_no: int
    markdown: str
    provider: str = "vl"
    warnings: list[str] | None = None


def _as_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _extract_markdown(result: Any) -> str:
    markdown = getattr(result, "markdown", None)
    if isinstance(markdown, str):
        return markdown
    if isinstance(markdown, dict):
        for key in ("markdown_texts", "text", "markdown"):
            value = markdown.get(key)
            if isinstance(value, str) and value.strip():
                return value
    return ""


class PaddleOcrVlEngine:
    def __init__(self) -> None:
        self.scale = float(os.environ.get("OCR_PAGE_SCALE", "2"))
        self.device = os.environ.get("PADDLE_DEVICE", "cpu")
        self.server_url = os.environ.get("VL_REC_SERVER_URL", "http://127.0.0.1:8080")
        self.backend = os.environ.get("VL_REC_BACKEND", "llama-cpp-server")
        self.max_concurrency = max(1, int(os.environ.get("VL_MAX_CONCURRENCY", "1")))
        self.api_model_name = os.environ.get("VL_API_MODEL_NAME", "")
        self.api_key = os.environ.get("VL_API_KEY", "")
        self.use_chart = _as_bool(os.environ.get("USE_CHART_RECOGNITION"), False)
        self.use_seal = _as_bool(os.environ.get("USE_SEAL_RECOGNITION"), False)
        self._pipeline: Any | None = None

    @property
    def loaded(self) -> bool:
        return self._pipeline is not None

    def _load_pipeline(self) -> Any:
        if self._pipeline is not None:
            return self._pipeline

        from paddleocr import PaddleOCRVL

        options: dict[str, Any] = {
            "device": self.device,
            "vl_rec_backend": self.backend,
            "vl_rec_server_url": self.server_url,
            "vl_rec_max_concurrency": self.max_concurrency,
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "use_layout_detection": True,
            "use_chart_recognition": self.use_chart,
            "use_seal_recognition": self.use_seal,
            "format_block_content": True,
        }
        if self.api_model_name:
            options["vl_rec_api_model_name"] = self.api_model_name
        if self.api_key:
            options["vl_rec_api_key"] = self.api_key

        self._pipeline = PaddleOCRVL(**options)
        return self._pipeline

    def process_pdf(self, pdf_bytes: bytes, pages: list[int]) -> list[PageResult]:
        pipeline = self._load_pipeline()
        document = pdfium.PdfDocument(pdf_bytes)
        results: list[PageResult] = []
        try:
            page_count = len(document)
            for page_no in pages:
                if page_no < 1 or page_no > page_count:
                    raise ValueError(f"page {page_no} is outside 1..{page_count}")

                page = document[page_no - 1]
                bitmap = page.render(scale=self.scale)
                image = bitmap.to_pil()
                markdown = ""
                with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as handle:
                    path = handle.name
                    image.save(path, format="PNG")
                try:
                    for result in pipeline.predict(input=path):
                        candidate = _extract_markdown(result)
                        if candidate.strip():
                            markdown += candidate.rstrip() + "\n\n"
                finally:
                    try:
                        os.unlink(path)
                    except FileNotFoundError:
                        pass

                markdown = clean_markdown(html_tables_to_markdown(markdown))
                if not markdown.strip():
                    raise RuntimeError(f"PaddleOCR-VL returned empty Markdown for page {page_no}")

                results.append(PageResult(page_no=page_no, markdown=markdown))
        finally:
            document.close()

        return results