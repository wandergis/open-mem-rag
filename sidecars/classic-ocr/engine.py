"""Classic OCR engine based on PaddleOCR PP-StructureV3.

Models are loaded lazily. The process is designed to run with one worker and
an internal concurrency limit; horizontal scaling should use multiple
sidecar replicas rather than multiple threads sharing one Paddle pipeline.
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
    provider: str = "classic"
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


class ClassicOcrEngine:
    def __init__(self) -> None:
        self.scale = float(os.environ.get("OCR_PAGE_SCALE", "2"))
        self.device = os.environ.get("PADDLE_DEVICE", "cpu")
        self.lang = os.environ.get("PADDLE_LANG", "ch")
        self.use_formula = _as_bool(os.environ.get("USE_FORMULA_RECOGNITION"), False)
        self.use_table = _as_bool(os.environ.get("USE_TABLE_RECOGNITION"), True)
        self._pipeline: Any | None = None

    @property
    def loaded(self) -> bool:
        return self._pipeline is not None

    def _load_pipeline(self) -> Any:
        if self._pipeline is not None:
            return self._pipeline

        from paddleocr import PPStructureV3

        self._pipeline = PPStructureV3(
            lang=self.lang,
            device=self.device,
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            use_table_recognition=self.use_table,
            use_formula_recognition=self.use_formula,
            use_chart_recognition=False,
        )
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

                markdown = html_tables_to_markdown(markdown)
                markdown = clean_markdown(markdown)
                if not markdown:
                    raise RuntimeError(f"PP-StructureV3 returned empty Markdown for page {page_no}")

                results.append(PageResult(page_no=page_no, markdown=markdown))
        finally:
            document.close()

        return results


def decode_pdf(data: str) -> bytes:
    import base64

    try:
        return base64.b64decode(data, validate=True)
    except Exception as error:  # noqa: BLE001
        raise ValueError("pdf must be valid base64") from error