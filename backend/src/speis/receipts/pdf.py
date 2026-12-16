from io import BytesIO

from pypdf import PdfReader

# A REWE eBon or a Kaufland receipt is one to three pages. Wolt prints its receipt on the first
# two and its terms of use after it, so only the first pages are read.
MAX_PAGES = 10
# The Rossmann eBon draws its spaces with the emoji variation selector, which pypdf returns as is.
_SPACES = str.maketrans({"\ufe0f": " "})


class NotAPdf(Exception):
    """pypdf could not read the upload."""


def pdf_text(content: bytes) -> str:
    """The text of the first MAX_PAGES pages. Runs in a worker process, so this module imports
    only pypdf. pypdf raises many kinds of errors on a damaged file, not only its own, so any
    error here means the upload is not a PDF we can read."""
    if not content.startswith(b"%PDF-"):
        raise NotAPdf
    try:
        pages = PdfReader(BytesIO(content)).pages[:MAX_PAGES]
        return "\n".join(page.extract_text() for page in pages).translate(_SPACES)
    except Exception as error:
        raise NotAPdf from error
