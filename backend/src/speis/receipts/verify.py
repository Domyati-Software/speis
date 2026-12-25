"""Shared receipt gap checks. Pure: no database, no network, no food catalog."""

from collections.abc import Iterable

from speis.receipts.lines import AmountMissing, ItemsMissing, ParsedReceipt, ReceiptLine
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS

MAX_TOTAL_CENTS = MAX_UNIT_PRICE_CENTS * MAX_UNITS


def printed_total(cents: int | None) -> int | None:
    """A total worth showing: None for a refund, or for digits that OCR ran together."""
    return cents if cents is not None and 0 < cents <= MAX_TOTAL_CENTS else None


def summed_total(receipts: Iterable[ParsedReceipt]) -> int | None:
    """The total of several receipts in one document, None unless each has one."""
    totals = [receipt.total_cents for receipt in receipts]
    known = [total for total in totals if total is not None]
    return printed_total(sum(known)) if len(known) == len(totals) else None


def checked(
    lines: list[ReceiptLine],
    total_cents: int | None,
    observed_cents: int,
    *,
    has_priced_line: bool = True,
) -> ParsedReceipt:
    """The lines with the total printed under them, and what the amounts read fall short of it."""
    missing = amount_missing(total_cents, observed_cents, has_priced_line=has_priced_line)
    return ParsedReceipt(lines, missing, printed_total(total_cents))


def amount_missing(
    total_cents: int | None,
    observed_cents: int,
    *,
    has_priced_line: bool = True,
) -> AmountMissing | None:
    """Return the positive gap between a printed total and observed signed cents, if any. A total
    that is not worth showing has none."""
    total = printed_total(total_cents)
    if total is None or not has_priced_line or total <= observed_cents:
        return None
    return AmountMissing(total - observed_cents)


def items_missing(printed_count: int | None, read_count: int) -> ItemsMissing | None:
    """Return how many printed items are missing from the rows read, if any."""
    if printed_count is None or printed_count <= read_count:
        return None
    return ItemsMissing(printed_count - read_count)
