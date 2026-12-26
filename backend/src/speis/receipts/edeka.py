"""EDEKA receipt rules, for the screenshots of a receipt in the EDEKA app and for the printed
receipt, as the text of its eBon PDF or a photo of the paper. Pure: no database, no network."""

import re
from collections.abc import Callable

from msgspec.structs import replace

from speis.receipts.lines import (
    AMOUNT,
    INVOICE,
    TAX_WORD,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    after,
    bought,
    cents,
    counted,
    named,
    receipt_text,
    stated_count,
    stripped,
)
from speis.receipts.verify import checked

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
# A till that prints `*** KASSENBON ***` under the store and lists the items without a tax
# code down to the subtotal, which OCR spells `ZWISCHENSUME`. The deposit return and the amount
# due stand under it: `PFANDRUECK.  1,37`, `ZU ZAHLEN  19,59`.
_KASSENBON_STORE = re.compile(r"EDEKA\b.*")
_KASSENBON = re.compile(r"\W*KASSENBON\W*")
_KASSE = re.compile(r"KASSE\s*\d.*")
_PHOTO_AMOUNT = r"-?\d+[.,]\d\d"
_PHOTO_COUNT = rf"(?P<price>{_PHOTO_AMOUNT})\s*€\s*[xX×]\s*(?P<count>\d*)"  # noqa: RUF001
# OCR may read a stray digit before the tax code: `3,15  7A`.
_PHOTO_TAIL = rf"(?P<amount>{_PHOTO_AMOUNT})\s*\*?(?:\d?[A-Z8]{{1,2}})?"
_PRINT_PHOTO_TOTAL = re.compile(rf"(?i:summe)\s*(?:€\s*)?(?P<amount>{_PHOTO_AMOUNT})")
# OCR can lose the `x` of a count (`6,15 €2  12,30 A`): a count it left bare counts only when
# it times the price makes the amount, and otherwise neither it nor the price is trusted.
_PHOTO_ITEM_COUNT = (
    rf"(?P<price>{_PHOTO_AMOUNT})\s*€\s*(?:[xX×]\s*(?P<count>\d*)|(?P<bare>\d+)(?=\s))?"  # noqa: RUF001
)
_PRINT_PHOTO_ITEM = re.compile(rf"(?:(?P<name>.*?\S)\s*)??(?:{_PHOTO_ITEM_COUNT}\s*)?{_PHOTO_TAIL}")
# A weighed item prints its weight and its price per kilo on a line under its name:
# `0,110 kg x  3,80 €/kg`. On curled paper OCR can put the price per kilo on the name line above
# instead, where it is no part of the name, and leave the weight alone: `0,110 kg x`.
_PER_KILO = rf"{_PHOTO_AMOUNT}\s*€?/(?i:kg)"
_PRINT_PHOTO_WEIGHT = re.compile(
    rf"\d+[.,]\d+\s*(?i:kg)\s*[xX×](?![^\W\d_])(?:\s*{_PER_KILO})?(?:\s+{_PHOTO_TAIL}$)?",  # noqa: RUF001
)
_STRAY_PER_KILO = re.compile(rf"\s+{_PER_KILO}(?=\s|$)")
_PRINT_PHOTO_COUNT = re.compile(rf"(?P<name>.*\S)\s+{_PHOTO_COUNT}")
_PRINT_COUPON = re.compile(r"Coupon\s*:", re.IGNORECASE)
_DETACHED_COUNT = re.compile(r"\s{2,}\d+$")
# Every item prints an amount and a tax code. On a blurry photo OCR can lose the amount's comma
# (`3189 A`, `5278` for `5,27 B`) or break it, in a box or across boxes (`3 18 A`, `3  18  A`,
# `3,`), or read only a piece of it with the tax code (`18 B`, `3, A`), and what is left is no
# name. A year is no amount: `RIESLING 2018`.
_TORN_AMOUNT = re.compile(
    r"\s+(?!(?:19|20)\d\d$)"
    r"(?:\d{1,3}(?:\s+|:)?\d{2}\s*\*?[AB8]W?|\d{2}\s+\*?[AB8]W?|\d+[.,](?:\s*\*?[AB8]W?)?)$"
)
_SUBTOTAL = re.compile(rf"(?i:zwischensum+e)\b\s*(?P<amount>{_PHOTO_AMOUNT})?")
_KASSENBON_ITEM = re.compile(rf"(?:(?P<name>.*?\S)\s+)?(?P<amount>{_PHOTO_AMOUNT})")
# A brand alone on its line, whose product the till wraps onto the next: `SENSODYNE`.
_BRAND = re.compile(r"[^\sa-zäöüß]+")
# Counter goods print as their category, `Beleg Wurst/Schinken BED / PREPACK`, not their name.
_CATEGORY = re.compile(r"(?P<category>BELEG .*?)\s*BED\s*/\s*PREPAC.*")


