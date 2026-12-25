"""A photo row's boxes as text, and its price column put back where a crease lifted it."""

from __future__ import annotations

import re
from itertools import pairwise
from statistics import median
from typing import TYPE_CHECKING

from speis.receipts.lines import counted, named

if TYPE_CHECKING:
    from speis.receipts.photo import Word

_DECIMAL_HEAD = re.compile(r"-?\d+[,.]")
_DECIMAL_TAIL = re.compile(r"\d{2}(?:\s*[A-Z€])?")
_COLUMN_MARKER = re.compile(r"[AB8]{2,5}\*?|EUR")


def text(line: list[Word]) -> str:
    """Keep box boundaries except where touching boxes form one decimal amount or close name
    boxes belong to the same product column."""
    parts = []
    for i, word in enumerate(line):
        if i and (prev := line[i - 1]).width > 0 and word.width > 0:
            # Project the centers along the upright row. Widths are the x
            # components of the box edges, so compare in the same units.
            slope = (prev.slope + word.slope) / 2
            dx, dy = word.x - prev.x, word.y - prev.y
            advance = (dx + slope * dy) / (1 + slope * slope)
            gap = advance - (prev.width + word.width) / 2
            height = min(prev.height, word.height)
            if abs(dy - slope * dx) <= height / 2:
                if (
                    abs(gap) <= height / 4
                    and _DECIMAL_HEAD.fullmatch(prev.text)
                    and _DECIMAL_TAIL.fullmatch(word.text)
                ):
                    parts[-1] += word.text
                    continue
                if (
                    -height <= gap <= height * 0.5
                    and named(prev.text)
                    and named(word.text)
                    and not _COLUMN_MARKER.fullmatch(prev.text)
                    and not _COLUMN_MARKER.fullmatch(word.text)
                ):
                    parts[-1] += " " + word.text
                    continue
        parts.append(word.text)
    return "  ".join(parts)


_AMOUNT_WORD = re.compile(r"-?\d+,\d\d\s*\*?[A-Z]{0,2}")
_COUNT_WORD = re.compile(r"\d{1,2}")
# What else OCR can leave of a price column in boxes of its own: a tax letter, or an amount it
# cut apart (`3,` `49` `B`), or a tax letter with a stray digit before it (`7A`).
_COLUMN_SCRAP = re.compile(r"\d?\*?[AB8]W?|\d+,|,?\d\d")
_COLUMN_AMOUNT = re.compile(r"\d+,\d\d")
_COUNT_LINE = re.compile(r"[xX×]$")  # noqa: RUF001
# `price x count  amount`, with the count glued to the `x` or, when OCR lost the `x`, to the `€`.
_COUNTED = re.compile(
    r"(?P<price>\d+,\d\d)\s*(?:€\s*(?:[xX×]\s*)?|[xX×]\s*)(?P<count>\d+)\s+(?P<amount>\d+,\d\d)\b"  # noqa: RUF001
)


def reseated(rows: list[list[Word]]) -> list[list[Word]]:
    """The rows with the price column put back where a crease lifted it a whole row. A slipped
    block starts at a line of only an amount, or at a named line whose amount belongs to the
    line under it, and ends at the first line whose price column has none: every price column
    of the block, with its counts, goes one line down. Either arithmetic must prove it, a count
    line in the block reading `price x count` and the count times the price only after the
    move, or the paper's geometry: the price column runs as steadily beside the names as above
    and below the block only after the move. Lower blocks go first, so a block above measures
    against rows already put back."""
    split = [_split(row) for row in rows]
    for top in reversed(range(len(split))):
        name, column = split[top]
        if not _has_amount(column):
            continue
        bottom = next((i for i in range(top + 1, len(rows)) if not _has_amount(split[i][1])), None)
        if bottom is None or not all(split[i][0] for i in range(top + 1, bottom + 1)):
            continue
        last, own = split[bottom]
        block = [
            *((split[i][0], split[i - 1][1]) for i in range(top + 1, bottom)),
            # The last line keeps its own count, or a number of its name (`BABYMILCH 2`), but
            # not a scrap of the amount below it.
            (
                last,
                (own if _COUNT_LINE.search(text(last)) or _counts(own) else [])
                + split[bottom - 1][1],
            ),
        ]
        # A named line that loses its amount stays, as a weight line under its item does.
        moved_split = [*split[:top], *([(name, [])] if name else []), *block, *split[bottom + 1 :]]
        moved = [words + amounts for words, amounts in moved_split]
        if any(_adds_up(rows[i]) for i in range(top, bottom + 1)):
            continue
        # A count line may prove a block that starts at a lone amount, but a named line under a
        # lifted block would take its amount from the row above as gladly: geometry alone moves it.
        proven = not name and any(_adds_up(words + amounts) for words, amounts in block)
        steadier = _steady(split, top, bottom, block)
        if proven or (steadier and not _steady(split, top, bottom, split[top:bottom])):
            return reseated(moved)
    return rows


def _in_price_column(box: str) -> bool:
    """Whether a box holds an amount, a count or a scrap of them."""
    return any(p.fullmatch(box) for p in (_AMOUNT_WORD, _COUNT_WORD, _COLUMN_SCRAP))


def in_name(box: str) -> bool:
    """Whether a box holds print of a name, even a short piece such as `150g`: it has a letter
    and is no part of the price column and no column's header or run of tax letters."""
    return (
        any(map(str.isalpha, box))
        and not _in_price_column(box)
        and not _COLUMN_MARKER.fullmatch(box)
    )


def _split(row: list[Word]) -> tuple[list[Word], list[Word]]:
    """The row's name and its price column: the trailing amounts, counts and their scraps."""
    n = len(row)
    while n and _in_price_column(row[n - 1].text):
        n -= 1
    return row[:n], row[n:]


def _counts(column: list[Word]) -> bool:
    return all(_COUNT_WORD.fullmatch(word.text) for word in column)


def _has_amount(column: list[Word]) -> bool:
    return _COLUMN_AMOUNT.search(text(column)) is not None


def _offset(name: list[Word], column: list[Word]) -> float | None:
    """How far the row's price column sits below its name on the photo."""
    if not name or not _has_amount(column):
        return None
    return median(word.y for word in column) - median(word.y for word in name)


def _steady(
    split: list[tuple[list[Word], list[Word]]],
    top: int,
    bottom: int,
    block: list[tuple[list[Word], list[Word]]],
) -> bool:
    """Whether the price columns of `block`, standing for the rows from `top` to `bottom`,
    follow their names as steadily as the rows above and below. On curled paper the column
    drifts against the names a little from row to row, but a price a whole row off its name
    breaks the run."""
    above = next((o for i in reversed(range(top)) if (o := _offset(*split[i])) is not None), None)
    below = next(
        (o for i in range(bottom + 1, len(split)) if (o := _offset(*split[i])) is not None), None
    )
    levels = [median(word.y for word in name) for name, _ in split if name]
    if above is None or below is None or len(levels) < 2:
        return False
    pitch = median(b - a for a, b in pairwise(levels))
    offsets = [_offset(*row) for row in block]
    steps = [above, *(o for o in offsets if o is not None), below]
    return (
        pitch > 0
        and any(o is not None for o in offsets)
        and all(abs(b - a) < pitch / 2 for a, b in pairwise(steps))
    )


def _adds_up(row: list[Word]) -> bool:
    """Whether a count line's amount is its count times its price."""
    found = _COUNTED.search(text(row))
    return found is not None and counted(found["price"], found["count"], found["amount"])
