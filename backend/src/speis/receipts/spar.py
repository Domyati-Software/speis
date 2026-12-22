"""Austrian SPAR till receipts, for the text OCR reads off a photo."""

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
    stripped,
    unit_cents,
    units,
)
from speis.receipts.verify import amount_missing

# OCR reads `,` as `.` on some photos. SPAR prints the tax letter after the amount: A for 10 %,
# B for 20 %, C and D for the other rates, E for 0 % deposits and K for 4.9 % basics.
_AMOUNT = r"-?\d{1,7}[,.]\d\d"
_PRICED = rf"(?P<amount>{_AMOUNT})\s+[A-EK]"
# EUROSPAR and INTERSPAR print their own name over the items.
_HEADER = re.compile(r"(?:EURO|INTER)?SPAR")
# Another store's header: its name alone on a line, or with its company form or region, such
# as `HOFER KG` or `ALDI SÜD`. A street such as `Hofer Straße 21` is no header.
_OTHER_STORE = re.compile(
    r"\W*(?:BILLA|HOFER|ALDI|LIDL|PENNY|MPREIS|NETTO|REWE|EDEKA|KAUFLAND|UNIMARKT|ADEG|MERKUR)"
    r"(?:\s+(?:AG|KG|GMBH|S(?:Ü|UE)D|NORD|(?:Ö|OE)STERREICH|PLUS|CORSO))*\W*",
    re.IGNORECASE,
)
_SUBTOTAL = re.compile(r"ZWISCHENSUMME\b", re.IGNORECASE)
_TOTAL = re.compile(rf"SUMME:\s*({_AMOUNT})")
_ITEM = re.compile(rf"(?P<name>.*?\S)\s+{_PRICED}")
_COUNT = re.compile(rf"(?P<count>\d{{1,3}})\s*[xX×]\s*{_AMOUNT}\s+{_PRICED}")  # noqa: RUF001
_WEIGHT = re.compile(rf"\d+[,.]\d+\s*kg\b.*\s{_PRICED}")


def parse_spar(text: str) -> ParsedReceipt:
    """A name line carries its amount, or the count or weight line under it does. Weighed goods
    are one unit, and a subtotal is no item. Without a `SPAR`, `EUROSPAR` or `INTERSPAR` header,
    another store's header refuses the text, and the amounts read must add up to the total
    exactly."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    for end, line in enumerate(lines):
        if total := _TOTAL.fullmatch(line):
            lines = lines[:end]
            break
    else:
        raise NotAReceipt
    header = next((i for i, line in enumerate(lines) if _HEADER.fullmatch(line)), None)
    if header is None and any(_OTHER_STORE.fullmatch(line) for line in lines):
        raise NotAReceipt

    items: list[ReceiptLine] = []
    pending: str | None = None
    read = 0
    for line in lines[header + 1 if header is not None else 0 :]:
        if _SUBTOTAL.match(line):
            pending = None
            continue
        counted = _COUNT.fullmatch(line)
        if detail := counted or _WEIGHT.fullmatch(line):
            if not pending:
                continue
            name, amount = pending, detail["amount"]
            count = units(int(counted["count"])) if counted else 1
        elif (item := _ITEM.fullmatch(line)) and named(item["name"]):
            name, count, amount = receipt_text(item["name"]), 1, item["amount"]
        else:
            pending = receipt_text(line) if named(line) else None
            continue
        pending = None
        amount = amount.replace(".", ",")
        read += cents(amount)
        if bought(name, amount):
            items.append(ReceiptLine(name, name, count, unit_cents(amount, count)))
    total_cents = cents(total[1].replace(".", ","))
    if len(items) < (1 if header is not None else 2) or (header is None and total_cents != read):
        raise NotAReceipt
    return ParsedReceipt(items, amount_missing(total_cents, read))
