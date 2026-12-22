"""dm-drogerie markt receipts, from the eBon PDF of the dm app or a photo of the paper."""

import re
from dataclasses import dataclass
from difflib import SequenceMatcher

from speis.receipts.lines import (
    INVOICE,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    bought,
    cents,
    named,
    receipt_text,
    stripped,
    unit_cents,
    units,
)
from speis.receipts.verify import amount_missing

_AMOUNT = r"-?\d{1,4}[.,]\d\d"
# The eBon has no name above the items, as the logo is an image. Its first line is the till's:
# `16.12.2026  18:24  D1NA/3  000103/26  6609`, date, time, till, receipt number and branch.
_HEADER = re.compile(r"\d\d\.\d\d\.\d{4}\s+\d\d:\d\d\s+\w+/\d+\s+\d+/\d\d\s+\d+")
_TOTAL = re.compile(rf"SUMME\s+EUR\s+({_AMOUNT})")
# `2x 1,95 AXE Deo Spr. FF Marshm  3,90  1`: the count and the price of one before the name,
# the tax class after the amount. OCR loses the class, or joins the classes of several rows.
_ITEM = re.compile(
    rf"(?:(?P<count>\d{{1,3}})x\s+(?P<price>{_AMOUNT})\s+)?(?P<name>.*?\S)\s+"
    rf"(?P<amount>{_AMOUNT})(?:\s+[1-9]+)?"
)
# The line above a row taken back, which OCR may end in `D`.
_CANCEL = re.compile(r"ZEILENSTORN\w")


@dataclass
class _Item:
    name: str
    amount: str
    count: int


def parse_dm(text: str, *, photo: bool = False) -> ParsedReceipt:
    """The items between the till's line and `SUMME EUR`. The negative row under `ZEILENSTORNO`
    takes back the item of its amount named most like it, the last of equals, as OCR may read
    the two names apart. Any other negative row is a discount. The amount missing compares the
    total with every amount read. A photo without the till's line, see `_dm_layout`."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    header = next((i for i, line in enumerate(lines) if _HEADER.fullmatch(line)), None)
    if header is None and not photo:
        raise NotAReceipt
    start = 0 if header is None else header + 1
    found = next(
        ((i, m) for i, line in enumerate(lines[start:], start) if (m := _TOTAL.fullmatch(line))),
        None,
    )
    if found is None:
        raise NotAReceipt
    end, total = found
    items: list[_Item] = []
    rows: list[re.Match[str]] = []
    paid = 0
    cancel = False
    for line in lines[start:end]:
        if _CANCEL.fullmatch(line):
            cancel = True
            continue
        row = _ITEM.fullmatch(line)
        cancelling, cancel = cancel, False
        if not row or not named(row["name"]):
            continue
        rows.append(row)
        amount, name = row["amount"], receipt_text(row["name"])
        amount_cents = cents(amount)
        paid += amount_cents
        if cancelling and amount.startswith("-"):
            same = [i for i, item in enumerate(items) if cents(item.amount) == -amount_cents]
            if same:
                items.pop(max(same, key=lambda i: (_likeness(items[i].name, name), i)))
        elif bought(name, amount):
            items.append(_Item(name, amount, units(int(row["count"] or 1))))
    total_cents = cents(total[1])
    if not items or (
        header is None and (len(items) < 2 or total_cents != paid or not _dm_layout(rows))
    ):
        raise NotAReceipt
    return ParsedReceipt(
        [ReceiptLine(i.name, i.name, i.count, unit_cents(i.amount, i.count)) for i in items],
        amount_missing(total_cents, paid),
    )


def parse_dm_photo(text: str) -> ParsedReceipt:
    return parse_dm(text, photo=True)


def _dm_layout(rows: list[re.Match[str]]) -> bool:
    """dm prints the count and the price of one before the name, where other stores print them
    after it or on a line of their own. The price must be real and give the amount exactly."""
    return any(
        row["count"] and 0 < cents(row["price"]) * int(row["count"]) == cents(row["amount"])
        for row in rows
    )


def _likeness(a: str, b: str) -> float:
    return SequenceMatcher(None, a, b).ratio()
