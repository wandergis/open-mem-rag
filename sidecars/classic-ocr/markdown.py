"""Small Markdown helpers for the classic OCR sidecar."""

from __future__ import annotations

import html
import re

_TABLE_RE = re.compile(r"<table\b[^>]*>(.*?)</table>", re.IGNORECASE | re.DOTALL)
_ROW_RE = re.compile(r"<tr\b[^>]*>(.*?)</tr>", re.IGNORECASE | re.DOTALL)
_CELL_RE = re.compile(r"<t[hd]\b[^>]*>(.*?)</t[hd]>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")


def _clean_cell(value: str) -> str:
    value = _TAG_RE.sub(" ", value)
    value = html.unescape(value)
    return " ".join(value.replace("|", r"\|").split())


def _table_to_markdown(table_html: str) -> str:
    rows: list[list[str]] = []
    for row_html in _ROW_RE.findall(table_html):
        cells = [_clean_cell(cell) for cell in _CELL_RE.findall(row_html)]
        if cells:
            rows.append(cells)

    if not rows:
        return ""

    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = [
        "| " + " | ".join(rows[0]) + " |",
        "| " + " | ".join(["---"] * width) + " |",
    ]
    lines.extend("| " + " | ".join(row) + " |" for row in rows[1:])
    return "\n".join(lines)


def html_tables_to_markdown(text: str) -> str:
    """Convert HTML tables emitted by PP-StructureV3 into pipe tables.

    PaddleOCR can return table HTML inside its Markdown. The Node chunker and
    the React Markdown renderer both handle pipe tables, so normalize here
    instead of leaking raw HTML into the pipeline.
    """
    if "<table" not in text.lower():
        return text

    def replace(match: re.Match[str]) -> str:
        return _table_to_markdown(match.group(1))

    return _TABLE_RE.sub(replace, text)