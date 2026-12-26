"""Kaufland receipt rules. Pure: no database, no network."""

import re

from speis.receipts.lines import (
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    body,
    bought,
    cents,
    named,
    receipt_text,
    stated_count,
    stripped,
)
from speis.receipts.verify import checked

# A count, `2 * 7,79`, or a weight, `0,952 kg`, which is one unit. The weight changes every
# shop, so it is no part of the name.
_AMOUNT = r"-?\d+[,.]\d\d"
_COUNT = rf"(?P<units>\d+)\s*\*\s*(?P<price>{_AMOUNT})"
_QUANTITY = rf"(?:{_COUNT}|\d+[,.]\d{{3}}\s+kg)"
_COUNT_ONLY = re.compile(rf"(?P<text>.*?\S)\s+{_COUNT}")
_HEADER = re.compile(r"Preis\s+EUR", re.I)
_TOTAL = re.compile(rf"Summe\s+(?P<amount>{_AMOUNT})", re.I)
_TAXED = re.compile(rf".*{_AMOUNT}\s*[AB]")
_DISCOUNT = re.compile(r".*\s+(-\d+[,.]\d\d)")


def _patterns(*, photo: bool) -> tuple[re.Pattern[str], re.Pattern[str]]:
    tax = r"(?:\s*[A-Z])?" if photo else r"\s+[A-Z]"
    price = rf"(?P<amount>{_AMOUNT}){tax}"
    item = re.compile(rf"(?P<text>.*?\S)(?:\s+{_QUANTITY})?\s+{price}")
    return item, re.compile(rf"{_QUANTITY}(?:\s+{price})" + ("?" if photo else ""))


# A wrapped name can end in a size such as 0,33 or 1,25L. Only OCR can lose the tax letter.
_PDF = _patterns(photo=False)
_PHOTO = _patterns(photo=True)


def parse_kaufland_photo(text: str) -> ParsedReceipt:
    """Without the header require a taxed multiplication and start at the first product."""
    if not _HEADER.search(text):
        if not re.search(rf"\d+\s+\*\s+{_AMOUNT}\s+{_AMOUNT}\s+[AB]\b", text):
            raise NotAReceipt
        lines = stripped(text)
        item, quantity = _PHOTO
        for i, line in enumerate(lines):
            continuation = quantity.fullmatch(line)
            # Without its tax letter an amount still has a comma and stands alone, unlike
            # opening hours, 7.00 - 22.00.
            if continuation or (
                item.fullmatch(line)
                and (_TAXED.fullmatch(line) or re.fullmatch(r"(?!.*\d[.,]\d\d\D).*\d,\d\d", line))
            ):
                start = i - 1 if i and continuation else i
                text = "\n".join(["Preis EUR", *lines[start:]])
                break
    return parse_kaufland(text, photo=True)


def _name_above(lines: list[str], i: int, quantity: re.Pattern[str]) -> bool:
    """Whether line `i` is a name whose count or weight is on the next line. It can end in a
    size that looks like an amount, `Fritz-Kola 0,33`, but then has no tax letter."""
    line = lines[i]
    return (
        i + 1 < len(lines)
        and quantity.fullmatch(lines[i + 1]) is not None
        and not any(other.fullmatch(line) for other in (_TAXED, _DISCOUNT, quantity))
    )


def parse_kaufland(text: str, *, photo: bool = False) -> ParsedReceipt:
    """The bought items between `Preis EUR` and `Summe`. A count or weight sits on the item line,
    `Gerolst.Medium 2 * 7,79 15,58 A` or `Zucchini kg 0,370 kg 0,37 B`, or on the line under
    a name too long to share it, `Volvic Naturelle` then `2 * 8,10 16,20 A`."""
    items: list[ReceiptLine] = []
    observed = 0
    uncertain = False
    item, quantity = _PHOTO if photo else _PDF
    lines, total = body(text, _HEADER, _TOTAL)
    for i, line in enumerate(lines):
        if line.casefold().startswith(("zwischensumme", "bitte ")) or "Rabattaktion" in line:
            continue
        if discount := _DISCOUNT.fullmatch(line):
            # K Card discounts have no tax letter even on PDFs.
            observed += cents(discount[1])
            continue
        if _name_above(lines, i, quantity):
            continue
        if row := quantity.fullmatch(line):
            if not i or not _name_above(lines, i - 1, quantity):
                continue
            name = lines[i - 1]
        elif row := (photo and _COUNT_ONLY.fullmatch(line)) or item.fullmatch(line):
            name = row["text"]
        elif photo and named(line):
            name = line.split("  ", 1)[0]
        else:
            continue
        name = receipt_text(name)
        amount = (row.groupdict().get("amount") or "") if row else ""
        observed += cents(amount) if amount else 0
        if bought(name, amount):
            count = stated_count(amount, row["price"], row["units"], photo=photo) if row else None
            items.append(ReceiptLine(name, name, count or 1).priced(amount))
        elif not amount:
            uncertain = True
    return checked(items, cents(total["amount"]), observed, photo=photo, uncertain_prices=uncertain)