def parse_edeka(text: str) -> ParsedReceipt:
    """The items between `Einkauf vom …` and the first `Summe`; the app draws junk under it.
    Each item line ends in an amount and `€`, and a line without one, such as the store's
    address, is skipped."""
    lines = after(text, _HEADER)
    end, total = _first_total(lines, _TOTAL)
    return _items(lines[:end], _ITEM, total, _line)


def parse_edeka_photo(text: str) -> ParsedReceipt:
    """The items of screenshots of the app, or of a photo of the paper receipt, by their
    header, or by their layout when the header is painted out or cut off."""
    parsers = (
        parse_edeka,
        _parse_print_photo,
        _app_without_header,
        _print_without_header,
        parse_edeka_kassenbon,
    )
    for parse in parsers:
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


def _parse_print_photo(text: str) -> ParsedReceipt:
    """A photo of the printed receipt: between `EUR` and `Posten:` (or `SUMME` when `EDEKA`
    stands in the head and OCR lost `Posten:`). OCR on tilted paper may read `.` for `,`, `8`
    for `B`, or shift the right-hand amount column up or down a line."""
    all_lines = stripped(text)
    header_at = next((i for i, line in enumerate(all_lines) if _PRINT_HEADER.fullmatch(line)), None)
    if header_at is None:
        raise NotAReceipt
    head = all_lines[:header_at]
    lines = all_lines[header_at + 1 :]
    try:
        end, total = _print_total(lines, _PRINT_PHOTO_TOTAL)
    except NotAReceipt:
        if not any(_KASSENBON_STORE.search(line) for line in head):
            raise
        end, total = _first_total(lines, _PRINT_PHOTO_TOTAL)
    return _photo_print_items(lines[:end], total)


def parse_edeka_kassenbon(text: str) -> ParsedReceipt:
    """The items of a paper `*** KASSENBON ***` between its header and `ZWISCHENSUMME`, checked
    against that subtotal; the deposit return under it is no item. OCR reads the amount column
    apart from the names, so an amount may stand a line below its name, and the subtotal's
    above `ZWISCHENSUMME`: as many amounts as names pair in order, and otherwise each name
    takes the amount on its own line, or none."""
    lines = stripped(text)
    end = next((i for i, line in enumerate(lines) if _SUBTOTAL.fullmatch(line)), None)
    header = [i for i, line in enumerate(lines[:end]) if _KASSENBON.fullmatch(line)]
    if end is None or not header or not any(map(_KASSENBON_STORE.fullmatch, lines[: header[0]])):
        raise NotAReceipt
    start = max(i for i, line in enumerate(lines[:end]) if i in header or _KASSE.fullmatch(line))
    names: list[tuple[str, int | None]] = []
    amounts: list[int] = []
    brand = ""
    for line in lines[start + 1 : end]:
        item = _KASSENBON_ITEM.fullmatch(line)
        name, amount = (item["name"], cents(item["amount"])) if item else (line, None)
        if amount is not None:
            amounts.append(amount)
        if not named(name or ""):
            continue
        if amount is None and _BRAND.fullmatch(name):
            brand = f"{brand} {name}"
            continue
        names.append((receipt_text(f"{brand} {name}"), amount))
        brand = ""
    if brand:
        names.append((receipt_text(brand), None))
    printed = _SUBTOTAL.fullmatch(lines[end])
    subtotal = cents(printed["amount"]) if printed and printed["amount"] else None
    below = [cents(m["amount"]) for m in map(_KASSENBON_ITEM.fullmatch, lines[end + 1 :]) if m]
    if amounts[1:] and subtotal != sum(amounts) and amounts[-1] == sum(amounts[:-1]):
        # OCR shifted the entire amount column up, including the deposit return and change.
        if subtotal is not None:
            below.insert(0, subtotal)
        subtotal = amounts.pop()
    if len(amounts) == len(names):
        names = [(name, amount) for (name, _), amount in zip(names, amounts, strict=True)]
    found = [
        ReceiptLine(name, name, 1).priced(amount)
        for name, amount in names
        if bought(name, str(amount or ""))
    ]
    if not found:
        raise NotAReceipt
    return checked(
        found,
        _amount_due(subtotal, below),
        sum(amounts),
        subtotal=subtotal,
        loose_price=len(amounts) != sum(amount is not None for _, amount in names),
        photo=True,
    )


def _amount_due(subtotal: int | None, below: list[int]) -> int | None:
    """Even when the column slides, the amount due equals subtotal less deposit returns."""
    if subtotal is None:
        return None
    due = subtotal
    for amount in below:
        if due == amount:
            return due
        due -= abs(amount)
    return None


