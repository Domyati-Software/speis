"""Wolt Market receipt rules. Pure: no database, no network."""

import re

from speis.receipts.lines import (
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    body,
    bought,
    cents,
    receipt_text,
    unit_cents,
    units,
)
from speis.receipts.verify import amount_missing

# Wolt prints the receipt in the language of the app: `3.19` in English, `3,19` in German.
_AMOUNT = r"-?\d+[.,]\d\d"
# `Mutti Passata, 0,7 kg 7% 1  3.19  3.19`: name, VAT, quantity, unit price, price.
_ITEM = re.compile(
    rf"(?P<text>.*?\S)\s+\d+%\s+(?P<quantity>\d+(?:[.,]\d+)?)\s+{_AMOUNT}\s+(?P<amount>{_AMOUNT})"
)
# `Service fee  2.08`: the sum of the rows under it, a fee's or a product's with options.
_GROUP = re.compile(rf"\S.*?\s{{2,}}{_AMOUNT}")
_HEADER = re.compile(
    r"Item\s+VAT\s+%\s+Quantity\s+Gross\s+unit\s+price\s+Price"
    r"|\S+\s+MwSt\.\s+%\s+Menge\s+Bruttostückpreis\s+Preis"
)
_TOTAL = re.compile(
    rf"(?:Total\s+in\s+EUR\s+\(incl\.\s+VAT\)|Gesamt\s+in\s+EUR\s+\(inkl\.\s+MwSt\.\))"
    rf"\s+(?P<amount>{_AMOUNT})"
)
_VENUE = re.compile(r"(?:Venue|Geschäft)\s+(?P<venue>.+)")
# Wolt delivers restaurants too, and a restaurant's dishes are no pantry stock.
_GROCERY_VENUES = ("Wolt Market",)
# What Wolt charges besides the products. They count towards the total but are not bought.
_FEES = ("DELIVERY", "LIEFERUNG", "SERVICE FEE", "SERVICEGEBÜHR", "WOLT+")


def parse_wolt(text: str) -> ParsedReceipt:
    """The products of a Wolt Market order, between the item header and the total. A long name
    wraps onto the next line, so the lines before an item line are the start of its name.
    Delivery and the service fee count towards the printed total but are not bought. A
    restaurant order is not a receipt Speis reads."""
    venue = _first(text, _VENUE)
    if venue is None or not venue["venue"].startswith(_GROCERY_VENUES):
        raise NotAReceipt
    items: list[ReceiptLine] = []
    observed = 0
    name: list[str] = []
    for line in body(text, _HEADER, _TOTAL):
        if item := _ITEM.fullmatch(line):
            observed += cents(item["amount"])
            printed = " ".join(" ".join([*name, item["text"]]).split())
            name = []
            key = receipt_text(printed)
            if not key.startswith(_FEES) and bought(key, item["amount"]):
                qty = _units(item["quantity"])
                price = unit_cents(item["amount"], qty)
                items.append(ReceiptLine(key, printed, qty, price))
        elif _HEADER.fullmatch(line) or _GROUP.fullmatch(line):
            name = []
        elif line:
            name.append(line)
    # `body()` already required `_TOTAL` after `_HEADER`.
    total = next(match for line in text.splitlines() if (match := _TOTAL.fullmatch(line.strip())))
    return ParsedReceipt(items, amount_missing(cents(total["amount"]), observed))


def _first(text: str, pattern: re.Pattern[str]) -> re.Match[str] | None:
    """The first stripped line of the text that the pattern matches."""
    return next(
        (match for line in text.splitlines() if (match := pattern.fullmatch(line.strip()))), None
    )


def _units(quantity: str) -> int:
    """A count, or one unit for a weight such as `0.5`."""
    return units(int(quantity)) if quantity.isdigit() else 1
