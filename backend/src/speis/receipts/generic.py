"""Receipt rules for a store without rules of its own. Pure: no database, no network."""

import re
from itertools import accumulate
from typing import NamedTuple

from msgspec.structs import replace

from speis.barcodes.rules import is_valid_barcode
from speis.receipts.lines import (
    INVOICE,
    TAX_WORD,
    AmountMissing,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    bought,
    named,
    receipt_text,
    stripped,
    units,
)

_TIMES = r"[xX*×]"  # noqa: RUF001
_EURO = r"(?:€|EUR\b)"
_NUMBER = r"\d+[.,]\d\d(?!\d)"
_MONEY = rf"(?:-\s*{_EURO}\s*|{_EURO}\s*-?\s*){_NUMBER}|-?{_NUMBER}\s*{_EURO}"
# One small OCR token (the photo corpus includes "A  ctrl") and/or punctuation.
# Keep digits out: a quantity or a second price is a column, never trailing noise.
_NOISE = r"(?:\s+[A-Za-z]{1,4})?(?:\s*[.,*:|]{1,3})?"
_TOTAL = re.compile(
    rf"(?i:(?P<sub>zwischen)?summe|endsumme|gesamt\w*|total|zu\s+zahlen)\b"
    rf"[^\d-]*?(?P<amount>{_MONEY}|-?{_NUMBER}){_NOISE}"
)
_DISCOUNT = re.compile(r"(?i)(?<![^\W\d_])(?:coupon|rabatt|discount|gutschein)")
_INLINE_DISCOUNT = re.compile(r"\b(?:coupon|rabatt|discount|gutschein)\b", re.I)
_PERCENT_DISCOUNT = re.compile(r"^(\d{1,2})\s*%\s+ausverkauf\b", re.I)
_BARCODE = re.compile(r"(\d{13})\s*(?=\D)")
_TAX_COLUMN = re.compile(r" {2,}[A-D]$")
# The last letter can share an OCR box with a pack size ("1,5L C"). Elsewhere
# keep a single space as part of the name ("Vitamin C").
_TAX_SUFFIX = re.compile(r"( |\d\s*(?i:kg|g|ml|cl|l)) [A-D]$")


class _Rules(NamedTuple):
    """How a receipt prints its lines, for one decimal mark: `1,29` in German, `1.29` in
    English."""

    item: re.Pattern[str]
    count_line: re.Pattern[str]


def _rules(point: str) -> _Rules:
    """The rules for amounts with this decimal mark. An amount is never the end of a number
    with thousands, `2.800,00` or `2,800.00`: a receipt prints none."""
    amount = rf"(?<![\d.,])(?:{_MONEY}|-?\d+{point}\d\d(?!\d))"
    # A count as stores print it: `2 x 1,29`, `2 * 1,29`, `2 Stk x 1,29` or `1,29 € x 2`,
    # where OCR may lose the count.
    count = (
        rf"(?P<count>\d+)\s*(?:Stk|St)?\.?\s*{_TIMES}\s*(?P<price>{amount})"
        rf"|(?P<price2>{amount})\s*{_TIMES}\s*(?P<count2>\d*)"
    )
    # A weight, `0,952 kg` or `1,614 kg x 1,29 EUR/kg`, which is one unit. Austrian tills
    # mark a net weight: `0,158 kg(N)`.
    weight = rf"\d+{point}\d{{3}}\s*kg(?:\(N\))?(?:\s*{_TIMES}\s*{amount}/kg)?"
    # The amount closes the line, with the currency and a tax code such as `A`, `B *`, `*B`
    # or a digit as dm's `1` or `1,89€4`. A long name may run into it: `BED/PREPAC24,16 W`.
    # Do not let the name absorb a separate unit-price column. A deposit label
    # legitimately includes its denomination ("Pfand 0,25" or "Pfand 1x0,25"), even before
    # a price.
    price_token = rf"(?<![\d.,])(?<!\d[xX])(?:{_MONEY}|-?{_NUMBER})(?=[AB]?[.,*:|]?(?:\s|$))"
    name = rf"(?P<name>(?:(?i:pfand)\s+{_NUMBER})?(?:(?!{price_token}).)*?)"
    item = (
        rf"{name}(?:(?:^|\s+)(?:{count}|{weight}))?\s*(?P<amount>{amount})"
        rf"(?:\s*\*?[A-Z]{{1,2}}|(?:\s+|\s*[*-]|(?<=€))\d)?{_NOISE}"
    )
    return _Rules(re.compile(item), re.compile(count))


