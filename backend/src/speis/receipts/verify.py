"""Shared receipt gap checks. Pure: no database, no network, no food catalog."""

from collections.abc import Iterable

from speis.receipts.lines import (
    AmountMissing,
    ItemsMissing,
    ParsedReceipt,
    PriceMismatch,
    ReceiptLine,
    UnreadPrices,
)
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
    printed_count: int | None = None,
    read_count: int = 0,
    subtotal: int | None = None,
    uncertain_prices: bool = False,
    loose_price: bool = False,
    photo: bool = False,
) -> ParsedReceipt:
    """Check before merging repeated items. A count shortfall stands on its own.
    Only a complete set of prices can show a shortfall in money. Only photos
    offer a price check against the original."""
    total = printed_total(total_cents)
    target = printed_total(subtotal) if subtotal is not None else total
    count_gap = (
        ItemsMissing(printed_count - read_count)
        if printed_count is not None and read_count < printed_count
        else None
    )
    unread = sum(line.amount_cents is None for line in lines)
    if unread:
        # More than the total without the unread lines: a price that was read is wrong. With a
        # price on no line, the column may have shifted and each line have its neighbour's.
        over = target is not None and observed_cents > target
        shifted = loose_price and unread < len(lines)
        note = PriceMismatch() if over or shifted else UnreadPrices(unread)
        return ParsedReceipt(lines, count_gap, total, note if photo else None)
    if count_gap or not lines or target is None or observed_cents == target:
        return ParsedReceipt(lines, count_gap, total)
    short = target - observed_cents
    if photo and 0 < short <= (total or target) and _one_digit(lines, short):
        return ParsedReceipt(lines, None, total, PriceMismatch(short))
    if (
        uncertain_prices
        or printed_count is not None
        or not 0 <= observed_cents < target
        or (total is not None and short > total)
    ):
        return ParsedReceipt(lines, None, total, PriceMismatch() if photo else None)
    return ParsedReceipt(lines, AmountMissing(short), total)


def _one_digit(lines: list[ReceiptLine], short: int) -> bool:
    """Could increasing one digit on one line close the gap without carrying?"""
    place = 10 ** (len(str(short)) - 1)
    digit, rest = divmod(short, place)
    return not rest and any(
        (amount := line.amount_cents) is not None and amount // place % 10 + digit <= 9
        for line in lines
    )
