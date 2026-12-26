"""Aldi receipt rules, for the text OCR reads off a photo, and HOFER's, Aldi Süd's Austrian
chain, whose till prints the same layout. Pure: no database, no network."""

import re
from itertools import takewhile

from speis.receipts.lines import (
    INVOICE,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    after,
    bought,
    cents,
    named,
    receipt_text,
    stated_count,
    stripped,
)
from speis.receipts.verify import checked

# The number, then the name up to the first gap between columns and the price when OCR read
# them. Aldi Süd printed 4- or 5-digit numbers until 2019, which the name always follows. HOFER
# prints an 8-digit number before the deposit it adds under a drink, `80000472 Einweg Pfand`,
# which the till counts among the items and nobody buys.
_ITEM = re.compile(
    r"(?P<number>\d{6}|(?:(?P<deposit>\d{8})|\d{4,5})(?=\s))"
    r"(?:\s+(?P<name>\S+(?: \S+)*)(?P<rest>.*))?"
)
# OCR reads `,` as `.` on some photos (`0.99 A`).
_AMOUNT = re.compile(r"-?\d+[,.]\d\d")
_PRICE = re.compile(r"(?:^|\s)(-?\d{1,7}[,.]\d\d)(-?)(?=\s|[A-E]?$)")
_DETACHED_PRICE = re.compile(r"-?\d{1,7}[,.]\d\d-?\s*[A-E]?")
_NORD_WEIGHT_PRICE = re.compile(r"\d+[,.]\d{3}\s+\d+[,.]\d\d\s+(\d+[,.]\d\d)(?:\s*[CD])?")
_PRICED_ITEM = re.compile(
    rf"(?P<number>\d{{6}})\s+(?P<name>\S+(?: \S+)*)\s+(?P<amount>{_AMOUNT.pattern})(?P<tail>.*)"
)
_TAX_LETTER = re.compile(r"\s+[AB](?:\s|$)")
_HEADER = re.compile(r"ALDI\b.*")
# HOFER's header and its total. Its name alone may be a street's: `Andreas Hofer-Straße`.
_HOFER_HEADER = re.compile(r"HOFER\s+KG\b.*")
_HOFER_TOTAL = re.compile(r"HOFER\s+PREIS\b.*")
# The total, printed letter-spaced as "S u m m e" or as HOFER's "HOFER PREIS", or what follows
# the items when the photo stops above it: the "K-U-N-D-E-N-B-E-L-E-G" banner, which OCR reads
# as "K--" at times, the payment, and the card slip HOFER prints above its total.
_END = re.compile(
    r"(?i:S\s*u\s*m\s*m\s*e)\b.*|HOFER\s+PREIS\b.*|K-U-N.*|K--.*|Bezahlung\b.*"
    r"|(?i:.*\bCardholder\b.*)"
)
_TOTAL = re.compile(
    rf"(?:(?i:S\s*u\s*m\s*m\s*e)|HOFER\s+PREIS)(?:\s+(?:EUR|€))?\s+(?P<amount>{_AMOUNT.pattern})"
)
_SPACED_TOTAL = re.compile(r"S\s+u\s+m\s+m\s+e\b.*|K-U-N.*|K--.*")
_COUNT = re.compile(r"(?P<count>\d+)\s+Artikel\b.*")
# The key of an Aldi line: its article number, which OCR reads more reliably than the name.
_KEY = re.compile(r"ALDI (?P<number>\d{4,6})")
# Aldi Nord until 2020 printed no article numbers, and tax letters C and D.
_NORD_TAXED = re.compile(r".*\s[CD]")
_NORD_PRICED = re.compile(rf"(?P<name>\S+(?: \S+)*)\s+{_AMOUNT.pattern}\s*[CD]")
_PRICED_AB = re.compile(rf".*\s{_AMOUNT.pattern}\s*[AB]")
# The count of the item under it: `12 x  1,09`, whose count OCR may read as letters.
_NORD_EACH = re.compile(
    rf"(?:(?P<count>\d+)\s*|[^\W\d_]{{1,2}}\s+)[xX×]\s*(?P<price>{_AMOUNT.pattern})(?:\s+[CD])?"  # noqa: RUF001
)
# The weight under a weighed item, `kg  EURO/kg  EURO` over `1,422  0,99  1,41`, whose
# heading OCR may split or read as `FURO/kg`. Other stores print the weight on one line,
# `0,512 kg x 3,99 EUR/kg`, and no heading.
_NORD_WEIGHT = re.compile(r"(?i:kg\b.*|.*/kg\b.*)")
_NORD_WEIGHT_HEADING = re.compile(r"(?i:kg\s+\S+/kg\b.*)")
_NORD_CANCEL = re.compile(r".*\sMINUS\b.*")
_COLUMN = re.compile(r"\S+(?: \S+)*")


