"""FastAPI sidecar for PaddleOCR-VL document parsing."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from engine import PaddleOcrVlEngine

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
logger = logging.getLogger("paddleocr-vl")

MAX_CONCURRENCY = max(1, int(os.environ.get("MAX_CONCURRENCY", "1")))
MAX_PAGES_PER_REQUEST = max(1, int(os.environ.get("MAX_PAGES_PER_REQUEST", "4")))

app = FastAPI(title="Open Mem RAG PaddleOCR-VL", version="0.1.0")
engine = PaddleOcrVlEngine()
semaphore = asyncio.Semaphore(MAX_CONCURRENCY)


class OcrSignal(BaseModel):
    pageNo: int
    needsOcr: bool = True
    hasTable: bool | None = None
    isComplex: bool | None = None
    hasFormula: bool | None = None
    textQuality: Literal["good", "low"] | None = None


class OcrRequest(BaseModel):
    pdf: str = Field(..., description="Base64 PDF")
    pages: list[int] = Field(..., min_length=1)
    mode: Literal["classic", "vl"] = "vl"
    signals: list[OcrSignal] | None = None


def decode_pdf(data: str) -> bytes:
    try:
        return base64.b64decode(data, validate=True)
    except Exception as error:  # noqa: BLE001
        raise ValueError("pdf must be valid base64") from error


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "provider": "paddleocr-vl",
        "engine": "loaded" if engine.loaded else "lazy",
        "backend": engine.backend,
        "server": engine.server_url,
        "concurrency": MAX_CONCURRENCY,
    }


@app.post("/ocr")
async def ocr(request: OcrRequest) -> dict[str, Any]:
    if request.mode != "vl":
        raise HTTPException(status_code=400, detail="this sidecar only supports vl mode")
    if len(request.pages) > MAX_PAGES_PER_REQUEST:
        raise HTTPException(
            status_code=422,
            detail=f"too many pages; limit is {MAX_PAGES_PER_REQUEST}",
        )

    try:
        pdf_bytes = decode_pdf(request.pdf)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error

    pages = sorted(set(request.pages))
    try:
        async with semaphore:
            results = await run_in_threadpool(engine.process_pdf, pdf_bytes, pages)
    except ModuleNotFoundError as error:
        logger.exception("PaddleOCR is not installed")
        raise HTTPException(
            status_code=503,
            detail="PaddleOCR is not installed in this sidecar",
        ) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:  # noqa: BLE001
        logger.exception("PaddleOCR-VL failed")
        raise HTTPException(status_code=500, detail=str(error)) from error

    return {
        "pages": [
            {
                "pageNo": result.page_no,
                "markdown": result.markdown,
                "provider": result.provider,
                "warnings": result.warnings or [],
            }
            for result in results
        ]
    }