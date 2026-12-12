"""EDEKA receipt rules, for the screenshots of a receipt in the EDEKA app and for the printed
receipt, as the text of its eBon PDF or a photo of the paper. Pure: no database, no network."""

import re
from collections.abc import Callable

from msgspec.structs import replace

from speis.receipts.lines import (
    AMOUNT,
    INVOICE,
    TAX_WORD,
    AmountMissing,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    after,
    bought,
    cents,
    named,
    receipt_text,
    stripped,
    unit_cents,
    units,
)

_HEADER = re.compile(r"Einkauf vom\b.*")
_TOTAL = re.compile(rf"Summe\s+(?P<amount>{AMOUNT})\s*€")
_ITEM = re.compile(rf"(?P<name>.*\S)\s+(?P<amount>{AMOUNT})\s*€")
# The EDEKA app glues `€` onto every item amount (`2,89€`), unlike `Summe  128,13 €` or other
# receipts with a space before `€`.
_APP_ITEM = re.compile(rf"(?P<name>.*\S)\s+(?P<amount>{AMOUNT})€")
_APP_FOOTER = re.compile(
    rf"Hinweis:\s*Diese Einkaufsübersicht\b"
    rf"|Vielen Dank für deinen Einkauf!"
    rf"|Zu bezahlen\s+{AMOUNT}\s*€"
)

_PRINT_HEADER = re.compile("EUR")
# The printed receipt counts its lines under the items, which other stores do not:
# `----------Posten: 9`.
_PRINT_END = re.compile(r"-*\s*Posten:\s*\d+")
# `Summe 37,62` in the PDF, `SUMME  €  87,89` on paper.
_PRINT_TOTAL = re.compile(rf"(?i:summe)\s*(?:€\s*)?(?P<amount>{AMOUNT})")
# The name, the price of one and the count when several were bought
# (`MBK BROETCHEN 0,55 € x 4  2,20 A`, and OCR may drop the count), the amount, which a long
# name runs into (`BED/PREPAC24,16`), and a tax code such as `B`, `AW` or `*B`, or none.
_PRINT_ITEM = re.compile(
    rf"(?P<name>.*?\S)(?:\s+(?P<price>{AMOUNT})\s*€\s*[xX×]\s*(?P<count>\d*))?"  # noqa: RUF001
    rf"\s*(?P<amount>{AMOUNT})\s*\*?[A-Z]{{0,2}}"
)
# Counter goods print as their category, `Beleg Wurst/Schinken BED / PREPACK`, not their name.
_CATEGORY = re.compile(r"(?P<category>BELEG .*?)\s*BED\s*/\s*PREPAC.*")


def parse_edeka(text: str) -> ParsedReceipt:
    """The items between `Einkauf vom …` and the first `Summe`; the app draws junk under it.
    Each item line ends in an amount and `€`, and a line without one, such as the store's
    address, is skipped."""
    lines = after(text, _HEADER)
    end, total = _app_total(lines)
    return _items(lines[:end], _ITEM, total, _line)


def parse_edeka_photo(text: str) -> ParsedReceipt:
    """The items of screenshots of the app, or of a photo of the paper receipt, by their
    header, or by their layout when the header is painted out or cut off."""
    for parse in (parse_edeka, parse_edeka_print, _app_without_header, _print_without_header):
        try:
            return parse(text)
        except NotAReceipt:
            continue
    raise NotAReceipt


def parse_edeka_print(text: str) -> ParsedReceipt:
    """The items of the printed receipt, as an eBon PDF or a photo of the paper: between the
    `EUR` header and the `Posten:` count, with the `Summe` under it. The store's name is no
    sign: one branch is called "E Center Patschull"."""
    lines = after(text, _PRINT_HEADER)
    end, total = _print_total(lines)
    return _items(lines[:end], _PRINT_ITEM, total, _print_line)


def _app_without_header(text: str) -> ParsedReceipt:
    """The app's screenshots without `Einkauf vom …`: its tight `1,29€` item amounts above the
    first `Summe`, two of them or one with the app's footer under it."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    end, total = _app_total(lines)
    names = [item["name"] for line in lines[:end] if (item := _APP_ITEM.fullmatch(line))]
    names = [name for name in names if named(name)]
    footer = "\n".join(lines[end + 1 :])
    one_alone = not names[1:] and not (names and _APP_FOOTER.search(footer))
    if one_alone or any(map(TAX_WORD.search, names)):
        raise NotAReceipt
    return _items(lines[:end], _APP_ITEM, total, _line)


def _print_without_header(text: str) -> ParsedReceipt:
    """A photo of the paper with the `EUR` header painted out: the item lines from the top
    down to `Posten:`, with the `Summe` under it."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    end, total = _print_total(lines)
    parsed = _items(lines[:end], _PRINT_ITEM, total, _print_line)
    if not parsed.lines:
        raise NotAReceipt
    return parsed


def _app_total(lines: list[str]) -> tuple[int, str]:
    """Where the app's first `Summe` stands, and its amount."""
    for i, line in enumerate(lines):
        if total := _TOTAL.fullmatch(line):
            return i, total["amount"]
    raise NotAReceipt


def _print_total(lines: list[str]) -> tuple[int, str]:
    """Where the paper's `Posten:` count stands, and the amount of the `Summe` under it."""
    end = next((i for i, line in enumerate(lines) if _PRINT_END.fullmatch(line)), None)
    if end is None:
        raise NotAReceipt
    total = next(filter(None, map(_PRINT_TOTAL.fullmatch, lines[end + 1 :])), None)
    if total is None:
        raise NotAReceipt
    return end, total["amount"]


def _line(name: str) -> ReceiptLine:
    return ReceiptLine(name, name, 1)


def _print_line(name: str) -> ReceiptLine:
    """A line named by its category is no product: it has no key, so the user picks the food
    each time and no link remembers it."""
    if category := _CATEGORY.fullmatch(name):
        return ReceiptLine(None, category["category"], 1)
    return _line(name)


def _items(
    lines: list[str],
    item: re.Pattern[str],
    total: str,
    line: Callable[[str], ReceiptLine],
) -> ParsedReceipt:
    """The bought items of the lines that `item` reads as a name and an amount. A deposit, a
    discount or empties are no item. A negative line named like an earlier item cancels it:
    EDEKA sells weighed goods as a placeholder such as `FRISCHFLEISCH ERM.`, then takes it back
    and prints the real item. Every amount counts towards the total, so an amount missing from
    it is a line that was not read."""
    printed = [found for found in map(item.fullmatch, lines) if found]
    found: list[ReceiptLine] = []
    for match in printed:
        name, amount = receipt_text(match["name"]), match["amount"]
        if bought(name, amount):
            qty = _units(match)
            found.append(replace(line(name), units=qty, unit_price_cents=unit_cents(amount, qty)))
        elif amount.startswith("-"):
            cancelled = next(
                (i for i in reversed(range(len(found))) if found[i].name == name), None
            )
            if cancelled is not None:
                del found[cancelled]
    short = cents(total) - sum(cents(match["amount"]) for match in printed)
    return ParsedReceipt(found, AmountMissing(short) if short > 0 else None)


def _units(item: re.Match[str]) -> int:
    """The count printed on the line, or else the amount over the price of one when the price
    divides it, or else 1: a misread price gives no count."""
    price = item.groupdict().get("price")
    if price is None:
        return 1
    if item["count"]:
        return units(int(item["count"]))
    each, paid = cents(price), cents(item["amount"])
    return units(paid // each) if each > 0 and paid % each == 0 else 1
