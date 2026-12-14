from collections.abc import Sequence
from datetime import datetime
from math import ceil
from typing import Any
from uuid import UUID

import msgspec
from msgspec import Struct, structs
from sqlalchemy import and_, delete, func, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import FoodHabit, LotRow, ShoppingEntryRow
from speis.domain import Level
from speis.stock.apply import Lot, LotKey
from speis.stock.commands import LinkSource
from speis.stock.impact import Price

LOT_FIELDS = Lot.__struct_fields__


class ShoppingKey(Struct, frozen=True):
    food_id: UUID | None
    text: str | None
    variant: str | None = None


class ShoppingEntry(Struct, kw_only=True):
    id: UUID
    food_id: UUID | None
    text: str | None
    quantity: int
    auto: bool
    added_by: UUID | None
    added_at: datetime
    checked_at: datetime | None
    checked_by: UUID | None
    # Events stored before claims have no `claimed_by`.
    claimed_by: UUID | None = None
    # Events stored before shopping variants have no `variant`.
    variant: str | None = None

    @property
    def key(self) -> ShoppingKey:
        return ShoppingKey(self.food_id, self.text, self.variant)


SHOPPING_FIELDS = ShoppingEntry.__struct_fields__


class LinkKey(Struct, frozen=True):
    """A barcode, or a receipt line's text, that the household linked to a food."""

    source: LinkSource
    key: str


class LinkState(Struct, kw_only=True):
    """What a link says. `food_id` None: the receipt line is not food. `pack_size` is a
    barcode's, `store` and `name` a receipt line's."""

    food_id: UUID | None
    variant: str | None
    linked_by: UUID | None
    linked_at: datetime
    picked: bool
    pack_size: int | None = None
    store: str | None = None
    name: str | None = None


class Context(Struct, frozen=True):
    household_id: UUID
    user_id: UUID


class StoredState(Struct):
    prices: list[tuple[LotKey, Price | None]] = msgspec.field(default_factory=list)
    lots: list[tuple[LotKey, Lot | None]] = msgspec.field(default_factory=list)
    shopping: list[tuple[ShoppingKey, ShoppingEntry | None]] = msgspec.field(default_factory=list)
    links: list[tuple[LinkKey, LinkState | None]] = msgspec.field(default_factory=list)


def _key_clause(key: LotKey) -> Any:
    return and_(
        LotRow.food_id == key.food_id,
        LotRow.location_id == key.location_id,
        LotRow.expires_on.is_not_distinct_from(key.expires_on),
        LotRow.variant.is_not_distinct_from(key.variant),
    )


async def lock_lots(db: AsyncSession, ctx: Context, keys: Sequence[LotKey]) -> dict[LotKey, Lot]:
    rows = await db.execute(
        select(*(getattr(LotRow, name) for name in LOT_FIELDS))
        .where(LotRow.household_id == ctx.household_id, or_(*(_key_clause(k) for k in keys)))
        .with_for_update()
    )
    lots = [Lot(**row._mapping) for row in rows]
    return {lot.key: lot for lot in lots}


async def write_lots(
    db: AsyncSession,
    ctx: Context,
    before: dict[LotKey, Lot],
    after: dict[LotKey, Lot],
) -> None:
    keys = list(dict.fromkeys([*before, *after]))
    for key in keys:
        if key in before and key not in after:
            await db.execute(
                delete(LotRow).where(LotRow.household_id == ctx.household_id, _key_clause(key))
            )
    for key in keys:
        old, new = before.get(key), after.get(key)
        if old is not None and new is not None and old != new:
            await db.execute(
                update(LotRow)
                .where(LotRow.household_id == ctx.household_id, _key_clause(key))
                .values(**structs.asdict(new))
            )
    inserts = [
        {"household_id": ctx.household_id, **structs.asdict(after[key])}
        for key in keys
        if key in after and key not in before
    ]
    if inserts:
        await db.execute(insert(LotRow), inserts)


async def locked_habit(db: AsyncSession, ctx: Context, food_id: UUID) -> FoodHabit | None:
    return await db.scalar(
        select(FoodHabit)
        .where(FoodHabit.household_id == ctx.household_id, FoodHabit.food_id == food_id)
        .with_for_update()
    )


def _shopping_clause(key: ShoppingKey) -> Any:
    if key.food_id is not None:
        variant_clause = (
            ShoppingEntryRow.variant.is_(None)
            if key.variant is None
            else ShoppingEntryRow.variant == key.variant
        )
        return and_(ShoppingEntryRow.food_id == key.food_id, variant_clause)
    return func.lower(ShoppingEntryRow.text) == (key.text or "").lower()


async def find_entry(db: AsyncSession, ctx: Context, key: ShoppingKey) -> ShoppingEntry | None:
    row = (
        await db.execute(
            select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
            .where(ShoppingEntryRow.household_id == ctx.household_id, _shopping_clause(key))
            .with_for_update()
        )
    ).one_or_none()
    return None if row is None else ShoppingEntry(**row._mapping)


def counted_units(units: int, level: Level) -> int:
    """The units of a lot that count toward its food's minimum: a nearly empty opened unit does
    not."""
    return units - 1 if level == "low" else units


def shortfall(min_quantity: int, pack: int, left: int) -> int:
    """The packs to buy to get back to `min_quantity` units with `left` units at home. A unit is a
    piece for a food counted by the piece, else a container, and a pack holds `pack` units."""
    return ceil(max(0, min_quantity - left) / pack)


async def write_entries(
    db: AsyncSession,
    ctx: Context,
    before: dict[ShoppingKey, ShoppingEntry | None],
    after: dict[ShoppingKey, ShoppingEntry | None],
) -> None:
    for key, old in before.items():
        if old is not None and after.get(key) != old:
            await db.execute(
                delete(ShoppingEntryRow).where(
                    ShoppingEntryRow.household_id == ctx.household_id, _shopping_clause(key)
                )
            )
    for key, entry in after.items():
        if entry is not None and before.get(key) != entry:
            await db.execute(
                insert(ShoppingEntryRow).values(
                    household_id=ctx.household_id, **structs.asdict(entry)
                )
            )
