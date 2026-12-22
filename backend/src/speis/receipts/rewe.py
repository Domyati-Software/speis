"""REWE receipt rules, for the text of an eBon PDF and of a photo, and for Nahkauf, whose tills
print REWE's receipts. Pure: no database, no network."""

import re
from collections.abc import Callable
from itertools import takewhile
from typing import NamedTuple

from msgspec.structs import replace

from speis.receipts.lines import (
    AMOUNT,
    INVOICE,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    body,
    bought,
    cents,
    named,
    receipt_text,
    stripped,
    unit_cents,
    units,
)
from speis.receipts.verify import amount_missing

_HEADER = re.compile("EUR")
_ITEM = re.compile(rf"(?P<text>.*\S)\s+(?P<amount>{AMOUNT})\s+[A-Z](?:\s+\*)?")
# The first column of a photo's line: the text up to the first gap between boxes.
_COLUMN = re.compile(r"\S+(?: \S+)*")
_TAX_COLUMN = re.compile(r"[AB]{2,}")
# OCR puts words of about one height on one line. The `EUR` over the prices stands between the
# last line of the store's head, REWE's `UID Nr.` or Nahkauf's `Steuernummer`, and the first
# item, so on a flat photo it can join either.
_JOINED = re.compile(r"(?P<line>.*\S)\s+EUR")
_HEAD_END = re.compile(r"UID\b|Steuernu|\**\s*B\s*O\s*N\s*K\s*O\s*P\s*I\s*E\b", re.IGNORECASE)
_AMOUNT = re.compile(AMOUNT)
_WEIGHT = re.compile(
    r"(?:\d+\s*[.,]\s*\d+\s*kg\b(?:\s*$|\s*[x\u00d7(]|\s+\d)|Handeingabe\b)",
    re.IGNORECASE,
)
# Signs that identify a REWE photo when the header and store name are painted out.
_PAYMENT = re.compile(rf"\bGeg\.?\s+\S+.*?(?:\bEUR\b|{AMOUNT})")
_CARD = re.compile(r"\b(?:Mastercard|VISA|Girocard)\b", re.IGNORECASE)
_REWE_PRICE = re.compile(rf"{AMOUNT}\s+[AB](?:\s*\*)?$")
_SUMME = r"(?:SUMME|[UI]MME(?=\s+EUR\b))"
_SUMME_EUR = re.compile(rf"\b{_SUMME}\s+EUR\b(?P<amount>\s+{AMOUNT})?")
_POSTEN = re.compile(r"\bPosten:\s*\d+")
_OTHER_STORE = re.compile(
    r"\b(?:EDEKA|E-?\s*CENTER|PATSCHULL|PENNY|[NH]AHKAU[FE]|KAUFLAND|LIDL|ALDI|DM-DROGERIE)\b",
    re.IGNORECASE,
)
# REWE Lieferservice PDF invoices (`Rechnung`) print a tabular layout instead of the till eBon.
_DELIVERY_STORE = re.compile(r"\bREWE\s+Markt\b|\brewe\.de\b", re.IGNORECASE)
_DELIVERY_HEADER = re.compile(r"Produkt\s+Menge\s+MwSt\.\s+Einzelpreis\s+Gesamt")
_DELIVERY_FOOTER = re.compile(r"REWE\s+Markt\s+GmbH|Seite\s+\d+\s+von\s+\d+")
_DELIVERY_TOTAL = re.compile(rf"Gesamtsumme\s+(?P<amount>{AMOUNT})\s*€")
_DELIVERY_ITEM = re.compile(
    rf"(?P<text>.*\S)\s+(?P<quantity>-?\d+(?:[.,]\d+)?)\s+[A-Z](?:/[A-Z])?\s+"
    rf"{AMOUNT}\s*€\s+(?P<amount>{AMOUNT})\s*€"
)
_DELIVERY_FEES = ("LIEFERGEBÜHR", "MINDESTBESTELLWERT", "SERVICEGEBÜHR")