def _app_without_header(text: str) -> ParsedReceipt:
    """The app's screenshots without `Einkauf vom …`: its tight `1,29€` item amounts above the
    first `Summe`, two of them or one with the app's footer under it."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    end, total = _first_total(lines, _TOTAL)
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
    end, total = _print_total(lines, _PRINT_PHOTO_TOTAL)
    parsed = _photo_print_items(lines[:end], total)
    if not parsed.lines:
        raise NotAReceipt
    return parsed


def _first_total(lines: list[str], total_pattern: re.Pattern[str]) -> tuple[int, str]:
    """Where the first total line matching `total_pattern` stands, and its amount."""
    for i, line in enumerate(lines):
        if total := total_pattern.fullmatch(line):
            return i, total["amount"]
    raise NotAReceipt


def _print_total(
    lines: list[str], total_pattern: re.Pattern[str] = _PRINT_TOTAL
) -> tuple[int, str]:
    """Where the paper's `Posten:` count stands, and the amount of the `Summe` under it."""
    end = next((i for i, line in enumerate(lines) if _PRINT_END.fullmatch(line)), None)
    if end is None:
        raise NotAReceipt
    total = next(filter(None, map(total_pattern.fullmatch, lines[end + 1 :])), None)
    if total is None:
        raise NotAReceipt
    return end, total["amount"]


def _photo_print_items(lines: list[str], total: str) -> ParsedReceipt:
    """Items of a paper EDEKA photo. When OCR shifts the amount column up or down a line on
    tilted paper, as many amounts as names pair in order, as `parse_edeka_kassenbon` does."""
    entries: list[tuple[str, str | None, str | None, str]] = []
    amounts: list[str] = []
    loose = False
    for line in lines:
        if weight := _PRINT_PHOTO_WEIGHT.match(line):
            if weight["amount"]:
                amounts.append(weight["amount"])
                loose |= not entries or bool(entries[-1][3])
            continue
        if _PRINT_COUPON.match(line):
            continue
        line = _STRAY_PER_KILO.sub("", line)
        if match := _PRINT_PHOTO_ITEM.fullmatch(line):
            amount = match["amount"]
            amounts.append(amount)
            name, price, count = match["name"], match["price"], match["count"]
            if bare := match["bare"]:
                proven = cents(price) > 0 and counted(price, bare, amount)
                count, price = (bare, price) if proven else (None, None)
            if name and named(name):
                entries.append((receipt_text(name), price, count, amount))
            elif not name and price and entries and entries[-1][1] is None:
                prev_name, _, _, prev_amount = entries[-1]
                entries[-1] = (prev_name, price, count, prev_amount)
                loose |= bool(prev_amount)
            else:
                loose = True
            continue
        if count_only := _PRINT_PHOTO_COUNT.fullmatch(line):
            name = count_only["name"]
            if named(name):
                entries.append((receipt_text(name), count_only["price"], count_only["count"], ""))
            continue
        cleaned = _TORN_AMOUNT.sub("", _DETACHED_COUNT.sub("", line).strip())
        if named(cleaned) and not re.fullmatch(r"[AB]{2,}", cleaned):
            entries.append((receipt_text(cleaned), None, None, ""))
    # A count line whose count times its price makes its amount keeps that amount.
    if len(amounts) == len(entries) and not any(
        counted(price, count, own) and own != amount
        for (_, price, count, own), amount in zip(entries, amounts, strict=True)
    ):
        entries = [
            (name, price, count, amount)
            for (name, price, count, _), amount in zip(entries, amounts, strict=True)
        ]
    return _build_receipt(entries, amounts, total, _print_line, photo=True, loose_price=loose)


def _line(name: str) -> ReceiptLine:
    return ReceiptLine(name, name, 1)


def counter_category(name: str) -> str | None:
    """A counter subtotal has no key because the products can change on each visit."""
    if category := _CATEGORY.fullmatch(name):
        return category["category"]
    return None


def _print_line(name: str) -> ReceiptLine:
    if category := counter_category(name):
        return ReceiptLine(None, category, 1)
    return _line(name)


def _build_receipt(
    entries: list[tuple[str, str | None, str | None, str]],
    amounts: list[str],
    total: str,
    line: Callable[[str], ReceiptLine],
    *,
    photo: bool,
    loose_price: bool = False,
) -> ParsedReceipt:
    """Turn `(name, price, count, amount)` entries into a receipt, cancelling negative lines
    named like an earlier item and reporting any shortfall against `total`."""
    found: list[ReceiptLine] = []
    for name, price, count, amount in entries:
        if bought(name, amount):
            qty = stated_count(amount, price, count, photo=photo)
            found.append(replace(line(name), units=qty or 1).priced(amount))
        elif amount.startswith("-"):
            cancelled = next(
                (i for i in reversed(range(len(found))) if found[i].name == name), None
            )
            if cancelled is not None:
                found.pop(cancelled)
    uncertain = any(not amount and not bought(name, amount) for name, _, _, amount in entries)
    return checked(
        found,
        cents(total),
        sum(map(cents, amounts)),
        uncertain_prices=uncertain,
        loose_price=loose_price,
        photo=photo,
    )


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
    entries = [
        (
            receipt_text(match["name"]),
            match.groupdict().get("price"),
            match.groupdict().get("count"),
            match["amount"],
        )
        for match in printed
    ]
    return _build_receipt(
        entries, [match["amount"] for match in printed], total, line, photo=item is not _PRINT_ITEM
    )
