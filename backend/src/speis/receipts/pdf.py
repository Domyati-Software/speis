from dataclasses import dataclass
from io import BytesIO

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


def _page_text(page: PageObject) -> str:
    # Some monospace invoice PDFs emit a whole page without line breaks in default mode.
    text = page.extract_text()
    if "\n" not in text and len(text) > 200:
        return page.extract_text(extraction_mode="layout")
    return text


def _read_pages(content: bytes) -> tuple[PdfReader, str]:
    if not content.startswith(b"%PDF-"):
        raise NotAPdf
    try:
        reader = PdfReader(BytesIO(content))
        pages = reader.pages[:MAX_PAGES]
        # The Rossmann eBon draws its spaces with the emoji variation selector.
        text = "\n".join(_page_text(page) for page in pages).replace("\ufe0f", " ")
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


def pdf_text(content: bytes) -> str:
    """The text of the first MAX_PAGES pages."""
    return _read_pages(content)[1]