class _Rules(NamedTuple):
    """How a kind of REWE text names the store above the `EUR` header, prints a count line
    such as `2 Stk x 1,89`, ends its items, and prints an item: its name and amount, or None.
    A `sign` anywhere in the text names the store too, when the head does not."""

    store: re.Pattern[str]
    quantity: re.Pattern[str]
    total: re.Pattern[str]
    item: Callable[[str], tuple[str, str] | None]
    sign: re.Pattern[str] | None = None


def _spaced(name: str) -> re.Pattern[str]:
    """The name in any case, letter-spaced or not: `REWE`, `Rewe`, `R E W E`."""
    return re.compile(rf"\b{' {0,2}'.join(name)}\b", re.IGNORECASE)


def _pdf_item(line: str) -> tuple[str, str] | None:
    item = _ITEM.fullmatch(line)
    return (item["text"], item["amount"]) if item else None


def _photo_item(line: str) -> tuple[str, str] | None:
    """No amount, so `bought` drops deposits and empties by name. A first column that is only
    `EUR` is the currency of the total, which OCR may put on a line of its own. Weight lines
    (`1,614 kg x 1,29 EUR/kg`, `0,850 kg`, `Handeingabe E-Bon`) are no items either."""
    if _WEIGHT.match(line):
        return None
    column = _COLUMN.match(line)
    if (
        column is None
        or _HEADER.fullmatch(column[0])
        or _TAX_COLUMN.fullmatch(column[0])
        or not named(column[0])
    ):
        return None
    return column[0], ""


# A PDF's text is exact: each item line ends in its amount and tax letter, so a divider or a
# page footer is no item. Some markets print no name above the items, but REWE's till prints its
# serial number under the total on every eBon, `Seriennnummer Kasse: REWE:` and hex pairs. It
# names the till's maker, not the market, so no other store's eBon prints it.
_PDF = _Rules(
    store=_spaced("REWE"),
    quantity=re.compile(rf"(?P<units>\d+)\s+Stk\s+x\s+{AMOUNT}"),
    total=re.compile(rf"SUMME\s+EUR\s+{AMOUNT}"),
    item=_pdf_item,
    sign=re.compile(r"\bKasse:\s*REWE:"),
)
# Nahkauf prints REWE's eBon on REWE's till, so `PARSERS` tries it first. It names itself above
# the items or by its website under the total.
_NAHKAUF = _PDF._replace(
    store=_spaced("NAHKAUF"), sign=re.compile(r"\bwww\.nahkauf\.de\b", re.IGNORECASE)
)
# The paper curls, so OCR reads prices a line off or as junk, the `x` of `2 Stk x` as a
# multiplication sign, the gap before it as `_`, and `REWE` as `RENE` at times. An item is the
# first column of any line with two letters.
_PHOTO = _Rules(
    store=re.compile(r"\bRE[WN]E\b"),
    quantity=re.compile(r"(?P<units>\d+)\s*Stk(?![^\W_]).*"),
    total=re.compile(rf"{_SUMME}\b.*"),
    item=_photo_item,
)
_NAHKAUF_PHOTO = re.compile(
    rf"\b[NH] {{0,2}}{' {0,2}'.join('AHKAU')} {{0,2}}[FE]\b|nahkauf\.de",
    re.IGNORECASE,
)


def has_rewe_header(text: str) -> bool:
    """True when `text` names REWE directly rather than matching only its till or invoice layout."""
    return bool(_PHOTO.store.search(text) or _DELIVERY_STORE.search(text))


def parse_rewe(text: str) -> ParsedReceipt:
    """The items of a REWE eBon PDF or a REWE Lieferservice invoice PDF."""
    try:
        return _parse(text, _PDF)
    except NotAReceipt:
        return _parse_delivery(text, require_header=True)


def parse_nahkauf(text: str) -> ParsedReceipt:
    """The items of a Nahkauf eBon PDF."""
    return _parse(text, _NAHKAUF)


