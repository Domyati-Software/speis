"""Finds the items of a receipt on its photo. Pure: no database, no network, no OCR.

The items can come from our parsers or from a model that read the same photo, and either writes a
name other than OCR did, so names are compared loosely and prices break ties."""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from math import hypot
from typing import Protocol

from msgspec import Struct

from speis.receipts.lines import ReceiptLine, cents

type Point = tuple[float, float]
type Corners = tuple[Point, Point, Point, Point]


class PhotoBox(Struct, frozen=True):
    """A printed word on upload `page`: its corners, clockwise from the top left of the text, as
    fractions of the image's width and height as a browser shows it. On tilted or curved paper
    the box is tilted too."""

    page: int
    corners: Corners


class PrintedWord(Protocol):
    @property
    def text(self) -> str: ...

    @property
    def boxes(self) -> Sequence[PhotoBox]: ...


# Names this alike are the same line. A misread name needs its price beside it.
ALIKE = 0.75
ALIKE_AT_ITS_PRICE = 0.5
SAME = 0.9
_AMOUNT = re.compile(r"(?<![\d.,])\d+[.,]\d\d(?!\d)")
_LONE_AMOUNT = re.compile(r"\W*(\d+[.,]\d\d)\W*[A-Z\d]{0,2}\W*")
_TRAILING_AMOUNTS = re.compile(r"(?:\s+-?\d+[.,]\d\d(?!\d)[^\d]{0,6}\d?)+$")
_LETTERS = re.compile(r"[^\W\d_]{2}")
_NOT_NAME = re.compile(r"[^a-z0-9]+")
_UMLAUTS = str.maketrans({"ä": "a", "ö": "o", "ü": "u"})
# What a count, weight or price line has besides numbers: `2 Stk x 1,89`, `0,158 kg(N)`.
_UNIT_WORDS = {"stk", "st", "stuck", "x", "kg", "g", "l", "ml", "n", "eur", "a", "b", "aw", "je"}


@dataclass(frozen=True)
class _Row:
    name: str
    amounts: frozenset[int]
    # A count, weight or price that belongs to the item above or below it.
    detail: bool


def locate_items(
    items: Sequence[ReceiptLine], rows: Sequence[Sequence[PrintedWord]]
) -> list[list[PhotoBox]]:
    """The boxes of every printed line of each item, none for an item that no line resembles."""
    read = [_row(" ".join(word.text for word in row)) for row in rows]
    found = _aligned(items, read)
    owner = {row: item for item, row in enumerate(found) if row is not None}
    _add_repeats(items, read, owner)
    _add_details(items, read, owner)
    boxes: list[list[PhotoBox]] = [[] for _ in items]
    for row, item in sorted(owner.items()):
        words = _own_words(rows[row], _prices(items[item]))
        boxes[item] += [box for word in words for box in word.boxes]
    return boxes


def _own_words(row: Sequence[PrintedWord], prices: frozenset[int]) -> list[PrintedWord]:
    """The words of the row that print this item. On creased paper OCR can put the price of a
    neighbour in the row, a shard of a price, the heading or a box that runs down the price column,
    or print beside the receipt."""
    placed = [word for word in row if word.boxes]
    if not placed:
        return []
    line = _height(max(placed, key=lambda word: len(word.text)))
    last_amount = max((i for i, word in enumerate(placed) if _AMOUNT.search(word.text)), default=-1)

    def printed_here(i: int, word: PrintedWord) -> bool:
        if _height(word) > 1.5 * line or _plain(word.text) == "eur":
            return False
        if amount := _LONE_AMOUNT.fullmatch(word.text):
            return cents(amount[1]) in prices
        return i == 0 or (_LETTERS.search(word.text) is not None and not 0 <= last_amount < i)

    return [word for i, word in enumerate(placed) if printed_here(i, word)]


def _height(word: PrintedWord) -> float:
    (left, top), _, _, (foot_left, foot_top) = word.boxes[0].corners
    return hypot(foot_left - left, foot_top - top)


