from collections.abc import Iterator
from dataclasses import dataclass
from io import BytesIO
from math import hypot

from pypdf import PageObject, PdfReader

# A REWE eBon or a Kaufland receipt is one to three pages. Wolt prints its receipt on the first
# two and its terms of use after it, so only the first pages are read.
MAX_PAGES = 10
MAX_XML_BYTES = 2 * 1024 * 1024
MAX_XML_ATTACHMENTS = 4


class NotAPdf(Exception):
    """pypdf could not read the upload."""


@dataclass(frozen=True)
class PdfContent:
    text: str
    xml_attachments: tuple[tuple[str, bytes], ...] = ()


def _xml_attachments(reader: PdfReader) -> tuple[tuple[str, bytes], ...]:
    """Embedded `.xml` files from the PDF, capped in count and size. A broken or non-standard
    attachment must never prevent reading the page text."""
    found: list[tuple[str, bytes]] = []
    try:
        for name, payloads in reader.attachments.items():
            if not isinstance(name, str) or not name.lower().endswith(".xml"):
                continue
            for payload in payloads:
                if not isinstance(payload, bytes) or len(payload) > MAX_XML_BYTES:
                    continue
                found.append((name, payload))
                if len(found) >= MAX_XML_ATTACHMENTS:
                    return tuple(found)
    except Exception:
        return tuple(found)
    return tuple(found)


def _visual_page_text(page: PageObject) -> str:
    """Reconstruct visual reading lines using CTM+TM coordinates projected onto text direction.
    Handles Form XObjects, out-of-order content streams, scaled CTMs, and rotated pages."""
    spans: list[tuple[tuple[float, float], float, float, float, str]] = []

    def visitor(
        text: str,
        cm: list[float],
        tm: list[float],
        _font_dict: object,
        font_size: float,
    ) -> None:
        cleaned = text.strip()
        if not cleaned:
            return
        tx, ty = tm[4], tm[5]
        x = cm[0] * tx + cm[2] * ty + cm[4]
        y = cm[1] * tx + cm[3] * ty + cm[5]
        a = tm[0] * cm[0] + tm[1] * cm[2]
        b = tm[0] * cm[1] + tm[1] * cm[3]
        scale = hypot(a, b) or 1.0
        ux, uy = a / scale, b / scale
        # Project onto the baseline normal (`line_pos`) and reading axis (`along`).
        line_pos = y * ux - x * uy
        along = x * ux + y * uy
        size = abs(font_size or 0.0) * scale
        direction = (round(ux, 2), round(uy, 2))
        spans.append((direction, line_pos, along, size, cleaned))

    page.extract_text(visitor_text=visitor)
    if not spans:
        return ""
    lines: list[str] = []
    by_dir: dict[tuple[float, float], list[tuple[float, float, float, str]]] = {}
    for direction, line_pos, along, size, cleaned in spans:
        by_dir.setdefault(direction, []).append((line_pos, along, size, cleaned))
    for group in by_dir.values():
        group.sort(key=lambda span: (-span[0], span[1]))
        rows: list[list[tuple[float, float, float, str]]] = []
        for span in group:
            tol = max(2.0, span[2] * 0.3)
            if rows and abs(rows[-1][0][0] - span[0]) <= tol:
                rows[-1].append(span)
            else:
                rows.append([span])
        for row in rows:
            row.sort(key=lambda span: span[1])
            lines.append("  ".join(text for _, _, _, text in row))
    return "\n".join(lines)


def _page_text(page: PageObject, *, layout: bool = False) -> str:
    if layout:
        return _visual_page_text(page)
    # Some monospace invoice PDFs emit a whole page without line breaks in default mode.
    text = page.extract_text()
    if "\n" not in text and len(text) > 200:
        return page.extract_text(extraction_mode="layout")
    return text


def _read_pages(content: bytes, *, layout: bool = False) -> tuple[PdfReader, str]:
    if not content.startswith(b"%PDF-"):
        raise NotAPdf
    try:
        reader = PdfReader(BytesIO(content))
        pages = reader.pages[:MAX_PAGES]
        # The Rossmann eBon draws its spaces with the emoji variation selector.
        text = "\n".join(_page_text(page, layout=layout) for page in pages).replace("\ufe0f", " ")
    except Exception as error:
        raise NotAPdf from error
    return reader, text


def pdf_content(content: bytes) -> PdfContent:
    """The text of the first MAX_PAGES pages and any embedded `.xml` attachments. Runs in a
    worker process, so this module imports only pypdf. pypdf raises many kinds of errors on a
    damaged file, not only its own, so any error reading the pages means the upload is not a
    PDF we can read."""
    reader, text = _read_pages(content)
    return PdfContent(text=text, xml_attachments=_xml_attachments(reader))


def pdf_text(content: bytes, *, layout: bool = False) -> str:
    """The text of the first MAX_PAGES pages."""
    return _read_pages(content, layout=layout)[1]


def pdf_texts(content: bytes, *, plain: str | None = None) -> Iterator[str]:
    """Yield plain text first, then visual layout text when readable, non-blank, and different."""
    first = pdf_text(content) if plain is None else plain
    yield first
    if not first.strip():
        return
    try:
        second = pdf_text(content, layout=True)
    except NotAPdf:
        return
    if second.strip() and second != first:
        yield second