def parse_rewe_photo(text: str) -> ParsedReceipt:
    """The items of a photo of a paper receipt. Its prices play no part. Without a `REWE`
    header, REWE's till layout (`Geg.` payment, `Stk` counts, or `A`/`B` tax letters with
    `SUMME EUR`) still identifies it."""
    text = _header_apart(text)
    try:
        return _parse(text, _PHOTO)
    except NotAReceipt:
        try:
            return _parse_photo_without_name(text)
        except NotAReceipt:
            return _parse_delivery(text, require_header=False)


def parse_nahkauf_photo(text: str) -> ParsedReceipt:
    """The items of a photo of a Nahkauf receipt: REWE's till layout under Nahkauf's name, or
    its website under the total. OCR may lose the `EUR` header, so the items start after it or
    after the `Steuernummer` line."""
    text = _header_apart(text)
    if not _NAHKAUF_PHOTO.search(text):
        raise NotAReceipt
    return ParsedReceipt(_photo_body(stripped(text))[0])


def _header_apart(text: str) -> str:
    """The text with an `EUR` header that OCR joined to the line above or below it on a line of
    its own: under the last line of the head, or else over the first item."""
    lines = text.splitlines()
    priced = 0
    for i, line in enumerate(map(str.strip, lines)):
        if _HEADER.fullmatch(line) or _PHOTO.total.fullmatch(line):
            break
        if (joined := _JOINED.fullmatch(line)) and not _AMOUNT.search(joined["line"]):
            other = joined["line"]
            is_head = bool(_HEAD_END.match(other)) or sum(map(str.islower, other)) > sum(
                map(str.isupper, other)
            )
            lines[i : i + 1] = [other, "EUR"] if is_head else ["EUR", other]
            return "\n".join(lines)
        if _AMOUNT.search(line):
            priced += 1
            if priced > 1:
                break
    return text


def _items_of(lines: list[str], rules: _Rules) -> list[ReceiptLine]:
    items: list[ReceiptLine] = []
    amounts: list[str] = []
    last: int | None = None
    for line in lines:
        if count := rules.quantity.fullmatch(line):
            if last is not None:
                qty = units(int(count["units"]))
                items[last] = replace(
                    items[last], units=qty, unit_price_cents=unit_cents(amounts[last], qty)
                )
            continue
        if (found := rules.item(line)) is None:
            continue
        name = receipt_text(found[0])
        if not bought(name, found[1]):
            last = None
            continue
        items.append(ReceiptLine(name, name, 1, unit_cents(found[1], 1)))
        amounts.append(found[1])
        last = len(items) - 1
    return items


def _parse_photo_without_name(text: str) -> ParsedReceipt:
    """The items of a photo whose `REWE` is painted out, as `_photo_body` finds them. Other
    stores print `SUMME` too, so it takes a sign of REWE's till under the items and refuses a line
    that names another store."""
    lines = stripped(text)
    items, body_lines, end = _photo_body(lines)
    if (
        INVOICE.search(text)
        or _POSTEN.search(text)
        or any(_OTHER_STORE.search(line) for line in lines if not _AMOUNT.search(line))
    ):
        raise NotAReceipt
    footer = lines[end + 1 :]
    has_payment = any(_PAYMENT.match(line) for line in footer) or (
        any(_CARD.search(line) for line in footer)
        and any(_REWE_PRICE.search(line) for line in body_lines)
        and bool((summe := _SUMME_EUR.search(lines[end])) and summe["amount"])
    )
    has_stk = any(_PHOTO.quantity.fullmatch(line) for line in body_lines) and (
        bool(_SUMME_EUR.search(lines[end])) or any(_HEADER.fullmatch(line) for line in footer[:2])
    )
    has_taxed_total = (
        len(items) >= 2
        and sum(bool(_REWE_PRICE.search(line)) for line in body_lines) >= 2
        and bool((summe := _SUMME_EUR.search(lines[end])) and summe["amount"])
    )
    if not (has_payment or has_stk or has_taxed_total):
        raise NotAReceipt
    return ParsedReceipt(items)


