"""Household shopping entries and pack-based restocking."""

from collections.abc import Sequence
from datetime import datetime
from math import ceil
from typing import Any
from uuid import UUID, uuid4

from msgspec import structs
from sqlalchemy import and_, delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, LotRow, ShoppingEntryRow, pack_size
from speis.domain import Level
from speis.stock.commands import (
    Purchase,
    Rejected,
    ShoppingAdd,
    ShoppingCheck,
    ShoppingClaim,
    ShoppingCommand,
    ShoppingRemove,
    ShoppingSetQuantity,
    ShoppingSetVariant,
)
from speis.stock.state import (
    SHOPPING_FIELDS,
    Context,
    Record,
    ShoppingEntry,
    ShoppingKey,
    require_food,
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


async def _find_entry(db: AsyncSession, ctx: Context, key: ShoppingKey) -> ShoppingEntry | None:
    row = (
        await db.execute(
            select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
            .where(ShoppingEntryRow.household_id == ctx.household_id, _shopping_clause(key))
            .with_for_update()
        )
    ).one_or_none()
    return None if row is None else ShoppingEntry(**row._mapping)


async def replace_entries(
    db: AsyncSession, ctx: Context, changes: Sequence[tuple[ShoppingKey, ShoppingEntry | None]]
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
    """Applies shopping changes in two phases (deletes before inserts), so moving or undoing an
    entry across keys never collides on primary key."""
    recorded: list[tuple[ShoppingKey, ShoppingEntry | None]] = []
    to_delete: list[ShoppingKey] = []
    to_insert: list[ShoppingEntry] = []
    for key, entry in changes:
        before = await _find_entry(db, ctx, key)
        recorded.append((key, before))
        if before == entry:
            continue
        if before is not None:
            to_delete.append(key)
        if entry is not None:
            to_insert.append(entry)
    for key in to_delete:
        await db.execute(
            delete(ShoppingEntryRow).where(
                ShoppingEntryRow.household_id == ctx.household_id, _shopping_clause(key)
            )
        )
    for entry in to_insert:
        await db.execute(
            insert(ShoppingEntryRow).values(household_id=ctx.household_id, **structs.asdict(entry))
        )
    return recorded


async def fulfil_shopping(
    db: AsyncSession, ctx: Context, food_id: UUID, units: int, variant: str | None = None
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
    """Unpacking a food that is on the list takes it off, or lowers its quantity. `units` counts
    packs: the list counts the boxes of eggs, not the eggs. Matches the exact variant first, then
    falls back to a generic entry for the same food."""
    key = ShoppingKey(food_id, None, variant)
    entry = await _find_entry(db, ctx, key)
    if entry is None and variant is not None:
        key = ShoppingKey(food_id, None, None)
        entry = await _find_entry(db, ctx, key)
    if entry is None:
        return []
    remaining = entry.quantity - units
    return await replace_entries(
        db,
        ctx,
        [(key, structs.replace(entry, quantity=remaining) if remaining > 0 else None)],
    )


def counted_units(units: int, level: Level) -> int:
    """The units of a lot that count toward its food's minimum: a nearly empty opened unit does
    not."""
    return units - 1 if level == "low" else units


def shortfall(min_quantity: int, pack: int, left: int) -> int:
    """The packs to buy to get back to `min_quantity` units with `left` units at home. A unit is a
    piece for a food counted by the piece, else a container, and a pack holds `pack` units."""
    return ceil(max(0, min_quantity - left) / pack)


def _added(
    ctx: Context, command: ShoppingAdd, entry: ShoppingEntry | None, text: str | None
) -> ShoppingEntry:
    return (
        structs.replace(
            entry,
            quantity=entry.quantity + command.quantity,
            checked_at=None,
            checked_by=None,
        )
        if entry is not None
        else ShoppingEntry(
            id=command.id,
            food_id=command.food_id,
            variant=command.variant,
            text=text,
            quantity=command.quantity,
            auto=False,
            added_by=ctx.user_id,
            added_at=command.occurred_at,
            checked_at=None,
            checked_by=None,
        )
    )


async def restock(
    db: AsyncSession,
    ctx: Context,
    food: Food,
    at: datetime,
    purchase: Purchase | None = None,
    *,
    check_minimum: bool = True,
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
    """Apply the purchase and the final shortfall once, preserving existing requests."""
    food_id = food.id
    missing = 0
    if check_minimum:
        habit = await db.get(FoodHabit, (ctx.household_id, food_id), populate_existing=True)
        lots = await db.execute(
            select(LotRow.units, LotRow.level).where(
                LotRow.household_id == ctx.household_id, LotRow.food_id == food_id
            )
        )
        left = sum(counted_units(units, level) for units, level in lots)
        missing = shortfall(habit.min_quantity if habit else 1, pack_size(food, habit) or 1, left)
    if not missing and not purchase:
        return []
    generic = ShoppingKey(food_id, None)
    entry = await _find_entry(db, ctx, generic)
    if entry and entry.checked_at is not None:
        missing = 0
    changes: list[tuple[ShoppingKey, ShoppingEntry | None]] = []
    requested = entry.quantity if entry else 0
    if purchase:
        variant = purchase.variant
        key = ShoppingKey(food_id, None, variant)
        target = await _find_entry(db, ctx, key) if variant else entry
        # A specific purchase covers part of the deficit without replacing a generic request.
        separate = variant is not None and entry is not None
        quantity = purchase.packs if separate else max(purchase.packs, missing - requested)
        add = ShoppingAdd(
            id=uuid4(), occurred_at=at, food_id=food_id, variant=variant, quantity=quantity
        )
        new = _added(ctx, add, target, None)
        if missing and not target and not separate:
            new.auto = True
            new.added_by = None
        changes.append((key, new))
        missing = max(0, missing - purchase.packs) if separate else 0
    if missing > requested:
        new = (
            structs.replace(entry, quantity=missing)
            if entry
            else ShoppingEntry(
                id=uuid4(),
                food_id=food_id,
                text=None,
                quantity=missing,
                auto=True,
                added_by=None,
                added_at=at,
                checked_at=None,
                checked_by=None,
            )
        )
        changes.append((generic, new))
    return await replace_entries(db, ctx, changes)


def _claimed(entry: ShoppingEntry, user_id: UUID, *, claimed: bool) -> ShoppingEntry:
    """An entry in the basket needs nobody to get it, and only the member who claimed an entry
    lets it go."""
    if entry.checked_at is not None:
        return entry
    if claimed:
        return structs.replace(entry, claimed_by=user_id)
    if entry.claimed_by == user_id:
        return structs.replace(entry, claimed_by=None)
    return entry


async def shopping(db: AsyncSession, ctx: Context, command: ShoppingCommand) -> Record:
    if isinstance(command, ShoppingSetVariant):
        await require_food(db, ctx, command.food_id)
        old_key = ShoppingKey(command.food_id, None, command.variant)
        entry = await _find_entry(db, ctx, old_key)
        if entry is None or command.variant == command.new_variant:
            return Record(food_id=command.food_id)
        new_key = ShoppingKey(command.food_id, None, command.new_variant)
        target = await _find_entry(db, ctx, new_key)
        merged = (
            structs.replace(
                target,
                quantity=target.quantity + entry.quantity,
                checked_at=None
                if (target.checked_at is None or entry.checked_at is None)
                else target.checked_at,
                checked_by=None
                if (target.checked_at is None or entry.checked_at is None)
                else target.checked_by,
            )
            if target is not None
            else structs.replace(entry, id=uuid4(), variant=command.new_variant)
        )
        return Record(
            food_id=command.food_id,
            shopping=await replace_entries(db, ctx, [(old_key, None), (new_key, merged)]),
        )
    text = command.text.strip() if command.text is not None else None
    if (command.food_id is None) == (text is None) or text == "":
        raise Rejected("invalid_entry")
    if command.food_id is None and command.variant is not None:
        raise Rejected("invalid_entry")
    if command.food_id is not None:
        await require_food(db, ctx, command.food_id)
    key = ShoppingKey(command.food_id, text, command.variant)
    entry = await _find_entry(db, ctx, key)
    match command:
        case ShoppingAdd():
            new = _added(ctx, command, entry, text)
        case ShoppingCheck():
            new = entry and (
                structs.replace(
                    entry, checked_at=command.occurred_at, checked_by=ctx.user_id, claimed_by=None
                )
                if command.checked
                else structs.replace(entry, checked_at=None, checked_by=None)
            )
        case ShoppingClaim():
            new = entry and _claimed(entry, ctx.user_id, claimed=command.claimed)
        case ShoppingSetQuantity():
            new = entry and structs.replace(entry, quantity=command.quantity)
        case ShoppingRemove():
            new = None
    return Record(food_id=command.food_id, shopping=await replace_entries(db, ctx, [(key, new)]))