def _row(text: str) -> _Row:
    name = _plain(_TRAILING_AMOUNTS.sub("", text))
    words = re.findall(r"[a-z]+", name)
    return _Row(
        name=name,
        amounts=frozenset(cents(amount) for amount in _AMOUNT.findall(text)),
        detail=text[:1].isdigit() and _UNIT_WORDS.issuperset(words),
    )


def _plain(text: str) -> str:
    folded = text.casefold().translate(_UMLAUTS)
    return _NOT_NAME.sub(" ", folded).strip()


def _prices(item: ReceiptLine) -> frozenset[int]:
    if item.unit_price_cents is None:
        return frozenset()
    return frozenset({item.unit_price_cents, item.unit_price_cents * item.units})


def _aligned(items: Sequence[ReceiptLine], rows: Sequence[_Row]) -> list[int | None]:
    """The row of each item. Both are in print order, so the pairs that match best in total
    without crossing each other win: a misread name is found between its neighbours."""
    best = [[0.0] * (len(rows) + 1) for _ in range(len(items) + 1)]
    scores = []
    for i, item in enumerate(items):
        name, prices = _plain(item.name), _prices(item)
        scores.append([_score(name, prices, row) for row in rows])
        for j, score in enumerate(scores[i]):
            pair = best[i][j] + score if score else 0.0
            best[i + 1][j + 1] = max(best[i][j + 1], best[i + 1][j], pair)
    found: list[int | None] = [None] * len(items)
    i, j = len(items), len(rows)
    while i and j:
        if best[i][j] == best[i][j - 1]:
            j -= 1
        elif best[i][j] == best[i - 1][j]:
            i -= 1
        else:
            i, j = i - 1, j - 1
            found[i] = j
    return found


def _score(name: str, prices: frozenset[int], row: _Row) -> float:
    """How well a row prints an item, 0 when it does not."""
    priced = not prices.isdisjoint(row.amounts)
    alike = _likeness(name, row.name)
    if alike < (ALIKE_AT_ITS_PRICE if priced else ALIKE):
        return 0.0
    return alike + priced / 2


def _likeness(name: str, printed: str) -> float:
    """1 for the same name, however OCR spaced it, or one that the row prints among other words,
    such as beside its article number."""
    if not name or not printed:
        return 0.0
    ours, theirs = name.replace(" ", ""), printed.replace(" ", "")
    if ours == theirs or f" {name} " in f" {printed} ":
        return 1.0
    # A name over two lines: this row prints a part of it.
    if len(theirs) >= 4 and f" {printed} " in f" {name} ":
        return SAME
    matcher = SequenceMatcher(None, ours, theirs, autojunk=False)
    if min(matcher.real_quick_ratio(), matcher.quick_ratio()) < ALIKE_AT_ITS_PRICE:
        return 0.0
    return matcher.ratio()


def _add_repeats(items: Sequence[ReceiptLine], rows: Sequence[_Row], owner: dict[int, int]) -> None:
    """An item printed on several lines is one with their units, so its other lines count too."""
    for i, item in enumerate(items):
        name = _plain(item.name)
        left = item.units - 1
        for j, row in enumerate(rows):
            if left and j not in owner and _likeness(name, row.name) >= SAME:
                owner[j] = i
                left -= 1


def _add_details(items: Sequence[ReceiptLine], rows: Sequence[_Row], owner: dict[int, int]) -> None:
    """Gives each count, weight or price line to the item it prints a price of, above it when
    neither or both neighbours have that price."""
    for j, row in enumerate(rows):
        if j in owner or not row.detail:
            continue
        above, below = owner.get(j - 1), owner.get(j + 1)
        if above is not None and (
            below is None
            or not row.amounts.isdisjoint(_prices(items[above]))
            or row.amounts.isdisjoint(_prices(items[below]))
        ):
            owner[j] = above
        elif below is not None:
            owner[j] = below