def _photo_body(lines: list[str]) -> tuple[list[ReceiptLine], list[str], int]:
    """The items of a photo after the `EUR` header, or the last head line, or from the top, up to
    the total; with the lines they stand on and the total's index."""
    end = next((i for i, line in enumerate(lines) if _PHOTO.total.fullmatch(line)), None)
    if end is None:
        raise NotAReceipt
    start = next((i for i, line in enumerate(lines[:end]) if _HEADER.fullmatch(line)), None)
    if start is None:
        start = max((i for i, line in enumerate(lines[:end]) if _HEAD_END.match(line)), default=-1)
    body_lines = lines[start + 1 : end]
    items = _items_of(body_lines, _PHOTO)
    if not items:
        raise NotAReceipt
    return items, body_lines, end


def _parse(text: str, rules: _Rules) -> ParsedReceipt:
    """The bought items between the `EUR` header and the total, when a line above the header or
    the store's sign names the store: other stores print the same `EUR` and `SUMME`. A count line
    sets the units of the item line above it, across lines that are neither, such as a page
    break or a weight."""
    head = takewhile(lambda line: not _HEADER.fullmatch(line.strip()), text.splitlines())
    if not any(map(rules.store.search, head)) and not (rules.sign and rules.sign.search(text)):
        raise NotAReceipt
    return ParsedReceipt(_items_of(body(text, _HEADER, rules.total), rules))


def _parse_delivery(text: str, *, require_header: bool) -> ParsedReceipt:
    """The bought items of a REWE Lieferservice invoice PDF or screenshot between the product
    table header and `Gesamtsumme`. Photos may crop the header, store name, and total; without a
    store name or table header they need at least two tabular item rows. Deposits, empties returns,
    deposit bags, and delivery fees count towards the printed total but are not bought."""
    lines = stripped(text)
    has_store = bool(_DELIVERY_STORE.search(text))
    if require_header and not has_store:
        raise NotAReceipt
    if not has_store and any(
        _OTHER_STORE.search(line) for line in lines if not _AMOUNT.search(line)
    ):
        raise NotAReceipt
    total_match = next(
        ((i, match) for i, line in enumerate(lines) if (match := _DELIVERY_TOTAL.fullmatch(line))),
        None,
    )
    if total_match is None and require_header:
        raise NotAReceipt
    before_total = lines[: total_match[0]] if total_match is not None else lines
    first_item = next(
        (i for i, line in enumerate(before_total) if _DELIVERY_ITEM.fullmatch(line)), None
    )
    if first_item is None:
        raise NotAReceipt
    header = next(
        (i for i, line in enumerate(before_total[:first_item]) if _DELIVERY_HEADER.fullmatch(line)),
        None,
    )
    if header is None and require_header:
        raise NotAReceipt
    body_lines = before_total[header + 1 if header is not None else first_item :]

    items: list[ReceiptLine] = []
    observed = 0
    name: list[str] = []
    between_pages = False
    for line in body_lines:
        if _DELIVERY_HEADER.fullmatch(line):
            between_pages = False
            name = []
            continue
        if between_pages or _DELIVERY_FOOTER.match(line):
            between_pages = True
            name = []
            continue
        if item := _DELIVERY_ITEM.fullmatch(line):
            observed += cents(item["amount"])
            printed = " ".join(" ".join([*name, item["text"]]).split())
            name = []
            key = receipt_text(printed)
            quantity = item["quantity"]
            if (
                not quantity.startswith("-")
                and not key.startswith(_DELIVERY_FEES)
                and bought(key, item["amount"])
            ):
                qty = units(int(quantity)) if quantity.isdigit() else 1
                items.append(ReceiptLine(key, printed, qty, unit_cents(item["amount"], qty)))
        elif line:
            name.append(line)
    if not items or (not has_store and header is None and len(items) < 2):
        raise NotAReceipt
    if total_match is None:
        return ParsedReceipt(items)
    return ParsedReceipt(items, amount_missing(cents(total_match[1]["amount"]), observed))
