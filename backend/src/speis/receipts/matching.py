"""What each line of a receipt is for a household. Its own link wins, then a rule of ours or one of
its own foods, then a language model's answer, then a search of the catalog."""

from collections.abc import Mapping
from datetime import datetime, timedelta
from math import ceil, inf
from typing import NamedTuple
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.resolution import Known, Resolution, Suggested, Unknown
from speis.barcodes.rules import SUGGESTIONS
from speis.db.models import EventRow, ReceiptAlias, User
from speis.foods.catalog import built_in_food_id, catalog_food_ids
from speis.foods.product_names import receipt_match
from speis.foods.terms import search_foods
from speis.foods.till import COUNTER_FOODS
from speis.receipts.identify import NewFoodAnswer, NotCovered
from speis.receipts.identifying import (
    Answer,
    FoodAnswer,
    Identifier,
    identify_lines,
    stored_answers,
)
from speis.receipts.lines import AmountMissing, ItemsMissing, ParsedReceipt, PriceNote, ReceiptLine
from speis.receipts.locate import PhotoBox
from speis.receipts.waiting import ReviewEdits


class NotFood(Struct, tag="not_food"):
    """The household marked this line as not food."""


class ReceiptItem(Struct):
    """`text` is the key to link, `name` what the receipt printed. A line without a key, such as
    a category of counter goods, can have a suggestion but never a saved link. `boxes` is where the
    line is on the receipt's `photos`. `manual` is an item that a member added by hand before the
    receipt moved here, so nobody read it."""

    text: str | None
    name: str
    units: int
    match: Resolution | NotFood
    unit_price_cents: int | None = None
    line_price_cents: int | None = None
    edits: ReviewEdits | msgspec.UnsetType = msgspec.UNSET
    boxes: list[PhotoBox] | msgspec.UnsetType = msgspec.UNSET
    manual: bool | msgspec.UnsetType = msgspec.UNSET


class RecentAdd(Struct):
    food_id: UUID
    variant: str | None
    units: int
    added_at: datetime
    added_by: str


class Receipt(Struct):
    """`missing` says what the receipt itself shows was not read. `store` is the key of the store
    that printed it: rewe, aldi, ..., or `other` for a store without rules of its own."""

    items: list[ReceiptItem]
    missing: ItemsMissing | AmountMissing | None
    store: str
    # The total the receipt prints, None when none was read. What is missing counts towards it.
    total_cents: int | None = None
    price_note: PriceNote | None = None
    # The photo's capture when receipt collection kept it: send the review there once added.
    capture_id: UUID | None = None
    recent_adds: list[RecentAdd] | None = None
    # The waiting receipt it is saved as. Adding it takes it off the list with `take_receipt`.
    waiting_id: UUID | None = None
    # The pages of the photo it waits with, for `GET /waiting/{id}/photos/{photo_id}`. Only a
    # receipt with missing items or uncertain prices keeps them.
    photos: list[UUID] | msgspec.UnsetType = msgspec.UNSET


def _counter_match(store: str, name: str) -> Suggested | Unknown:
    if key := COUNTER_FOODS.get((store, name)):
        return Suggested([built_in_food_id(key)], product=None)
    return Unknown(product=None)


class _Guess(NamedTuple):
    """Our own match of a line, None when no name of it found any. A food we are `sure` of only gets
    its variety from a model. `ruled_out` are the foods our rules say it is not."""

    match: Suggested | Unknown | None
    sure: bool = False
    ruled_out: frozenset[UUID] = frozenset()

    @property
    def open(self) -> bool:
        """Whether a model has something to say: the food, or the variety of a sure one."""
        return not self.sure or isinstance(self.match, Suggested)


async def _guess_name(
    db: AsyncSession,
    household_id: UUID,
    name: str,
    store: str,
    not_these: frozenset[UUID] = frozenset(),
) -> _Guess:
    """`not_these` are the foods another name of the line rules out."""
    hints = receipt_match(name, store)
    if hints is None:
        return _Guess(Unknown(product=None), sure=True)
    shelf = Unknown(
        product=None,
        suggested_category=hints.suggested_category,
        suggested_name=hints.suggested_name or name,
        suggested_variant=hints.suggested_variant,
    )
    ruled_out = hints.ruled_out | not_these
    preferred = None if hints.preferred in not_these else hints.preferred
    if hints.suggested_category is not None and preferred is None and hints.suggested_name:
        return _Guess(shelf, ruled_out=ruled_out)
    ids = await search_foods(
        db,
        household_id,
        name,
        SUGGESTIONS,
        preferred=preferred,
        excluded=hints.excluded | not_these,
    )
    if ids:
        # A rule named the food, or the household did: the search finds only its own foods besides
        # the catalog's.
        sure = preferred is not None or ids[0] not in catalog_food_ids()
        return _Guess(Suggested(food_ids=ids, product=None), sure, ruled_out)
    return _Guess(shelf if hints.suggested_category else None, ruled_out=ruled_out)


