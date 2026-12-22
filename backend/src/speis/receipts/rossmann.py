"""Rossmann receipts, from the eBon PDF of the Rossmann app or a photo of the paper."""

import re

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

_AMOUNT = r"\d{1,4}[.,]\d\d"
# The euro sign, which OCR may read as `£` or `e`.
_EURO = "[€£e]"
# `5X 4305615574356 PROKUDE. ID-B. ISO  €1,99  €9,95 A`: the count, the EAN, the name, the price
# of one and the amount, then the tax class, after a `*` on an item in a promotion. Only a row
# with a count prints the price of one, so a price-like end of a name without `€` stays in the
# name. OCR may lose the euro sign of the amount and read the class B as 6.
_ITEM = re.compile(
    rf"(?:(?P<count>\d{{1,3}})\s*[xX]\s+)?(?:\d{{13}}|\d{{8}})\s+(?P<name>.*?\S)\s+"
    rf"(?:(?(count){_EURO}?|{_EURO})(?P<price>{_AMOUNT})\s+)?{_EURO}?(?P<amount>-?{_AMOUNT})"
    r"\s*\*?\s*[A-Z0-9]"
)
_SUBTOTAL = re.compile(rf"Zwischensumme:?\s*{_EURO}?({_AMOUNT})")
_TOTAL = re.compile(rf"Summe:?\s*{_EURO}?({_AMOUNT})")
# The eBon's `Du hast insgesamt €0,73 gespart!`, the paper's `Sie haben insgesamt ...`.
_SAVED = re.compile(rf"\binsgesamt\s+{_EURO}?({_AMOUNT})\s+gespart\b")


def parse_rossmann(text: str) -> ParsedReceipt:
    """The rows above `Zwischensumme`. The name Rossmann stands only below the total, so the
    receipt is known by its rows, an EAN before each name, and by its totals: the subtotal less
    the coupons saved is the total exactly. The amount missing compares the subtotal with every
    amount read."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    found = next(((i, m) for i, line in enumerate(lines) if (m := _SUBTOTAL.fullmatch(line))), None)
    if found is None:
        raise NotAReceipt
    end, subtotal = found[0], cents(found[1][1])
    saved = 0
    for line in lines[end + 1 :]:
        if line_saved := _SAVED.search(line):
            saved = cents(line_saved[1])
        elif line_total := _TOTAL.fullmatch(line):
            total = cents(line_total[1])
            break
    else:
        raise NotAReceipt
    rows: list[ReceiptLine] = []
    paid = 0
    for line in lines[:end]:
        row = _ITEM.fullmatch(line)
        if not row or not named(row["name"]):
            continue
        amount, name = row["amount"], receipt_text(row["name"])
        paid += cents(amount)
        if bought(name, amount):
            count = stated_count(amount, row["price"], row["count"]) or 1
            rows.append(ReceiptLine(name, name, count, unit_cents(amount, count)))
    if not rows or subtotal - saved != total or subtotal < paid:
        raise NotAReceipt
    # Compare against pre-savings `subtotal` because item rows are printed before coupon savings.
    return ParsedReceipt(rows, amount_missing(subtotal, paid))
