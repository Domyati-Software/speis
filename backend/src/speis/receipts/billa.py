"""Austrian BILLA till receipts, from a photo or the text of a digital receipt."""

import re

from speis.foods.till import billa_product_name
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
from speis.receipts.verify import amount_missing, printed_total

_HEADER = re.compile(r"BILLA(?:\s+(?:AG|PLUS))?", re.I)
_AMOUNT = r"\d{1,7}[.,]\d\d"
_TOTAL = re.compile(rf"Summe\s+EUR\s*({_AMOUNT})", re.I)
_SUBTOTAL = re.compile(rf"Zwischensumme\s+EUR\s*({_AMOUNT})", re.I)
_COUNT = re.compile(rf"-?(\d{{1,3}})\s*[xX×]\s*{_AMOUNT}")  # noqa: RUF001
# The tax letter precedes the amount. OCR sometimes joins several rows of letters
# into one box, leaving the neighbouring items without a tax letter.
_ITEM = re.compile(
    rf"@?\s*(?P<name>.*?\S)\s+(?:(?P<tax>[A-D][A-DO0]*)\s+)?"
    rf"(?P<amount>-?{_AMOUNT}|\d{{1,3}} \d\d)"
)


def parse_billa(text: str, *, photo: bool = False) -> ParsedReceipt:
    """A count belongs to the next item. Weighed goods are one unit. Compare the
    items with the subtotal when there are basket discounts below it."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    for end, line in enumerate(lines):
        if summe := _TOTAL.fullmatch(line):
            lines = lines[:end]
            break
    else:
        raise NotAReceipt
    header = next((i for i, line in enumerate(lines) if _HEADER.fullmatch(line)), None)
    if header is None and not photo:
        raise NotAReceipt

    items: list[ReceiptLine] = []
    observed = 0
    next_count = 1
    taxed = 0
    total = summe
    start = header + 1 if header is not None else 0
    for line in lines[start:]:
        if subtotal := _SUBTOTAL.fullmatch(line):
            total = subtotal
            break
        if quantity := _COUNT.fullmatch(line):
            next_count = units(int(quantity[1]))
            continue
        match = _ITEM.fullmatch(line)
        count, next_count = next_count, 1
        if not match or not named(match["name"]):
            continue
        printed = receipt_text(match["name"])
        name = billa_product_name(printed)
        if not photo and " " in match["amount"]:
            continue
        amount = match["amount"].replace(" ", ",")
        price = cents(amount)
        if name.endswith("NACHLASS"):
            observed -= abs(price)
            continue
        if match["tax"]:
            taxed += 1
        observed += price
        if amount.startswith("-"):
            for i in reversed(range(len(items))):
                if items[i].name == name:
                    items.pop(i)
                    break
        elif (
            price
            and bought(name, amount)
            and not name.startswith(("EINWEGPFAND", "NIMM MEHR", "PREISKORREKTUR"))
        ):
            items.append(ReceiptLine(printed, name, count, unit_cents(amount, count)))
    if not items or (header is None and (taxed < 2 or "." not in total[1])):
        raise NotAReceipt
    missing = amount_missing(cents(total[1]), observed)
    return ParsedReceipt(items, missing, printed_total(cents(summe[1])))


def parse_billa_photo(text: str) -> ParsedReceipt:
    return parse_billa(text, photo=True)
