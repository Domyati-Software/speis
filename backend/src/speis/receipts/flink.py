"""Flink invoices, the PDF the delivery app mails after an order. Pure: no database, no network."""

import re

from speis.receipts.lines import (
    AMOUNT,
    AmountMissing,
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

_STORE = re.compile(r"\bFlink SE\b")
_HEADER = re.compile(r"Pos\s+Bezeichnung\s+Steuersatz\s+Menge\s+Betrag")
# The header's own second and third line: `(Netto)` and `Betrag`.
_HEADER_REST = re.compile(r"\(Netto\)|Betrag")
# `Seite 1/2` ends a page. Its footer and the next page's head, with the customer's address,
# run until the item header repeats.
_PAGE_END = re.compile(r"Seite\s+\d+/\d+")
_TOTAL = re.compile(rf"Rechnungsbetrag\s+(?P<amount>{AMOUNT})\s*€")
# `1 Orange 1,5 kg (Spanien)` starts a row, its position first.
_START = re.compile(r"(?P<pos>\d+)\s+(?P<text>.*)")
# `7,0% 1 3,36 € 3,59 €` ends it: VAT, quantity, net and gross amount. A fee prints no quantity:
# `Liefergebühr - 7.0% 7,0% 3,25 € 3,48 €`.
_END = re.compile(
    rf"(?P<text>.*?)\s*\d+,\d%\s+(?:(?P<quantity>\d+)\s+)?{AMOUNT}\s*€\s+(?P<amount>{AMOUNT})\s*€"
)


def parse_flink(text: str) -> ParsedReceipt:
    """The products between the item header and the invoice total. A long name wraps onto the
    next lines, and the last line of a row ends with its amounts. Rows are numbered, so a wrapped
    line that starts with a number is no new row, and a row may wrap onto the next page. Deposit
    and fees count towards the total but are not bought."""
    if not _STORE.search(text):
        raise NotAReceipt
    items: list[ReceiptLine] = []
    read_cents = 0
    position = 0
    name: list[str] | None = None
    between_pages = False
    for line in body(text, _HEADER, _TOTAL):
        if between_pages or _PAGE_END.fullmatch(line):
            between_pages = not _HEADER.fullmatch(line)
            continue
        if _HEADER_REST.fullmatch(line):
            continue
        if (start := _START.fullmatch(line)) and int(start["pos"]) == position + 1:
            position += 1
            name, line = [], start["text"]
        if name is None:
            continue
        if not (end := _END.fullmatch(line)):
            name.append(line)
            continue
        printed = " ".join(" ".join([*name, end["text"]]).split())
        name = None
        read_cents += cents(end["amount"])
        key = receipt_text(printed)
        if end["quantity"] and "PFAND" not in key and bought(key, end["amount"]):
            count = units(int(end["quantity"]))
            items.append(ReceiptLine(key, printed, count, unit_cents(end["amount"], count)))
    if not items:
        raise NotAReceipt
    total = next(match for line in text.splitlines() if (match := _TOTAL.fullmatch(line.strip())))
    missing = cents(total["amount"]) - read_cents
    return ParsedReceipt(items, AmountMissing(missing) if missing > 0 else None)