# The German mark first: on a German receipt `0.33` is a size, as in `SPEZI 0.33L`.
# Try either mark last for OCR photos where a single comma read as a dot.
_RULE_SETS = (_rules(","), _rules(r"\."), _rules(r"[.,]"))
_CURRENCY = re.compile(r"\bEUR\b|€")
# An invoice or an order adds its tax above the total, where a till prints it under, or gives
# each row a column of its rate: `Mutti Passata 7% 1  3.19  3.19`.
_TAX = re.compile(rf"{TAX_WORD.pattern}|(?:[A-Z]\s*)?\d{{1,2}}\s*%\s*:|.*\d\s?%\s+\d")


class _Line(NamedTuple):
    """A line as these rules read it. An item has an amount in cents, and a name unless it is
    on the line above. A count line has a count and the price of one but no amount. Any other
    line has neither, and its text may be the name of the item under it."""

    name: str | None = None
    cents: int | None = None
    times: int | None = None
    price: int | None = None
    tax: bool = False


def parse_generic(text: str) -> ParsedReceipt:
    """The bought items of a receipt from any store. At least two prices must add to its
    first total, or to a subtotal whose discounts bring it to that total. A tax table or
    invoice number above the total marks an invoice."""
    if not _CURRENCY.search(text) or INVOICE.search(text):
        raise NotAReceipt
    texts = stripped(text)
    subtotal: tuple[int, int] | None = None
    for end, total in enumerate(map(_TOTAL.fullmatch, texts)):
        if total is None:
            continue
        amount = _cents(total["amount"])
        if total["sub"]:
            subtotal = end, amount
        else:
            break
    else:
        raise NotAReceipt
    for rules in _RULE_SETS:
        lines = [_read(line, rules) for line in texts[:end]]
        if (receipt := _paid_items(lines, amount, subtotal)) and receipt.lines:
            return receipt
    raise NotAReceipt


def _paid_items(
    lines: list[_Line], total: int, subtotal: tuple[int, int] | None
) -> ParsedReceipt | None:
    """The items whose prices add up to the total. A till may print a coupon or discount
    between the subtotal and the total without its minus, so when every positive line there
    names one, they come off the subtotal, which the items must then add up to."""
    if subtotal is not None:
        end, amount = subtotal
        after = lines[end + 1 :]
        positive = [line for line in after if (line.cents or 0) > 0]
        if positive and all(_DISCOUNT.search(line.name or "") for line in positive):
            start = _start(lines[:end], amount)
            if (
                start is None
                or any(line.tax for line in after)
                or amount - sum(abs(line.cents or 0) for line in after) != total
            ):
                return None
            return _checked_items(
                lines[:end] + [line for line in after if (line.cents or 0) < 0], start
            )
    start = _start(lines, total)
    if discounted := _negate_inline_discounts(lines):
        alt = _start(discounted, total)
        if (
            alt is not None
            and (start is None or alt < start)
            and (receipt := _checked_items(discounted, alt))
            and receipt.lines
        ):
            return receipt
    return None if start is None else _checked_items(lines, start)


def _negate_inline_discounts(lines: list[_Line]) -> list[_Line] | None:
    """Flip positive inline discount lines whose minus sign was omitted or lost in OCR."""
    changed = False
    out: list[_Line] = []
    prev_positive = 0
    for line in lines:
        if line.cents and line.cents > 0 and not line.tax and line.name:
            if _INLINE_DISCOUNT.search(line.name) or (
                prev_positive
                and (pct := _PERCENT_DISCOUNT.match(line.name))
                and (rate := int(pct[1])) > 0
                and abs(line.cents - round(prev_positive * rate / 100)) <= 1
            ):
                out.append(line._replace(cents=-line.cents))
                changed = True
                continue
            prev_positive = line.cents
        out.append(line)
    return out if changed else None