async def _guess_lines(
    db: AsyncSession, household_id: UUID, lines: Mapping[str, ReceiptLine], store: str
) -> dict[str, _Guess]:
    """Our own match of each line, by text. Its translated name counts only when the printed one
    finds nothing."""
    known: dict[tuple[str, frozenset[UUID]], _Guess] = {}

    async def guess(name: str, not_these: frozenset[UUID] = frozenset()) -> _Guess:
        if (key := (name, not_these)) not in known:
            known[key] = await _guess_name(db, household_id, name, store, not_these)
        return known[key]

    guesses: dict[str, _Guess] = {}
    for text, line in lines.items():
        own = await guess(line.name)
        if own.match is None and isinstance(line.search_name, str):
            own = await guess(line.search_name, own.ruled_out)
        guesses[text] = own
    return guesses


def _merged(own: _Guess, answer: Answer | None) -> Suggested | Unknown:
    """A model's answer in place of a match of our `own` that we were unsure of. Our hits stay as
    further suggestions behind the food it named. A variety counts only for the food it was given
    with."""
    ours = own.match or Unknown(product=None)
    hits = ours.food_ids if isinstance(ours, Suggested) else []
    match answer:
        case FoodAnswer(food_id, variant):
            if food_id in own.ruled_out or (own.sure and hits[:1] != [food_id]):
                return ours
            foods = list(dict.fromkeys([food_id, *hits]))
            return Suggested(food_ids=foods[:SUGGESTIONS], product=None, variant=variant)
        case NewFoodAnswer(category, name, variant) if not own.sure:
            return Unknown(
                product=None,
                suggested_category=category,
                suggested_name=name,
                suggested_variant=variant or None,
            )
        case NotCovered() if not own.sure:
            return Unknown(product=None)
        case _:
            return ours


def _linked(food_id: UUID | None, variant: str | None) -> Known | NotFood:
    """The household's own link. The phone fills in a variety before a member links a line, so one
    linked without was left empty, and an empty text keeps the phone from filling it in again."""
    return NotFood() if food_id is None else Known(food_id, variant or "")


async def recent_adds(db: AsyncSession, household_id: UUID, food_ids: set[UUID]) -> list[RecentAdd]:
    # Lot timestamps lose earlier additions when identical lots merge.
    recent = await db.execute(
        select(
            EventRow.food_id,
            EventRow.payload["command"]["variant"].astext,
            EventRow.units,
            EventRow.payload["command"]["pack_size"].as_integer(),
            EventRow.occurred_at,
            User.display_name,
        )
        .join(User, User.id == EventRow.user_id)
        .where(
            EventRow.household_id == household_id,
            EventRow.kind == "add",
            EventRow.food_id.in_(food_ids),
            EventRow.undone_by.is_(None),
            EventRow.occurred_at.between(func.now() - timedelta(hours=24), func.now()),
        )
        .order_by(EventRow.occurred_at.desc(), EventRow.seq.desc())
    )
    return [
        # Receipt quantities count packs. Stock events can count individual pieces.
        RecentAdd(food_id, variant, ceil(units / (pack or 1)), at, name)
        for food_id, variant, units, pack, at, name in recent
        if food_id is not None
    ]


async def match_receipt(
    db: AsyncSession,
    household_id: UUID,
    parsed: ParsedReceipt,
    store: str,
    identifier: Identifier | None = None,
    *,
    deadline: float = inf,
) -> Receipt:
    """The receipt's items, each with the food its alias links or a search on its name finds. With
    an `identifier`, a model writes out the foods' varieties and decides the lines this is unsure
    of, for the answers there are by `deadline`. Asking commits `db` first, see `identify_lines`."""
    by_text = {line.text: line for line in parsed.lines if line.text is not None}
    rows = await db.execute(
        select(ReceiptAlias.text, ReceiptAlias.food_id, ReceiptAlias.variant).where(
            ReceiptAlias.household_id == household_id,
            ReceiptAlias.text.in_(by_text),
        )
    )
    links = {text: (food_id, variant) for text, food_id, variant in rows}
    unlinked = {text: line for text, line in by_text.items() if text not in links}
    guesses = await _guess_lines(db, household_id, unlinked, store)
    answers: dict[str, Answer] = {}
    if identifier is not None:
        answers = await stored_answers(db, store, {line.name for line in unlinked.values()})
        answers |= await identify_lines(
            db,
            identifier,
            store,
            [by_text[text].name for text, guess in guesses.items() if guess.open],
            answers,
            lines=len(parsed.lines),
            sure=len(parsed.lines) - sum(not guess.sure for guess in guesses.values()),
            deadline=deadline,
        )
    matches: dict[str, Resolution | NotFood] = {
        text: _linked(*links[text])
        if text in links
        else _merged(guesses[text], answers.get(line.name))
        for text, line in by_text.items()
    }
    items = [
        ReceiptItem(
            text=line.text,
            name=line.name,
            units=line.units,
            match=_counter_match(store, line.name) if line.text is None else matches[line.text],
            unit_price_cents=parsed.stock_price(line),
            line_price_cents=line.amount_cents,
        )
        for line in parsed.lines
    ]
    food_ids: set[UUID] = set()
    for item in items:
        if isinstance(item.match, Known):
            food_ids.add(item.match.food_id)
        elif isinstance(item.match, Suggested):
            food_ids.update(item.match.food_ids)
    return Receipt(
        items=items,
        recent_adds=await recent_adds(db, household_id, food_ids) or None,
        missing=parsed.missing,
        total_cents=parsed.total_cents,
        price_note=parsed.price_note,
        store=store,
    )
