"""dm-drogerie markt receipts, from the eBon PDF of the dm app or a photo of the paper."""

import re

from speis.receipts.lines import (
    INVOICE,
    AmountMissing,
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

_AMOUNT = r"-?\d{1,4}[.,]\d\d"
# The eBon has no name above the items, as the logo is an image. Its first line is the till's:
# `16.12.2026  18:24  D1NA/3  000103/26  6609`, date, time, till, receipt number and branch.
_HEADER = re.compile(r"\d\d\.\d\d\.\d{4}\s+\d\d:\d\d\s+\w+/\d+\s+\d+/\d\d\s+\d+")
_TOTAL = re.compile(rf"SUMME\s+EUR\s+({_AMOUNT})")
# `2x 1,95 AXE Deo Spr. FF Marshm  3,90  1`: the count and the price of one before the name,
# the tax class after the amount. OCR loses the class, or joins the classes of several rows.
_ITEM = re.compile(
    rf"(?:(?P<count>\d{{1,3}})x\s+(?P<price>{_AMOUNT})\s+)?(?P<name>.*?\S)\s+"
    rf"(?P<amount>{_AMOUNT})(?:\s+(?P<tax>[1-9]+))?"
)


def parse_dm(text: str, *, photo: bool = False) -> ParsedReceipt:
    """The items between the till's line and `SUMME EUR`. A negative line takes back the last
    item named like it (`ZEILENSTORNO`), or else of its amount, as OCR may read the two names
    differently; a negative line that takes nothing back is a discount. The amount missing
    compares the total with every amount read. A photo without the till's line, see
    `_dm_layout`."""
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
    rows = [row for line in lines[start:end] if (row := _ITEM.fullmatch(line))]
    items: list[ReceiptLine] = []
    paid = 0
    for row in rows:
        amount, name = row["amount"], receipt_text(row["name"])
        if not named(name):
            continue
        paid += cents(amount)
        if amount.startswith("-"):
            named_alike = [i for i, item in enumerate(items) if item.name == name]
            priced_alike = [
                i
                for i, item in enumerate(items)
                if item.units == 1 and item.unit_price_cents == -cents(amount)
            ]
            if taken := named_alike or priced_alike:
                del items[taken[-1]]
        elif bought(name, amount):
            count = units(int(row["count"] or 1))
            items.append(ReceiptLine(name, name, count, unit_cents(amount, count)))
    short = cents(total[1]) - paid
    if not items or (header is None and (len(items) < 2 or short or not _dm_layout(rows))):
        raise NotAReceipt
    return ParsedReceipt(items, AmountMissing(short) if short > 0 else None)


def parse_dm_photo(text: str) -> ParsedReceipt:
    return parse_dm(text, photo=True)


def _dm_layout(rows: list[re.Match[str]]) -> bool:
    """dm prints the count and the price of one before the name, which other stores print after
    it or on a line of their own, and a digit for the tax class, where others print a letter."""
    return sum(bool(row["tax"]) for row in rows) >= 2 or any(
        row["count"] and cents(row["price"]) * int(row["count"]) == cents(row["amount"])
        for row in rows
    )