def _checked_items(lines: list[_Line], start: int) -> ParsedReceipt | None:
    if any(line.tax for line in lines[start:]):
        return None
    first = start - 1 if start > 0 and lines[start - 1].cents is None else start
    return _items(lines[first:])


def _read(line: str, rules: _Rules) -> _Line:
    if _TOTAL.fullmatch(line):
        return _Line()
    if found := rules.count_line.fullmatch(line):
        count, price = _count(found)
        return _Line(times=count, price=price) if count else _Line()
    if found := rules.item.fullmatch(line):
        name = _name(found["name"])
        amount = _cents(found["amount"])
        count, price = _count(found)
        if count is None and price and amount > 0 and amount % price == 0:
            count = amount // price
        return _Line(name, amount, count, tax=bool(_TAX.match(found["name"])))
    return _Line(name=_name(line))


def _cents(amount: str) -> int:
    """`-1,29` or `-€1.29` as -129."""
    return int(re.sub(r"EUR|[.,€\s]", "", amount))


def _name(text: str) -> str | None:
    """The text as a name, or None for a divider or a stray mark."""
    if (barcode := _BARCODE.match(text)) and is_valid_barcode(barcode[1]):
        text = text[barcode.end() :]
    return text if named(text) else None


def _count(found: re.Match[str]) -> tuple[int | None, int | None]:
    """The printed count, and the price of one."""
    count, price = found["count"] or found["count2"], found["price"] or found["price2"]
    return (int(count) if count else None), (_cents(price) if price else None)


def _start(lines: list[_Line], total: int) -> int | None:
    """The first of the lines from which the amounts to the end add up to the total, when that
    takes two of them or more."""
    priced = [i for i, line in enumerate(lines) if line.cents is not None]
    sums = accumulate(lines[i].cents or 0 for i in reversed(priced))
    taken = max((n for n, cut in enumerate(sums, 1) if cut == total and n >= 2), default=None)
    return None if taken is None else priced[-taken]


def _items(lines: list[_Line]) -> ParsedReceipt:
    """The bought items of the lines. A line without a name takes the text above it, and one
    with neither, as when OCR lost the name, is missing. A count line belongs to the item whose
    amount it gives, above it or under it. A negative line named like an earlier item takes it
    back, as a till does with a wrong scan."""
    tax_column = (
        sum(1 for line in lines if line.cents is not None and _TAX_COLUMN.search(line.name or ""))
        >= 2
    )
    items: list[ReceiptLine] = []
    unnamed = 0
    above: str | None = None
    counted: _Line | None = None
    last: tuple[int, int] | None = None
    for line in lines:
        if line.cents is None and line.times is not None and line.price is not None:
            if last is not None and last[1] == line.times * line.price:
                items[last[0]] = replace(items[last[0]], units=units(line.times))
                counted = None
            else:
                counted = line
            last = None
            continue
        if line.cents is None:
            above = line.name
            continue
        label = line.name or above or ""
        if tax_column and line.name:
            label = _TAX_SUFFIX.sub(r"\1", label)
        name = receipt_text(label)
        count = line.times
        if count is None and counted is not None and counted.times is not None:
            count = counted.times if counted.times * (counted.price or 0) == line.cents else None
        above = counted = last = None
        if line.cents < 0:
            taken = next((i for i in reversed(range(len(items))) if items[i].name == name), None)
            if taken is not None:
                del items[taken]
        elif not name:
            unnamed += line.cents
        elif bought(name, ""):
            items.append(ReceiptLine(name, name, units(count or 1)))
            last = (len(items) - 1, line.cents)
    return ParsedReceipt(items, AmountMissing(unnamed) if unnamed else None)
