"""Aldi receipt rules, for the text OCR reads off a photo. Pure: no database, no network."""

import re
from itertools import takewhile

from speis.receipts.lines import (
    INVOICE,
    ItemsMissing,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    after,
    bought,
    named,
    receipt_text,
    stripped,
)

# The number, then the name up to the first gap between columns and the price when OCR read
# them.
_ITEM = re.compile(r"(?P<number>\d{6})(?:\s+(?P<name>\S+(?: \S+)*)(?P<rest>.*))?")
# OCR reads `,` as `.` on some photos (`0.99 A`).
_AMOUNT = re.compile(r"-?\d+[,.]\d\d")
_PRICED_ITEM = re.compile(
    rf"(?P<number>\d{{6}})\s+(?P<name>\S+(?: \S+)*)\s+(?P<amount>{_AMOUNT.pattern})(?P<tail>.*)"
)
_TAX_LETTER = re.compile(r"\s+[AB](?:\s|$)")
_HEADER = re.compile(r"ALDI\b.*")
# The total, printed letter-spaced as "S u m m e", or what follows the items when the photo
# stops above it: the "K-U-N-D-E-N-B-E-L-E-G" banner, which OCR reads as "K--" at times, and
# the payment.
_END = re.compile(r"S\s*u\s*m\s*m\s*e\b.*|K-U-N.*|K--.*|Bezahlung\b.*")
_SPACED_TOTAL = re.compile(r"S\s+u\s+m\s+m\s+e\b.*|K-U-N.*|K--.*")
_COUNT = re.compile(r"(?P<count>\d+)\s+Artikel\b.*")
# The key of an Aldi line: its article number, which OCR reads more reliably than the name.
_KEY = re.compile(r"ALDI (?P<number>\d{6})")


def article_line(printed: str) -> tuple[str, str]:
    """The key and name of a line as a model reads it, as the parser keys and names it: the
    article number, and the name without the number. A line without a number keeps its name."""
    if item := _ITEM.fullmatch(printed):
        return f"ALDI {item['number']}", receipt_text(item["name"] or item["number"])
    return receipt_text(printed), printed


def readable_name(text: str, name: str | None) -> str | None:
    """What a person can call the receipt line keyed `text`: its printed `name`, else the key,
    which other stores print. An Aldi key is an article number, and so is the name of a line
    whose name OCR lost, so such a line has no name until one is known."""
    if (key := _KEY.fullmatch(text)) is None:
        return name or text
    return None if not name or name in (text, key["number"]) else name


def _body_without_header(text: str) -> list[str]:
    """The item lines when the `ALDI` header is missing: at least two priced 6-digit item lines,
    and an Aldi tax letter, item count, letter-spaced total, or banner."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    before_end = list(takewhile(lambda line: not _END.fullmatch(line), lines))
    priced = [
        match
        for line in before_end
        if (match := _PRICED_ITEM.fullmatch(line)) and named(match["name"])
    ]
    has_sign = (
        any(_TAX_LETTER.match(match["tail"]) for match in priced)
        or any(_COUNT.fullmatch(line) for line in lines)
        or any(_SPACED_TOTAL.fullmatch(line) for line in lines)
    )
    if len(priced) < 2 or not has_sign:
        raise NotAReceipt
    start = next(
        i
        for i, line in enumerate(lines)
        if (match := _ITEM.fullmatch(line)) and match["name"] and named(match["name"])
    )
    return lines[start:]


def parse_aldi(text: str) -> ParsedReceipt:
    """The items after the `ALDI` header, or from the first 6-digit item line when the header
    is gone, up to the `Summe` total, the banner or the payment under them, or the end of the
    photo, one for every line, keyed by article number. A line whose price or name OCR could not
    read is still an item, named by its number when the name is lost. `missing` counts the
    `35 Artikel` under the total that no line was read for, and is None when the photo shows no
    count."""
    try:
        body_lines = after(text, _HEADER)
    except NotAReceipt:
        body_lines = _body_without_header(text)
    items: list[ReceiptLine] = []
    read = 0
    for line in takewhile(lambda line: not _END.fullmatch(line), body_lines):
        if (item := _ITEM.fullmatch(line)) is None:
            continue
        read += 1
        name = receipt_text(item["name"] or item["number"])
        amount = _AMOUNT.search(item["rest"] or "")
        if bought(name, amount[0] if amount else ""):
            items.append(ReceiptLine(f"ALDI {item['number']}", name, 1))
    count = next((int(m["count"]) for m in map(_COUNT.fullmatch, text.splitlines()) if m), read)
    return ParsedReceipt(
        items,
        missing=ItemsMissing(count - read) if count > read else None,
    )
