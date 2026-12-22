"""Netto Marken-Discount till receipts, for the text OCR reads off a photo. Netto Marken-Discount
is EDEKA's discounter, not the Danish Netto with the dog."""

import re
from dataclasses import dataclass

from speis.receipts.lines import (
    INVOICE,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    bought,
    cents,
    named,
    receipt_text,
    stated_count,
    stripped,
    unit_cents,
)
from speis.receipts.verify import amount_missing

# The logo prints `Netto` over `Marken-Discount`. `Netto` alone is no header: the tax table
# under the total heads a column with it.
_HEADER = re.compile(r"(?:Netto\s*)?Marken\W?Disc[o0]unt", re.I)
_AMOUNT = r"-?\d{1,4}[.,]\d\d"
# `SUMME [14]  15,98`, where the bracket holds the item count. OCR reads `SUNNE`, and may lose
# the bracket.
_TOTAL = re.compile(
    rf"S[UV][MN][MN]E\s*(?P<count>[\[(|]\s*\d{{1,3}}\s*[\])|])?\s*(?P<amount>{_AMOUNT})", re.I
)
# `Kikkoman Sojasauce 150ml  2,35 B`, with the tax letter A or B after the amount.
_ITEM = re.compile(rf"(?P<name>.*?\S)\s+(?P<amount>{_AMOUNT})\s*[AB]")
# The count of several, printed on its own line by the item: `2 x 0,89`.
_EACH = re.compile(rf"(?P<count>\d{{1,3}})\s*[xX×]\s*(?P<price>{_AMOUNT})")  # noqa: RUF001
# The prefix the till prints before some of Netto's own goods, the bake-off goods among them
# (`BO-Donut VM 55g`). OCR reads it as `B0-`, `80-` or `0-`; `O-Saft` is orange juice.
_OWN_LABEL = re.compile(r"^(?:[B8][O0]|0)-(?=[^\W\d_])", re.I)


@dataclass
class _Item:
    name: str
    amount: str
    count: int = 1


def parse_netto(text: str) -> ParsedReceipt:
    """The items between the `Marken-Discount` logo and `SUMME`. A count line stands by its
    item, above or under it, and counts it when the count times the price is its amount. A
    negative line named like an earlier item takes it back. The amount missing compares the
    total with every amount read: items, deposits and empties. Without the logo, the bracketed
    item count after `SUMME`, which other stores do not print, and the exact total make it
    Netto's."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    header = next((i for i, line in enumerate(lines) if _HEADER.fullmatch(line)), None)
    start = 0 if header is None else header + 1
    found = next(
        ((i, m) for i, line in enumerate(lines[start:], start) if (m := _TOTAL.fullmatch(line))),
        None,
    )
    if found is None:
        raise NotAReceipt
    end, total = found

    items: list[_Item] = []
    each: re.Match[str] | None = None
    paid = 0
    for line in lines[start:end]:
        if row := _EACH.fullmatch(line):
            under = items[-1] if items and items[-1].count == 1 else None
            if under and (count := _counts(row, under.amount)):
                under.count, each = count, None
            else:
                each = row
            continue
        row = _ITEM.fullmatch(line)
        if row is None:
            continue
        amount = row["amount"].replace(".", ",")
        name = receipt_text(_OWN_LABEL.sub("BO-", row["name"]))
        count = (_counts(each, amount) if each else None) or 1
        each = None
        amount_cents = cents(amount)
        if amount.startswith("-"):
            paid += amount_cents
            cancelled = next(
                (i for i in reversed(range(len(items))) if items[i].name == name), None
            )
            if cancelled is not None:
                items.pop(cancelled)
        elif named(name):
            paid += amount_cents
            if bought(name, amount):
                items.append(_Item(name, amount, count))
    total_cents = cents(total["amount"])
    if not items or (
        header is None and (len(items) < 2 or total_cents != paid or not total["count"])
    ):
        raise NotAReceipt
    return ParsedReceipt(
        [ReceiptLine(i.name, i.name, i.count, unit_cents(i.amount, i.count)) for i in items],
        amount_missing(total_cents, paid),
    )


def _counts(each: re.Match[str], amount: str) -> int | None:
    """The count of a count line, when it times the price of one is the amount."""
    count = stated_count(amount, each["price"].replace(".", ","), each["count"])
    return count if count and count * cents(each["price"]) == cents(amount) else None
