"""Layer 1 store-agnostic purchase-document reader. Pure: no database, no network, no food catalog.

Combines strict wholesale net-price tables (`wholesale.py`), columnar invoice/order tables
(`tables.py`), and the tiered till-receipt grammar with arithmetic-verified OCR repairs
(`till.py`). Grocery relevance is decided separately in `relevance.py`."""

import re
from collections.abc import Sequence
from typing import NamedTuple

from speis.receipts.amounts import CURR_WORD
from speis.receipts.lines import NotAReceipt, ParsedDocument, ParsedReceipt, stripped
from speis.receipts.tables import has_unread_counts, parse_table_sections
from speis.receipts.till import read_till
from speis.receipts.till_photo import WordBox, read_structure, split_2d_columns
from speis.receipts.wholesale import parse_net_table

_DOC_TITLE = (
    r"angebot|kostenvoranschlag|quotation|kontoauszug|überweisungsübersicht|umsatzübersicht"
    r"|entgeltabrechnung|gehaltsabrechnung|lohnabrechnung|lieferschein|speisekarte"
)
# What a title may say after its document type: "Nr. A-1234", "vom 20.12.2026", "März 2026".
_TITLE_REFERENCE = (
    r"[ \t]*(?:nr\.?|#)[ \t]*:?[ \t]*[\w./-]*\d[\w./-]*"
    r"|[ \t]+(?:nr\.?|#|vom|[a-zäöü]+[ \t]+\d{4}|[\d./-]+)"
)
# A document type that records no purchase, named by its own title line above the first item.
_NOT_A_PURCHASE_LINE = re.compile(
    rf"(?i)^\W*(?:(?:{_DOC_TITLE})"
    rf"(?:{_TITLE_REFERENCE})*"
    rf"|(?:gutschrift|credit\s+note)"
    rf"(?:{_TITLE_REFERENCE})+)\W*$"
)
_PRICED_LINE = re.compile(r"\d+[.,]\d\d(?!\d)")
_DATE = re.compile(r"\b\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})\b")


class Section(NamedTuple):
    document: ParsedDocument
    text: str


def _has_non_purchase_title(lines: list[str]) -> bool:
    dated = False
    printed = [line for line in lines if line]
    for line, below in zip(printed, [*printed[1:], ""], strict=True):
        # A date is no price: "Angebot vom 20.12.2026".
        priced = _PRICED_LINE.search(_DATE.sub("", line))
        if _NOT_A_PURCHASE_LINE.fullmatch(line) and not priced:
            # Below a till's date, "Angebot" right above an item is that item's.
            return not (dated and _PRICED_LINE.search(below))
        if priced:
            return False
        dated = dated or bool(_DATE.search(line))
    return False


def _read_tape(
    text: str,
    lines: list[str],
    rows: Sequence[Sequence[WordBox]] | None,
    *,
    proven_only: bool,
) -> ParsedDocument:
    if (till := read_till(text, allow_ocr3=not proven_only)) is not None:
        return ParsedDocument(till[0], till[1])
    columns = split_2d_columns(rows) if rows is not None and len(rows) == len(lines) else None
    if columns is not None:
        without = "\n".join(left or raw for raw, left in zip(lines, columns, strict=True))
        if (till := read_till(without, allow_ocr3=not proven_only)) is not None:
            return ParsedDocument(till[0], "repaired")
    if not proven_only and (recovered := read_structure(text, columns)) is not None:
        return ParsedDocument(recovered, "structural")
    raise NotAReceipt


def parse_sections(
    text: str,
    rows: Sequence[Sequence[WordBox]] | None = None,
    *,
    proven_only: bool = False,
) -> list[Section]:
    """Parse one or more purchase sections from `text`, each paired with its full owning text."""
    if not CURR_WORD.search(text):
        raise NotAReceipt
    lines = stripped(text)
    if _has_non_purchase_title(lines):
        raise NotAReceipt
    # Run the strict 5-column per-VAT-rate wholesale reader before the looser general table reader.
    if (wholesale := parse_net_table(lines)) is not None:
        return [Section(ParsedDocument(wholesale, "exact"), text)]
    sections, had_unreconciled = parse_table_sections(lines)
    if sections:
        tier = "repaired" if had_unreconciled else "exact"
        return [
            Section(ParsedDocument(receipt, tier), section_text)
            for receipt, section_text in sections
        ]
    if has_unread_counts(lines):
        raise NotAReceipt
    return [Section(_read_tape(text, lines, rows, proven_only=proven_only), text)]


def parse_document(
    text: str,
    rows: Sequence[Sequence[WordBox]] | None = None,
    *,
    proven_only: bool = False,
) -> ParsedDocument:
    """Parse a purchase document by syntax and arithmetic alone, merging sections if several."""
    sections = parse_sections(text, rows=rows, proven_only=proven_only)
    if len(sections) == 1:
        return sections[0].document
    merged_lines = [line for sec in sections for line in sec.document.receipt.lines]
    missing = next(
        (
            sec.document.receipt.missing
            for sec in sections
            if sec.document.receipt.missing is not None
        ),
        None,
    )
    tier = "repaired" if any(sec.document.tier == "repaired" for sec in sections) else "exact"
    return ParsedDocument(ParsedReceipt(merged_lines, missing), tier)


def parse_generic(
    text: str,
    rows: Sequence[Sequence[WordBox]] | None = None,
) -> ParsedReceipt:
    """Proven reads only (`exact` or `repaired`), for callers checking whether a text parses."""
    return parse_document(text, rows=rows, proven_only=True).receipt
