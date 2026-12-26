"""Kaufland receipt rules. Pure: no database, no network."""

import re

from speis.receipts.lines import (
    ParsedReceipt,
    ReceiptLine,
    body,
    bought,
    cents,
    named,
    receipt_text,
    units,
)
from speis.receipts.verify import checked

# A count, `2 * 7,79`, or a weight, `0,952 kg`, which is one unit. The weight changes every
# shop, so it is no part of the name.
_AMOUNT = r"-?\d+[,.]\d\d"
_QUANTITY = rf"(?:(?P<units>\d+)\s*\*\s*{_AMOUNT}|\d+[,.]\d{{3}}\s+kg)"
# K Card discounts have no tax letter.
_PRICE = rf"(?P<amount>{_AMOUNT})(?:\s*[A-Z])?"
_ITEM = re.compile(rf"(?P<text>.*?\S)(?:\s+{_QUANTITY})?\s+{_PRICE}")
_QUANTITY_LINE = re.compile(rf"{_QUANTITY}\s+{_PRICE}")
_HEADER = re.compile(r"Preis\s+EUR", re.I)
_TOTAL = re.compile(rf"Summe\s+(?P<amount>{_AMOUNT})", re.I)


def parse_kaufland_photo(text: str) -> ParsedReceipt:
    """Without the header require the till's multiplication sign and a taxed line amount."""
    if not _HEADER.search(text) and re.search(rf"\d+\s+\*\s+{_AMOUNT}\s+{_AMOUNT}\s+[AB]\b", text):
        text = f"Preis EUR\n{text}"
    return parse_kaufland(text, photo=True)


def parse_kaufland(text: str, *, photo: bool = False) -> ParsedReceipt:
    """The bought items between `Preis EUR` and `Summe`. A count or weight sits on the item line,
    `Gerolst.Medium 2 * 7,79 15,58 A` or `Zucchini kg 0,370 kg 0,37 B`, or on the line under
    a name too long to share it, `Volvic Naturelle` then `2 * 8,10 16,20 A`."""
    items: list[ReceiptLine] = []
    observed = 0
    uncertain = False
    lines, total = body(text, _HEADER, _TOTAL)
    for i, line in enumerate(lines):
        if line.casefold().startswith("zwischensumme") or "Rabattaktion" in line:
            continue
        if quantity := _QUANTITY_LINE.fullmatch(line):
            if not i or _ITEM.fullmatch(lines[i - 1]):
                continue
            name, amount, printed = lines[i - 1], quantity["amount"], quantity["units"]
        elif item := _ITEM.fullmatch(line):
            name, amount, printed = item["text"], item["amount"], item["units"]
        elif (
            photo
            and named(line)
            and not (i + 1 < len(lines) and _QUANTITY_LINE.fullmatch(lines[i + 1]))
        ):
            name, amount, printed = line.split("  ", 1)[0], "", None
        else:
            continue
        observed += cents(amount) if amount else 0
        name = receipt_text(name)
        if bought(name, amount):
            qty = units(int(printed or 1))
            items.append(ReceiptLine(name, name, qty).priced(amount))
        elif not amount:
            uncertain = True
    return checked(items, cents(total["amount"]), observed, photo=photo, uncertain_prices=uncertain)
