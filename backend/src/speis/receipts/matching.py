"""What each line of a receipt is for a household. Its own link wins, then a rule of ours or one of
its own foods, then a language model's answer, then a search of the catalog."""

from collections.abc import Mapping
from datetime import date, datetime, timedelta
from math import ceil, inf
from typing import Annotated, Literal, NamedTuple
from uuid import UUID

import msgspec
from msgspec import Meta, Struct
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.resolution import Known, Resolution, Suggested, Unknown
from speis.barcodes.rules import SUGGESTIONS
from speis.db.models import EventRow, ReceiptAlias, User
from speis.domain import DateKind, LocationKind, LocationName, Variant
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
from speis.receipts.lines import AmountMissing, ItemsMissing, ParsedReceipt, ReceiptLine


class NotFood(Struct, tag="not_food"):
    """The household marked this line as not food."""


class ReviewEdits(Struct, omit_defaults=True):
    """Only explicit choices travel. The destination still matches the printed line itself."""

    choice: Literal["food", "not_food", "needs_food"] | None = None
    food_id: UUID | None = None
    checked: bool | None = None
    units_changed: bool = False
    variant: Variant | None = None
    pack_size: Annotated[int, Meta(ge=1, le=99)] | None = None
    location_kind: LocationKind | None = None
    location_name: LocationName | None = None
    date_kind: DateKind | None = None
    expires_on: date | None = None
    barcode: Annotated[str, Meta(max_length=32)] | None = None


class ReceiptItem(Struct):
    """`text` is the key to link, `name` what the receipt printed. A line without a key, such as
    a category of counter goods, can have a suggestion but never a saved link."""

    text: str | None
    name: str
    units: int
    match: Resolution | NotFood
    unit_price_cents: int | None = None
    edits: ReviewEdits | msgspec.UnsetType = msgspec.UNSET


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
    # The photo's capture when receipt collection kept it: send the review there once added.
    capture_id: UUID | None = None
    recent_adds: list[RecentAdd] | None = None
    # The waiting receipt it is saved as. Adding it takes it off the list with `take_receipt`.
    waiting_id: UUID | None = None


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


async def _guess_name(db: AsyncSession, household_id: UUID, name: str, store: str) -> _Guess:
    hints = receipt_match(name, store)
    if hints is None:
        return _Guess(Unknown(product=None), sure=True)
    shelf = Unknown(
        product=None,
        suggested_category=hints.suggested_category,
        suggested_name=hints.suggested_name or name,
        suggested_variant=hints.suggested_variant,
    )
    if hints.suggested_category is not None and hints.preferred is None and hints.suggested_name:
        return _Guess(shelf, ruled_out=hints.ruled_out)
    ids = await search_foods(
        db, household_id, name, SUGGESTIONS, preferred=hints.preferred, excluded=hints.excluded
    )
    if ids:
        # A rule named the food, or the household did: the search finds only its own foods besides
        # the catalog's.
        sure = hints.preferred is not None or ids[0] not in catalog_food_ids()
        return _Guess(Suggested(food_ids=ids, product=None), sure, hints.ruled_out)
    return _Guess(shelf if hints.suggested_category else None, ruled_out=hints.ruled_out)


async def _guess_lines(
    db: AsyncSession, household_id: UUID, lines: Mapping[str, ReceiptLine], store: str
) -> dict[str, _Guess]:
    """Our own match of each line, by text. Its translated name counts only when the printed one
    finds nothing."""
    by_name: dict[str, _Guess] = {}

    async def guess(name: str) -> _Guess:
        if name not in by_name:
            by_name[name] = await _guess_name(db, household_id, name, store)
        return by_name[name]

    guesses: dict[str, _Guess] = {}
    for text, line in lines.items():
        own = await guess(line.name)
        if own.match is None and isinstance(line.search_name, str):
            translated = await guess(line.search_name)
            own = translated._replace(ruled_out=own.ruled_out | translated.ruled_out)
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


def _linked(link: tuple[UUID | None, str | None], answer: Answer | None) -> Known | NotFood:
    """The household's own link. One without a variety says so when a model has named one for the
    food: the member saw it and left it empty."""
    food_id, variant = link
    if food_id is None:
        return NotFood()
    if not variant and isinstance(answer, FoodAnswer) and answer.food_id == food_id:
        variant = ""
    return Known(food_id, variant)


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
        answers = await stored_answers(db, store, {line.name for line in by_text.values()})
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
        text: _linked(links[text], answers.get(line.name))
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
            unit_price_cents=line.unit_price_cents,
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
        store=store,
    )
