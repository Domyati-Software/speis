"""Lidl till receipts, from a photo of the paper or the image the Lidl Plus app exports."""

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

# The logo, which OCR reads as `LiDL` or `Lidl`, or as `LDL` in the app, where a diamond stands
# for the dot of the `i`.
_HEADER = re.compile(r"L[i1l]?DL", re.I)
_AMOUNT = r"-?\d{1,4}[.,]\d\d"
_TOTAL = re.compile(rf"zu\s+zahlen\s+({_AMOUNT})", re.I)
# `Geflügelsalami  1,69 x  6  10,14 A`. OCR may lose the `x` or the count, which the amount
# then gives. A discount (`Rabatt Schokolade  -0,48`) may have no tax letter, and lose its label.
_ITEM = re.compile(
    rf"(?:(?P<name>.*?\S)\s+)?"
    rf"(?:(?P<price>{_AMOUNT})\s*(?P<times>[xX×])?\s*(?P<count>\d{{1,3}})?\s+)?"  # noqa: RUF001
    rf"(?P<amount>{_AMOUNT})(?:\s*(?P<tax>[A-D]))?"
)
# The count of the item above, printed under it: `2 x 0,79`.
_EACH = re.compile(rf"(?P<count>\d{{1,3}})\s*[xX×]\s*(?P<price>{_AMOUNT})")  # noqa: RUF001


@dataclass
class _Item:
    name: str
    amount: str
    count: int


def parse_lidl(text: str) -> ParsedReceipt:
    """The items between the Lidl logo and `zu zahlen`. The count of several is printed after
    the price of one, or on the line under the item. A negative line named like an earlier item
    takes it back. The amount missing compares the total with every amount read: items,
    deposits and discounts. Without the logo, see `_lidl_layout`."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    header = next((i for i, line in enumerate(lines) if _HEADER.fullmatch(line)), None)
    found = next(((i, m) for i, line in enumerate(lines) if (m := _TOTAL.fullmatch(line))), None)
    if found is None or (header is not None and found[0] < header):
        raise NotAReceipt
    end, total = found
    rows = [
        row
        for line in lines[0 if header is None else header + 1 : end]
        if (row := _EACH.fullmatch(line) or _ITEM.fullmatch(line))
    ]
    items: list[_Item] = []
    paid = 0
    for row in rows:
        if row.re is _EACH:
            if items and (count := stated_count(items[-1].amount, row["price"], row["count"])):
                items[-1].count = count
            continue
        amount, name = row["amount"], receipt_text(row["name"] or "")
        amount_cents = cents(amount)
        if amount.startswith("-"):
            paid += amount_cents
            cancelled = next(
                (i for i in reversed(range(len(items))) if items[i].name == name), None
            )
            if cancelled is not None:
                items.pop(cancelled)
        elif row["tax"] and named(name):
            paid += amount_cents
            if bought(name, amount):
                count = stated_count(amount, row["price"], row["count"]) or 1
                items.append(_Item(name, amount, count))
    total_cents = cents(total[1])
    if not items or (
        header is None and (len(items) < 2 or total_cents != paid or not _lidl_layout(rows))
    ):
        raise NotAReceipt
    return ParsedReceipt(
        [ReceiptLine(i.name, i.name, i.count, unit_cents(i.amount, i.count)) for i in items],
        amount_missing(total_cents, paid),
    )


def _lidl_layout(rows: list[re.Match[str]]) -> bool:
    """Lidl prints `x count` after the price of one, which other stores print before it or not
    at all. The price must be real, and the count printed or exactly recovered."""
    return any(
        row.re is _ITEM
        and row["times"]
        and cents(row["price"]) > 0
        and stated_count(row["amount"], row["price"], row["count"])
        for row in rows
    )
