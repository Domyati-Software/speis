"""Kaufland receipt rules. Pure: no database, no network."""

import re

from speis.receipts.lines import (
    AMOUNT,
    ParsedReceipt,
    ReceiptLine,
    body,
    bought,
    receipt_text,
    unit_cents,
    units,
)

# A count, `2 * 7,79`, or a weight, `0,952 kg`, which is one unit. The weight changes every
# shop, so it is no part of the name.
_QUANTITY = rf"(?:(?P<units>\d+)\s+\*\s+{AMOUNT}|\d+,\d{{3}}\s+kg)"
_PRICE = rf"(?P<amount>{AMOUNT})\s+[A-Z]"
_ITEM = re.compile(rf"(?P<text>.*?\S)(?:\s+{_QUANTITY})?\s+{_PRICE}")
_QUANTITY_LINE = re.compile(rf"{_QUANTITY}\s+{_PRICE}")
_HEADER = re.compile(r"Preis\s+EUR")
_TOTAL = re.compile(rf"Summe\s+{AMOUNT}")


def parse_kaufland(text: str) -> ParsedReceipt:
    """The bought items between the `Preis EUR` header and the `Summe` total. A count or weight
    sits on the item line, `Gerolst.Medium 2 * 7,79 15,58 A` or `Zucchini kg 0,370 kg 0,37 B`,
    or on the line under a name too long to share it, `Volvic Naturelle` then
    `2 * 8,10 16,20 A`, or `Kartoffeln DEA kg` then `0,952 kg 1,23 B`."""
    items: list[ReceiptLine] = []
    above: str | None = None
    for line in body(text, _HEADER, _TOTAL):
        if (quantity := _QUANTITY_LINE.fullmatch(line)) and above is not None:
            name, amount, printed = above, quantity["amount"], quantity["units"]
        elif item := _ITEM.fullmatch(line):
            name, amount, printed = item["text"], item["amount"], item["units"]
        else:
            above = line
            continue
        above = None
        name = receipt_text(name)
        if bought(name, amount):
            qty = units(int(printed or 1))
            items.append(ReceiptLine(name, name, qty, unit_cents(amount, qty)))
    return ParsedReceipt(items)
