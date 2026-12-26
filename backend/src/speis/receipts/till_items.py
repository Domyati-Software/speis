"""Assemble classified till lines into items whose amounts reconcile with a printed total.
Pure: no database, no network, no food catalog, no store names."""

import re
from itertools import accumulate
from typing import NamedTuple

from msgspec import UNSET
from msgspec.structs import replace

from speis.receipts.lines import (
    AmountMissing,
    ParsedReceipt,
    ReceiptLine,
    bought,
    most_alike,
    receipt_text,
    unit_cents_from_total,
    units,
)
from speis.receipts.till_lines import LineNode, is_currency_header, lead_count, strip_barcode

_TAX_COLUMN = re.compile(r" {2,}[A-D]$")
# Three decimals at the end of a name that end a common volume in a `1` are that volume in `l`. A
# weight ends in its `kg` instead.
_MISREAD_LITRES = re.compile(r"(?<= )(0[.,](?:25|33|75))1$")
_TAX_SUFFIX = re.compile(r"( |\d\s*(?i:kg|g|ml|cl|l)) [A-D]$")


class ReceiptSchema(NamedTuple):
    has_currency_header: bool
    has_tax_column: bool
    payment_amounts: tuple[int, ...]
    has_vat_summary_after_total: bool


def build_schema(nodes: list[LineNode], end_idx: int) -> ReceiptSchema:
    """Summarize structural cues around the candidate body ending at `end_idx`."""
    body = nodes[:end_idx]
    after = nodes[end_idx + 1 :]
    has_currency_header = any(is_currency_header(node) for node in body)
    has_tax_column = (
        sum(
            1
            for node in body
            if node.cents is not None and _TAX_COLUMN.search(node.raw_name_unstripped or "")
        )
        >= 2
    )
    payment_amounts = tuple(
        node.cents for node in after if node.role == "payment" and node.cents is not None
    )
    has_vat_after = any(node.has_tax_marker for node in after)
    return ReceiptSchema(
        has_currency_header=has_currency_header,
        has_tax_column=has_tax_column,
        payment_amounts=payment_amounts,
        has_vat_summary_after_total=has_vat_after,
    )


def suffix_start(lines: list[LineNode], total: int, min_n: int = 2) -> int | None:
    """Start index of the longest suffix of priced lines summing exactly to `total`."""
    priced = [
        i
        for i, node in enumerate(lines)
        if node.cents is not None and node.role not in ("subtotal", "total")
    ]
    sums = accumulate(lines[i].cents or 0 for i in reversed(priced))
    taken = max((k for k, s in enumerate(sums, 1) if s == total and k >= min_n), default=None)
    return None if taken is None else priced[-taken]


def negate_inline_discounts(lines: list[LineNode]) -> list[LineNode] | None:
    """Flip unsigned discount/coupon lines (and rate-matching `%` promos) negative for summing."""
    changed = False
    out: list[LineNode] = []
    prev_positive = 0
    for line in lines:
        if line.cents and line.cents > 0 and not line.has_tax_marker and line.name:
            rate = line.percent_rate
            pct_match = (
                prev_positive
                and rate is not None
                and abs(line.cents - round(prev_positive * rate / 100)) <= 1
            )
            if (line.discount_hint and rate is None) or pct_match:
                out.append(line._replace(cents=-line.cents))
                changed = True
                continue
            prev_positive = line.cents
        out.append(line)
    return out if changed else None


