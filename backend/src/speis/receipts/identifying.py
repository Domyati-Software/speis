"""Ask a language model once what a receipt line is: its food, and its variety written out.

Every usable answer is kept in `identified_lines` for all households, so a line is asked about
only until a model has answered it. `receipts/identify.py` holds the question and its answers.
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Mapping
from contextlib import AsyncExitStack, asynccontextmanager
from functools import partial
from uuid import UUID

import anthropic
import anyio
import httpx
from msgspec import Struct, field, structs
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.config import Settings
from speis.db.models import IdentifiedLine
from speis.domain import Variant
from speis.foods.catalog import (
    Catalog,
    built_in_food_id,
    catalog_food_ids,
    catalog_match,
    load_catalog,
    normalized_food_name,
)
from speis.foods.till import till_of
from speis.receipts import gemini, haiku
from speis.receipts.identify import (
    SCHEMA,
    CatalogFoodAnswer,
    Identified,
    NewFoodAnswer,
    NotCovered,
    lines_text,
    parse_answer,
    system_text,
)
from speis.receipts.model_read import TextAnswer
from speis.receipts.variety import variety_faults

logger = logging.getLogger(__name__)

# A model answers in about 2 s and took 8 s at worst. The rest of ASK_SECONDS is the next one's.
MODEL_SECONDS = 8
# The member waits for all asking about one receipt.
ASK_SECONDS = 12
# A model that failed is left alone this long, so an outage does not slow every receipt.
REST_SECONDS = 60
# Lines every model answered without a usable result are not asked about again this long.
UNPLACED_SECONDS = 24 * 60 * 60
# No till prints a product name this long, and the name is a database key.
MAX_ASKED_NAME = 200

# Answers `(system, text)`.
type Asker = Callable[[str, str], Awaitable[TextAnswer]]
# Saves what one model answered.
type Keeper = Callable[[Mapping[str, tuple[str, Identified]]], Awaitable[None]]


class FoodAnswer(Struct, frozen=True):
    """A catalog food by its ID, with the variant of `CatalogFoodAnswer`."""

    food_id: UUID
    variant: Variant | None = None


type Answer = FoodAnswer | NewFoodAnswer | NotCovered


def _with_checked_variant(
    printed: str, store: str, identified: Identified, catalog: Catalog
) -> Identified:
    """Every household sees the variant too, so one that says more than the line is dropped."""
    match identified:
        case NotCovered():
            return identified
        case NewFoodAnswer(name=name):
            usual = []
        case CatalogFoodAnswer(key):
            food = next(food for food in catalog.foods if food.key == key)
            name, usual = food.name.de, food.variants
    variant = identified.variant
    if variant is not None and variety_faults(printed, store, name, usual, variant):
        return structs.replace(identified, variant=None)
    return identified


class Asked(Struct):
    """What the models said about one receipt's lines, by printed name, and what it cost."""

    answers: dict[str, tuple[str, Identified]] = field(default_factory=dict)
    # How many lines were not resting.
    lines: int = 0
    models: list[str] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0


class Identifier:
    """`models` by model ID, in the order they are asked."""

    def __init__(self, models: Mapping[str, Asker]) -> None:
        self._models = models
        self._catalog = load_catalog()
        self._system = system_text(self._catalog)
        # Until when, by model and by till and normalized name, as answers are stored. Kept in
        # memory: a restart may ask again.
        self._resting: dict[str, float] = {}
        self._unplaced: dict[tuple[str, str], float] = {}

    async def ask(self, store: str, names: list[str], deadline: float, keep: Keeper) -> Asked:
        """Each model gets the lines that those before it left unanswered. Every model's answers
        go to `keep` before the next is asked, so a restart cannot lose what was paid for."""
        asked = Asked()
        now = anyio.current_time()
        deadline = min(deadline, now + ASK_SECONDS)
        self._unplaced = {line: until for line, until in self._unplaced.items() if until > now}
        till = till_of(store)
        lines = {name: (till, normalized_food_name(name)) for name in names}
        names = [name for name, line in lines.items() if line not in self._unplaced]
        asked.lines = len(names)
        all_answered = True
        for model, ask in self._models.items():
            left = [name for name in names if name not in asked.answers]
            if not left:
                break
            seconds = min(MODEL_SECONDS, deadline - anyio.current_time())
            if seconds <= 0 or self._resting.get(model, 0) > now:
                all_answered = False
                continue
            asked.models.append(model)
            try:
                with anyio.fail_after(seconds):
                    answer = await ask(self._system, lines_text(store, left))
                asked.input_tokens += answer.input_tokens
                asked.output_tokens += answer.output_tokens
                found = parse_answer(answer.text, left, self._catalog)
            except Exception as error:
                # Provider exception messages can contain the submitted data or credentials.
                logger.warning("%s could not identify lines (%s)", model, type(error).__name__)
                # One cut short by the receipt's own deadline did not fail.
                if seconds == MODEL_SECONDS or not isinstance(error, TimeoutError):
                    self._resting[model] = anyio.current_time() + REST_SECONDS
                all_answered = False
                continue
            if found:
                answers = {
                    name: (model, _with_checked_variant(name, store, identified, self._catalog))
                    for name, identified in found.items()
                }
                asked.answers |= answers
                await keep(answers)
        if all_answered:
            until = now + UNPLACED_SECONDS
            self._unplaced |= {lines[n]: until for n in names if n not in asked.answers}
        return asked


