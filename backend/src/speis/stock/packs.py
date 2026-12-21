"""Bulk-pack capacity resolution, pack-size edits, and pack/piece mode conversions."""

from collections.abc import Awaitable, Callable, Sequence
from math import ceil
from typing import Any
from uuid import UUID

from msgspec import structs
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, LotRow, pack_size, variant_pack_size
from speis.stock.apply import (
    MAX_UNITS,
    Discard,
    Lot,
    LotKey,
    UseUp,
    pack_units,
    repack,
    total_units,
)
from speis.stock.commands import Rejected, SetPackSize
from speis.stock.state import LOT_FIELDS, Context, HabitBefore, PackSettings, Record
from speis.stock.storage import locked_habit, require_food, write_lots

UpsertHabit = Callable[..., Awaitable[None]]


def effective_pack_size(food: Food, habit: FoodHabit | None, variant: str | None) -> int | None:
    """Resolved pieces-per-pack for `food` (and `variant`), with household/catalog fallback."""
    fallback = (habit.pack_size if habit else None) or food.pack_size
    return variant_pack_size(food, habit, variant, fallback)


async def validate_bottle_removal(db: AsyncSession, ctx: Context, command: UseUp | Discard) -> None:
    """Reject per-bottle removal unless the lot is in whole-pack mode with a matching pack size."""
    if command.bottle_pack_size is None:
        return
    food = await require_food(db, ctx, command.lot.food_id)
    habit = await locked_habit(db, ctx, food.id)
    size = effective_pack_size(food, habit, command.lot.variant) or 1
    if pack_size(food, habit) is not None or size != command.bottle_pack_size:
        raise Rejected("incompatible_units")


async def lot_capacities(
    db: AsyncSession, ctx: Context, keys: Sequence[LotKey]
) -> dict[LotKey, int]:
    """Whole-pack capacities for every touched lot key, fetching each distinct food once."""
    foods: dict[UUID, tuple[Food, FoodHabit | None]] = {}
    capacities: dict[LotKey, int] = {}
    for key in keys:
        if key.food_id not in foods:
            food = await require_food(db, ctx, key.food_id)
            habit = await locked_habit(db, ctx, key.food_id)
            foods[key.food_id] = (food, habit)
        food, habit = foods[key.food_id]
        if pack_size(food, habit) is None:
            capacity = effective_pack_size(food, habit, key.variant)
            if capacity and capacity > 1:
                capacities[key] = capacity
    return capacities


async def _lock_food_lots(
    db: AsyncSession, ctx: Context, food_id: UUID, *, variant: str | None = None
) -> dict[LotKey, Lot]:
    stmt = select(*(getattr(LotRow, name) for name in LOT_FIELDS)).where(
        LotRow.household_id == ctx.household_id,
        LotRow.food_id == food_id,
    )
    if variant is not None:
        stmt = stmt.where(LotRow.variant == variant)
    rows = await db.execute(stmt.with_for_update())
    return {lot.key: lot for lot in (Lot(**row._mapping) for row in rows)}


async def _resize_pack(
    db: AsyncSession,
    ctx: Context,
    food: Food,
    habit: FoodHabit | None,
    prev_pack: int | None,
    command: SetPackSize,
    previous: HabitBefore,
    upsert_habit: UpsertHabit,
) -> Record:
    if command.pack_size is None:
        raise Rejected("invalid_entry")
    old_size = effective_pack_size(food, habit, command.variant)
    lots_before: list[tuple[LotKey, Lot | None]] = []
    if prev_pack is None and old_size is not None and old_size != command.pack_size:
        before = await _lock_food_lots(db, ctx, food.id, variant=command.variant)
        overrides = habit.variant_pack_sizes if habit else {}
        after = {
            key: lot
            if command.variant is None and lot.variant in overrides
            else repack(lot, old_size, command.pack_size)
            for key, lot in before.items()
        }
        if before:
            await write_lots(db, ctx, before, after)
            lots_before = list(before.items())
    values: dict[str, Any] = {}
    if command.variant is not None:
        variant_packs = dict(habit.variant_pack_sizes) if habit else {}
        variant_packs[command.variant] = command.pack_size
        values["variant_pack_sizes"] = variant_packs
    else:
        values["pack_size"] = command.pack_size
        if food.household_id == ctx.household_id and prev_pack is not None:
            food.pack_size = command.pack_size
    await upsert_habit(db, ctx, food.id, **values)
    return Record(food_id=food.id, lots=lots_before, habit=previous)


async def _switch_pack_mode(
    db: AsyncSession,
    ctx: Context,
    food: Food,
    habit: FoodHabit | None,
    prev_pack: int | None,
    command: SetPackSize,
    previous: HabitBefore,
    upsert_habit: UpsertHabit,
) -> Record:
    next_pack = command.pack_size
    if food.household_id == ctx.household_id:
        food.pack_size = next_pack

    values: dict[str, Any] = {"count_by_piece": next_pack is not None}
    if next_pack is not None:
        values["pack_size"] = next_pack

    lots_before: list[tuple[LotKey, Lot | None]] = []
    if (prev_pack is None) != (next_pack is None):
        before = await _lock_food_lots(db, ctx, food.id)
        after: dict[LotKey, Lot] = {}
        for key, lot in before.items():
            if prev_pack is not None and next_pack is None:
                per_pack = variant_pack_size(food, habit, lot.variant, prev_pack) or prev_pack
                units, missing = pack_units(lot.units, per_pack)
                after[key] = structs.replace(
                    lot, units=units, missing_bottles=missing, bottle_pack_size=per_pack
                )
            elif prev_pack is None and next_pack is not None:
                per_pack = variant_pack_size(food, habit, lot.variant, next_pack) or next_pack
                after[key] = structs.replace(
                    lot,
                    units=total_units(lot, per_pack),
                    missing_bottles=0,
                    bottle_pack_size=1,
                    level="full",
                    opened_on=None,
                )
        if before:
            await write_lots(db, ctx, before, after)
            lots_before = list(before.items())

        current_min = habit.min_quantity if habit else 1
        if current_min > 0:
            if prev_pack is not None and next_pack is None:
                values["min_quantity"] = ceil(current_min / prev_pack)
            elif prev_pack is None and next_pack is not None:
                values["min_quantity"] = min(MAX_UNITS, current_min * next_pack)

    await upsert_habit(db, ctx, food.id, **values)
    return Record(food_id=food.id, lots=lots_before, habit=previous)


async def set_pack_size(
    db: AsyncSession,
    ctx: Context,
    command: SetPackSize,
    *,
    upsert_habit: UpsertHabit,
) -> Record:
    food = await require_food(db, ctx, command.food_id)
    habit = await locked_habit(db, ctx, food.id)
    previous = HabitBefore(
        min_quantity=habit.min_quantity if habit else 1,
        pack_settings=PackSettings(
            pack_size=habit.pack_size if habit else None,
            count_by_piece=habit.count_by_piece if habit else None,
            variant_pack_sizes=dict(habit.variant_pack_sizes) if habit else {},
            food_pack_size=food.pack_size,
        ),
    )
    prev_pack = pack_size(food, habit)
    if command.variant is not None or command.keep_mode:
        return await _resize_pack(db, ctx, food, habit, prev_pack, command, previous, upsert_habit)
    return await _switch_pack_mode(db, ctx, food, habit, prev_pack, command, previous, upsert_habit)