def take_back(
    items: list[ReceiptLine], name: str, voided: int | None, *, under_header: bool
) -> None:
    """Remove the item named most like `name`, the last of equals, or as many of its units as the
    `voided` amount pays for. It has that very name, or under a void header, where OCR may read
    the two names apart, that amount."""
    candidates = {
        i: item.name
        for i, item in enumerate(items)
        if item.name == name or (under_header and item.amount_cents == voided)
    }
    if (taken := most_alike(name, candidates)) is None:
        return
    item = items[taken]
    left = (item.amount_cents or 0) - (voided or 0)
    if voided and left > 0 and item.unit_price_cents and left % item.unit_price_cents == 0:
        kept = replace(item, units=left // item.unit_price_cents, line_price_cents=UNSET)
        items[taken] = kept.priced(left)
    else:
        del items[taken]


def split_count_column(lines: list[LineNode]) -> list[LineNode]:
    """The lines with the count before each name as their `times`, when one stands before the name
    of every item, as in `1 x Wasser`. Before only some it is part of the name: `10 x Eier`."""
    split: list[LineNode] = []
    items = counts = 0
    for line in lines:
        wrapped = split[-1] if split and split[-1].role == "name" else None
        led = lead_count(line.name) if line.name and line.times is None else None
        if led and line.role in ("item", "name"):
            raw = lead_count(line.raw_name_unstripped or "")
            line = line._replace(
                times=led[0], name=led[1], raw_name_unstripped=raw[1] if raw else led[1]
            )
        elif line.role == "item" and line.name is None and wrapped is not None:
            line = line._replace(name=wrapped.name, times=wrapped.times)
        if (
            line.role == "item"
            and line.unit_price is None
            and bought(receipt_text(line.name or ""), "")
        ):
            items += 1
            counts += line.times is not None
        split.append(line)
    return split if counts >= 2 and counts == items else lines


def item_label(line: LineNode, above: str | None, schema: ReceiptSchema) -> str:
    """Resolve the display name for a priced line, stripping a detected tax-letter column."""
    label = line.name if line.name is not None else (above or "")
    if schema.has_tax_column and line.name and line.raw_name_unstripped:
        label = _TAX_SUFFIX.sub(r"\1", strip_barcode(line.raw_name_unstripped))
    return _MISREAD_LITRES.sub(r"\1L", receipt_text(label))


def apply_trailing_count(
    items: list[ReceiptLine],
    last: tuple[int, int | None] | None,
    line: LineNode,
    *,
    allow_unpriced: bool = False,
) -> bool:
    """Apply a count line (`2 x 0,79`) to the previous item when it matches."""
    if last is None or line.times is None:
        return False
    idx, last_cents = last
    matches = (
        last_cents is not None
        and line.unit_price is not None
        and last_cents == line.times * line.unit_price
    ) or (allow_unpriced and (last_cents is None or line.unit_price is None))
    if not matches:
        return False
    qty = units(line.times)
    new_price = (
        unit_cents_from_total(last_cents, qty)
        if last_cents is not None
        else (
            unit_cents_from_total(line.unit_price, 1)
            if line.unit_price is not None
            else items[idx].unit_price_cents
        )
    )
    items[idx] = replace(
        items[idx], units=qty, unit_price_cents=new_price, line_price_cents=None
    ).priced(last_cents)
    return True


def _assemble_items(lines: list[LineNode], schema: ReceiptSchema) -> ParsedReceipt:
    items: list[ReceiptLine] = []
    unnamed = 0
    above: str | None = None
    counted: LineNode | None = None
    last: tuple[int, int | None] | None = None
    pending_void = False

    for line in split_count_column(lines):
        if line.role == "void_hdr":
            pending_void = True
            continue
        if line.role == "count" and line.times is not None:
            counted = None if apply_trailing_count(items, last, line) else line
            last = None
            continue
        if line.cents is None:
            above = line.name if line.role == "name" else None
            continue
        if line.role in ("subtotal", "total"):
            above = None
            last = None
            continue
        name = item_label(line, above, schema)
        count = line.times
        if (
            count is None
            and counted is not None
            and counted.times is not None
            and counted.unit_price is not None
            and counted.times * counted.unit_price == line.cents
        ):
            count = counted.times
        above = None
        counted = None
        last = None

        if line.cents < 0 or pending_void:
            take_back(items, name, abs(line.cents), under_header=pending_void)
            pending_void = False
            continue
        if not name:
            unnamed += line.cents
            continue
        if bought(name, ""):
            qty = units(count or 1)
            items.append(ReceiptLine(name, name, qty, line.unit_price).priced(line.cents))
            last = (len(items) - 1, line.cents)
        else:
            last = None

    return ParsedReceipt(items, AmountMissing(unnamed) if unnamed else None)


def checked_items(lines: list[LineNode], start: int, schema: ReceiptSchema) -> ParsedReceipt | None:
    """Assemble items starting at `start` (including a dangling wrapped name above it) unless a
    tax summary line contaminates the slice."""
    if any(line.has_tax_marker for line in lines[start:]):
        return None
    first = (
        start - 1
        if start > 0 and lines[start - 1].cents is None and lines[start - 1].role == "name"
        else start
    )
    parsed = _assemble_items(lines[first:], schema)
    return parsed if parsed.lines else None


def try_direct(
    body: list[LineNode],
    total: int,
    subtotal: tuple[int, int] | None,
    schema: ReceiptSchema,
) -> ParsedReceipt | None:
    """Match a suffix summing to `total`, honoring subtotal-minus-discount anchors first."""
    if subtotal is not None:
        sub_end, sub_amount = subtotal
        after = body[sub_end + 1 :]
        positive = [line for line in after if (line.cents or 0) > 0]
        if positive and all(line.discount_hint for line in positive):
            start = suffix_start(body[:sub_end], sub_amount)
            if (
                start is None
                or any(line.has_tax_marker for line in after)
                or sub_amount - sum(abs(line.cents or 0) for line in after) != total
            ):
                return None
            combined = body[:sub_end] + [line for line in after if (line.cents or 0) < 0]
            return checked_items(combined, start, schema)
    start = suffix_start(body, total)
    if discounted := negate_inline_discounts(body):
        alt = suffix_start(discounted, total)
        if (
            alt is not None
            and (start is None or alt < start)
            and (receipt := checked_items(discounted, alt, schema))
        ):
            return receipt
    if start is not None:
        return checked_items(body, start, schema)
    return None