def article_line(printed: str) -> tuple[str, str]:
    """The key and name of a line as a model reads it, as the parser keys and names it: the
    article number, and the name without the number. A line without a number keeps its name."""
    if item := _ITEM.fullmatch(printed):
        return f"ALDI {item['number']}", receipt_text(item["name"] or item["number"])
    return receipt_text(printed), printed


def readable_name(text: str, name: str | None) -> str | None:
    """What a person can call the receipt line keyed `text`: its printed `name`, else the key,
    which other stores print. An Aldi key is an article number, and so is the name of a line
    whose name OCR lost, so such a line has no name until one is known."""
    if (key := _KEY.fullmatch(text)) is None:
        return name or text
    return None if not name or name in (text, key["number"]) else name


def _body_without_header(text: str) -> list[str]:
    """The lines when the `ALDI` header is missing, in today's layout or Aldi Nord's old one,
    on signs of their own: see `_numbered_start` and `_nord_layout`."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    before_end = list(takewhile(lambda line: not _END.fullmatch(line), lines))
    if (start := _numbered_start(lines, before_end)) is not None:
        return lines[start:]
    if _nord_layout(lines, before_end):
        return lines
    raise NotAReceipt


def _numbered_start(lines: list[str], before_end: list[str]) -> int | None:
    """Where today's items start without the header: at least two priced 6-digit item lines,
    and an Aldi tax letter, item count, letter-spaced total, or banner."""
    priced = [
        match
        for line in before_end
        if (match := _PRICED_ITEM.fullmatch(line)) and named(match["name"])
    ]
    has_sign = (
        any(_TAX_LETTER.match(match["tail"]) for match in priced)
        or any(_COUNT.fullmatch(line) for line in lines)
        or any(_SPACED_TOTAL.fullmatch(line) for line in lines)
    )
    if len(priced) < 2 or not has_sign:
        return None
    return next(
        i
        for i, line in enumerate(lines)
        if (match := _ITEM.fullmatch(line)) and match["name"] and named(match["name"])
    )


def _nord_layout(lines: list[str], before_end: list[str]) -> bool:
    """Aldi Nord's old layout without the header: at least three priced item lines with tax
    letter C or D, more than with A or B, which every other store prints, and Aldi Nord's
    weight heading `kg  EURO/kg  EURO`, its letter-spaced total, or its banner."""
    taxed = sum(
        bool((match := _NORD_PRICED.fullmatch(line)) and named(match["name"]))
        for line in before_end
    )
    other_letters = sum(bool(_PRICED_AB.fullmatch(line)) for line in before_end)
    has_sign = any(_NORD_WEIGHT_HEADING.fullmatch(line) for line in before_end) or any(
        _SPACED_TOTAL.fullmatch(line) for line in lines
    )
    return taxed >= 3 and taxed > other_letters and has_sign


def _item(line: str) -> re.Match[str] | None:
    """The numbered item on `line`. A number of other than 6 digits needs a price after it, as
    a postal code `12345 Musterstadt` in the header has a number and a name too. OCR may set the
    price apart from the name or not: `80000472 Einweg Pfand 0,25 C`."""
    item = _ITEM.fullmatch(line)
    if item and _NORD_EACH.fullmatch(line):
        return None
    if item and len(item["number"]) != 6 and not _AMOUNT.search(line, item.end("number")):
        return None
    return item


def parse_aldi(text: str) -> ParsedReceipt:
    """The items after the `ALDI` header, or from the first 6-digit item line when the header
    is gone, see `_numbered_items`. Without any article number, see `_nord_items`."""
    try:
        body_lines = after(text, _HEADER)
    except NotAReceipt:
        body_lines = _body_without_header(text)
    body_lines = list(takewhile(lambda line: not _END.fullmatch(line), body_lines))
    if not any(map(_item, body_lines)):
        return _nord_items(text, body_lines)
    return _numbered_items(text, body_lines)


def parse_hofer(text: str) -> ParsedReceipt:
    """A receipt with HOFER's header `HOFER KG` above its items, or its total `HOFER PREIS`
    when the photo starts below the header, read as Aldi's numbered items."""
    if INVOICE.search(text):
        raise NotAReceipt
    lines = stripped(text)
    first_item = next((i for i, line in enumerate(lines) if _item(line)), len(lines))
    header = next((i for i, line in enumerate(lines) if _HOFER_HEADER.fullmatch(line)), None)
    if header is not None and header < first_item:
        body_lines = lines[header + 1 :]
    elif any(map(_HOFER_TOTAL.fullmatch, lines)):
        body_lines = lines
    else:
        raise NotAReceipt
    return _numbered_items(text, list(takewhile(lambda line: not _END.fullmatch(line), body_lines)))