def _answer(
    food_id: UUID | None, category: str | None, food_name: str | None, variant: str | None
) -> Answer:
    if food_id is not None:
        return FoodAnswer(food_id, variant)
    if category is None or food_name is None:
        return NotCovered()
    # The catalog may have gained the food since the line was asked about.
    if (food_id := catalog_match(food_name)) is not None:
        return FoodAnswer(food_id, variant)
    return NewFoodAnswer(category, food_name, variant)


async def _stored(db: AsyncSession, till: str, keys: Iterable[str]) -> dict[str, Answer]:
    """Without the answers whose food has left the catalog: those lines are asked about again."""
    rows = await db.execute(
        select(
            IdentifiedLine.name,
            IdentifiedLine.food_id,
            IdentifiedLine.category,
            IdentifiedLine.food_name,
            IdentifiedLine.variant,
        ).where(IdentifiedLine.till == till, IdentifiedLine.name.in_(keys))
    )
    return {
        name: _answer(food_id, category, food_name, variant)
        for name, food_id, category, food_name, variant in rows
        if food_id is None or food_id in catalog_food_ids()
    }


async def _save(db: AsyncSession, rows: list[dict[str, object]]) -> None:
    """The first answer to a line stays, unless its food has left the catalog."""
    # In one order everywhere: two receipts that save the same names cannot deadlock.
    new = insert(IdentifiedLine).values(sorted(rows, key=lambda row: str(row["name"])))
    changed = ("food_id", "category", "food_name", "variant", "model")
    await db.execute(
        new.on_conflict_do_update(
            index_elements=[IdentifiedLine.till, IdentifiedLine.name],
            set_={column: new.excluded[column] for column in changed}
            | {"identified_at": func.now()},
            where=IdentifiedLine.food_id.not_in(catalog_food_ids()),
        )
    )
    await db.commit()


def _row(till: str, key: str, model: str, identified: Identified) -> dict[str, object]:
    row: dict[str, object] = {"till": till, "name": key, "model": model}
    row |= dict.fromkeys(("food_id", "category", "food_name", "variant"))
    match identified:
        case CatalogFoodAnswer(food, variant):
            return {**row, "food_id": built_in_food_id(food), "variant": variant}
        case NewFoodAnswer(category, name, variant):
            return {**row, "category": category, "food_name": name, "variant": variant}
        case NotCovered():
            return row


def _asked_keys(names: Iterable[str]) -> dict[str, str]:
    return {name: normalized_food_name(name) for name in names if len(name) <= MAX_ASKED_NAME}


async def stored_answers(db: AsyncSession, store: str, names: Iterable[str]) -> dict[str, Answer]:
    """What is already known about these printed names, by name. Asks nothing."""
    keys = _asked_keys(names)
    stored = await _stored(db, till_of(store), keys.values()) if keys else {}
    return {name: stored[key] for name, key in keys.items() if key in stored}


async def identify_lines(
    db: AsyncSession,
    identifier: Identifier,
    store: str,
    names: list[str],
    known: Mapping[str, Answer],
    *,
    lines: int,
    sure: int,
    deadline: float,
) -> dict[str, Answer]:
    """What the models say these printed names of a receipt are, by name, for those not among the
    `known` answers. Our own matching was `sure` of that many of the receipt's `lines`. A name
    without an answer is left out. Commits before it asks and after each model's answers, so no
    transaction or lock is held meanwhile and what the caller wrote is safe. That expires the
    loaded rows."""
    till = till_of(store)
    keys = _asked_keys(names)
    # One printed name for each key still open.
    missing = {key: name for name, key in keys.items() if name not in known}
    asked = Asked()
    started = anyio.current_time()
    answers: dict[str, Answer] = {}
    if missing:
        await db.commit()

        async def keep(found: Mapping[str, tuple[str, Identified]]) -> None:
            await _save(db, [_row(till, keys[name], *answer) for name, answer in found.items()])

        asked = await identifier.ask(store, list(missing.values()), deadline, keep)
    seconds = anyio.current_time() - started
    if asked.models:
        # Also without an answer of our own: another receipt may have got one meanwhile.
        stored = await _stored(db, till, missing)
        answers = {name: stored[key] for name, key in keys.items() if key in stored}
    logger.info(
        "Identified receipt lines",
        extra={
            "lines": lines,
            "sure": sure,
            "remembered": len(set(keys.values())) - len(missing),
            "asked": asked.lines if asked.models else 0,
            "answered": len(asked.answers),
            "model": ",".join(asked.models),
            "input_tokens": asked.input_tokens,
            "output_tokens": asked.output_tokens,
            "seconds": round(seconds, 2),
        },
    )
    return answers


@asynccontextmanager
async def identifier_for(
    settings: Settings, override: Identifier | None = None
) -> AsyncIterator[Identifier | None]:
    """Own the models' clients for one app lifespan. None when no model can be asked."""
    if override is not None:
        yield override
        return
    async with AsyncExitStack() as stack:
        models: dict[str, Asker] = {}
        for name in settings.identify_models:
            key = settings.gemini_api_key if name == "gemini" else settings.anthropic_api_key
            if key is None:
                logger.warning("IDENTIFY_MODELS names %s, but its API key is not set", name)
            elif name == "gemini":
                http = await stack.enter_async_context(httpx.AsyncClient(timeout=MODEL_SECONDS))
                models[gemini.MODEL] = partial(gemini.answer_text, http, key, SCHEMA)
            else:
                claude = await stack.enter_async_context(anthropic.AsyncAnthropic(api_key=key))
                models[haiku.MODEL] = partial(haiku.answer_text, claude, SCHEMA)
        yield Identifier(models) if models else None
