"""Layer 1 store-agnostic purchase-document reader. Pure: no database, no network, no food catalog.

Combines strict wholesale net-price tables (`wholesale.py`), columnar invoice/order tables
(`tables.py`), and the tiered till-receipt grammar with arithmetic-verified OCR repairs
(`till.py`). Grocery relevance is decided separately in `relevance.py`."""

import re
from collections.abc import Sequence
from typing import NamedTuple

from speis.receipts.amounts import CURR_WORD
from speis.receipts.lines import NotAReceipt, ParsedDocument, ParsedReceipt, stripped
from speis.receipts.tables import has_unread_counts, header_roles, parse_table_sections
from speis.receipts.till import read_till
from speis.receipts.till_photo import WordBox, read_structure, split_2d_columns
from speis.receipts.verify import summed_total
from speis.receipts.wholesale import parse_net_table

_DOC_TITLE = (
    r"angebot|kostenvoranschlag|quotation|kontoauszug|überweisungsübersicht|umsatzübersicht"
    r"|entgeltabrechnung|gehaltsabrechnung|lohnabrechnung|lieferschein|speisekarte"
)
# A document type that records no purchase, named by its own title line above the first item. A
# credit note is one only with a reference: "Gutschrift" alone can be a till's coupon.
_TITLE = re.compile(rf"(?i)\W*(?:(?P<document>{_DOC_TITLE})|gutschrift|credit\s+note)(?!\w)")
_PRICED_LINE = re.compile(r"\d+[.,]\d\d(?!\d)")
_DATE = re.compile(r"\b\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})\b")


# A word of a title without what decorates it: "Nr.A-1234" is two, "123***" one.
_TITLE_WORD = re.compile(r"(?i)#|nr(?=\W|$)|\w(?:[\w./-]*\w)?")


class Section(NamedTuple):
    document: ParsedDocument
    text: str


def _title_references(rest: str) -> int | None:
    """How many references follow a document type in its title ("Nr. A-1234", "vom 20.12.2026",
    "März 2026"), or None when something else does."""
    if "%" in rest:
        return None
    tokens = [token.lower() for token in _TITLE_WORD.findall(rest)]
    count = 0
    numbered = False
    for i, token in enumerate(tokens):
        after = "".join(tokens[i + 1 : i + 2])
        if token in ("nr", "#"):
            numbered = True
        elif not (
            token == "vom"
            or re.fullmatch(r"[\d./-]+", token)
            or (numbered and re.search(r"\d", token))
            or (token.isalpha() and re.fullmatch(r"\d{4}", after))
        ):
            return None
        count += 1
    return count


def _has_non_purchase_title(lines: list[str]) -> bool:
    dated = False
    for i, line in enumerate(lines):
        # A date is no price: "Angebot vom 20.12.2026".
        if _PRICED_LINE.search(_DATE.sub("", line)):
            return False
        if title := _TITLE.match(line):
            references = _title_references(line[title.end() :])
            # Below its date a till prints "Angebot" above the items it is for. An offer there
            # has a table.
            promotion = dated and references == 0 and (title["document"] or "").lower() == "angebot"
            if promotion:
                return any(header_roles(below) for below in lines[i + 1 :])
            if references or (references == 0 and title["document"]):
                return True
        dated = dated or bool(_DATE.search(line))
    return False


def _read_tape(
    text: str,
    lines: list[str],
    rows: Sequence[Sequence[WordBox]] | None,
    *,
    proven_only: bool,
    photo: bool,
) -> ParsedDocument:
    if (till := read_till(text, allow_ocr3=not proven_only)) is not None:
        return ParsedDocument(till[0], till[1])
    columns = split_2d_columns(rows) if rows is not None and len(rows) == len(lines) else None
    if columns is not None:
        without = "\n".join(left or raw for raw, left in zip(lines, columns, strict=True))
        if (till := read_till(without, allow_ocr3=not proven_only)) is not None:
            return ParsedDocument(till[0], "repaired")
    if not proven_only and (recovered := read_structure(text, columns, photo=photo)) is not None:
        return ParsedDocument(recovered, "structural")
    raise NotAReceipt


def parse_sections(
    text: str,
    rows: Sequence[Sequence[WordBox]] | None = None,
    *,
    proven_only: bool = False,
    photo: bool = False,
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
    return [Section(_read_tape(text, lines, rows, proven_only=proven_only, photo=photo), text)]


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
    total = summed_total(sec.document.receipt for sec in sections)
    tier = "repaired" if any(sec.document.tier == "repaired" for sec in sections) else "exact"
    return ParsedDocument(ParsedReceipt(merged_lines, missing, total), tier)


def parse_generic(
    text: str,
    rows: Sequence[Sequence[WordBox]] | None = None,
) -> ParsedReceipt:
    """Proven reads only (`exact` or `repaired`), for callers checking whether a text parses."""
    return parse_document(text, rows=rows, proven_only=True).receipt