def _numbered_items(text: str, body_lines: list[str]) -> ParsedReceipt:
    """One item for every numbered line up to the total, the banner or the payment under them,
    or the end of the photo, keyed by article number. A line whose price or name OCR could not
    read is still an item, named by its number when the name is lost. `missing` counts the
    `35 Artikel` under the total that no line was read for, even if OCR lost their prices."""
    items: list[ReceiptLine] = []
    observed = read = 0
    uncertain = False
    for i, line in enumerate(body_lines):
        item = _item(line)
        if item is None and not line.lstrip("*").upper().startswith(("PFAND", "LEERG", "RABATT")):
            continue
        amount = _price(line)
        if not amount and i + 1 < len(body_lines) and _DETACHED_PRICE.fullmatch(body_lines[i + 1]):
            amount = _price(body_lines[i + 1])
        observed += cents(amount) if amount else 0
        if item is not None:
            read += 1
            name = receipt_text(item["name"] or item["number"])
            if amount and (price := _PRICE.search(name)):
                name = name[: price.start()].strip() or item["number"]
            key = f"ALDI {item['number']}"
            if amount.startswith("-"):
                for i in reversed(range(len(items))):
                    if items[i].text == key:
                        items.pop(i)
                        break
            elif not item["deposit"] and bought(name.lstrip("*"), amount):
                items.append(ReceiptLine(key, name, 1).priced(amount))
                continue
        if not amount:
            uncertain = True
    return _checked(text, items, observed, read, uncertain)


def _price(line: str) -> str:
    price = _PRICE.search(line)
    if not price:
        return ""
    return "-" + price[1].lstrip("-") if price[2] else price[1]


def _checked(
    text: str, items: list[ReceiptLine], observed: int, read: int, uncertain: bool
) -> ParsedReceipt:
    lines = stripped(text)
    count = next((int(m["count"]) for m in map(_COUNT.fullmatch, lines) if m), None)
    found = next(filter(None, map(_TOTAL.fullmatch, lines)), None)
    return checked(
        items,
        cents(found["amount"]) if found else None,
        observed,
        photo=True,
        printed_count=count,
        read_count=read,
        uncertain_prices=uncertain,
    )


def _nord_items(text: str, lines: list[str]) -> ParsedReceipt:
    """Aldi Nord's items until 2020, keyed by name, from the first line with tax letter C or D
    or a count: `MANDARINEN  1,45  C`. The count line `12 x  1,09` stands above its item, the
    weight under a weighed item, which is 1. A line whose price OCR lost is still an item. A
    `MINUS` line takes back the item above with its name."""
    start = next(
        (
            i
            for i, line in enumerate(lines)
            if _NORD_TAXED.fullmatch(line) or _NORD_EACH.fullmatch(line)
        ),
        len(lines),
    )
    items: list[ReceiptLine] = []
    each: re.Match[str] | None = None
    observed = 0
    uncertain = False
    detached = ""
    for line in lines[start:]:
        if count_line := _NORD_EACH.fullmatch(line):
            each = count_line
            continue
        if weight := _NORD_WEIGHT_PRICE.fullmatch(line):
            if items and items[-1].amount_cents is None:
                items[-1] = items[-1].priced(weight[1])
                observed += cents(weight[1])
            continue
        if _NORD_WEIGHT.fullmatch(line):
            continue
        price = _PRICE.search(line)
        label = line[: price.start()].strip() if price else line
        name = receipt_text(column[0]) if (column := _COLUMN.match(label)) else ""
        if not named(name):
            detached = _price(line)
            continue
        amount = _price(line) or detached
        detached = ""
        if _NORD_CANCEL.fullmatch(line):
            taken_back = [i for i, item in enumerate(items) if item.name == name]
            if taken_back:
                observed -= items.pop(taken_back[-1]).amount_cents or 0
        else:
            observed += cents(amount) if amount else 0
            if bought(name.lstrip("*"), amount):
                items.append(ReceiptLine(name, name, _nord_units(each, amount)).priced(amount))
            elif not amount:
                uncertain = True
        each = None
    return _checked(text, items, observed, sum(item.units for item in items), uncertain)


def _nord_units(each: re.Match[str] | None, amount: str) -> int:
    """The units of an item under the count line `each`: its count, or the item's amount over
    the price of one when OCR lost the count. 1 without a count line."""
    if each is None:
        return 1
    return stated_count(amount, each["price"], each["count"]) or 1
