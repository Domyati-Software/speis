"""Shared receipt gap checks. Pure: no database, no network, no food catalog."""

from speis.receipts.lines import AmountMissing, ItemsMissing


def amount_missing(
    total_cents: int | None,
    observed_cents: int,
    *,
    has_priced_line: bool = True,
) -> AmountMissing | None:
    """Return the positive gap between a printed total and observed signed cents, if any."""
    if total_cents is None or not has_priced_line or total_cents <= observed_cents:
        return None
    return AmountMissing(total_cents - observed_cents)


def items_missing(printed_count: int | None, read_count: int) -> ItemsMissing | None:
    """Return how many printed items are missing from the rows read, if any."""
    if printed_count is None or printed_count <= read_count:
        return None
    return ItemsMissing(printed_count - read_count)
