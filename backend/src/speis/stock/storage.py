from collections.abc import Sequence
from typing import Any
from uuid import UUID

from msgspec import structs
from sqlalchemy import and_, delete, func, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, LotRow, ShoppingEntryRow
from speis.stock.apply import Lot, LotKey
from speis.stock.commands import Rejected
from speis.stock.state import (
    LOT_FIELDS,
    SHOPPING_FIELDS,
    Context,
    ShoppingEntry,
    ShoppingKey,
)


async def require_food(db: AsyncSession, ctx: Context, food_id: UUID) -> Food:
    food = await db.scalar(
        select(Food)
        .where(
            Food.id == food_id,
            Food.visible_to(ctx.household_id),
        )
        .with_for_update(read=True, key_share=True)
    )
    if food is None:
        raise Rejected("food_not_found")
    return food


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
        return and_(
            ShoppingEntryRow.food_id == key.food_id,
            ShoppingEntryRow.variant.is_not_distinct_from(key.variant),
        )
    return func.lower(ShoppingEntryRow.text) == func.lower(key.text)


async def find_entry(db: AsyncSession, ctx: Context, key: ShoppingKey) -> ShoppingEntry | None:
    row = (
        await db.execute(
            select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
            .where(ShoppingEntryRow.household_id == ctx.household_id, _shopping_clause(key))
            .with_for_update()
        )
    ).one_or_none()
    return None if row is None else ShoppingEntry(**row._mapping)


async def write_entries(
    db: AsyncSession,
    ctx: Context,
    before: dict[ShoppingKey, ShoppingEntry | None],
    after: dict[ShoppingKey, ShoppingEntry | None],
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
    """Snapshot only changed keys. Delete before inserting so undo can move IDs across keys."""
    changes = [
        (key, before.get(key))
        for key in dict.fromkeys([*before, *after])
        if before.get(key) != after.get(key)
    ]
    ids = [old.id for _, old in changes if old is not None]
    if ids:
        await db.execute(
            delete(ShoppingEntryRow).where(
                ShoppingEntryRow.household_id == ctx.household_id, ShoppingEntryRow.id.in_(ids)
            )
        )
    for key, _ in changes:
        if (entry := after.get(key)) is not None:
            await db.execute(
                insert(ShoppingEntryRow).values(
                    household_id=ctx.household_id, **structs.asdict(entry)
                )
            )
    return changes


async def load_lots(db: AsyncSession, household_id: UUID) -> list[Lot]:
    rows = await db.execute(
        select(*(getattr(LotRow, name) for name in LOT_FIELDS))
        .where(LotRow.household_id == household_id)
        .order_by(LotRow.expires_on.asc().nulls_last(), LotRow.added_at)
    )
    return [Lot(**row._mapping) for row in rows]


async def load_shopping(db: AsyncSession, household_id: UUID) -> list[ShoppingEntry]:
    rows = await db.execute(
        select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
        .where(ShoppingEntryRow.household_id == household_id)
        .order_by(ShoppingEntryRow.added_at, ShoppingEntryRow.id)
    )
    return [ShoppingEntry(**row._mapping) for row in rows]
