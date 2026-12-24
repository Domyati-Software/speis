"""Remove a household food and optionally transfer it to its catalog match."""

from uuid import UUID

from msgspec import structs
from sqlalchemy import cast, func, or_, select, update
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    BarcodeAlias,
    EventRow,
    Food,
    FoodHabit,
    FoodPriceHabit,
    LotRow,
    ReceiptAlias,
    RecipeIngredient,
    ShoppingEntryRow,
    pack_size,
    stock_minimum,
)
from speis.foods.catalog import catalog_match, normalized_food_name
from speis.foods.predict import remember_shelf_lives
from speis.stock.apply import Lot, LotKey, merge
from speis.stock.commands import UNDOABLE, Rejected
from speis.stock.impact import MAX_RECENT_PRICES, lot_price, set_lot_price
from speis.stock.shopping import counted_units, merge_entries, shortfall
from speis.stock.state import (
    LOT_FIELDS,
    SHOPPING_FIELDS,
    Context,
    ShoppingEntry,
    ShoppingKey,
    stored_state,
)
from speis.stock.storage import (
    locked_habit,
    rebuild_recent_add_days,
    write_entries,
    write_lots,
)


def _unit(food: Food, habit: FoodHabit | None = None) -> str:
    if food.key is None and food.category == "leftovers":
        return "portion"
    return "piece" if pack_size(food, habit) is not None else "container"


async def _move_lots(
    db: AsyncSession,
    ctx: Context,
    source: Food,
    target: Food,
    source_habit: FoodHabit | None,
    target_habit: FoodHabit | None,
) -> tuple[set[LotKey], int]:
    rows = await db.execute(
        select(*(getattr(LotRow, name) for name in LOT_FIELDS))
        .where(LotRow.household_id == ctx.household_id, LotRow.food_id.in_([source.id, target.id]))
        .with_for_update()
    )
    lots = [Lot(**row._mapping) for row in rows]
    before = {lot.key: lot for lot in lots}
    after = {lot.key: lot for lot in lots if lot.food_id == target.id}
    moved_keys = set[LotKey]()
    for lot in lots:
        if lot.food_id != source.id:
            continue
        if _unit(source, source_habit) != _unit(target, target_habit):
            raise Rejected("incompatible_units")
        moved = structs.replace(lot, food_id=target.id)
        price = await lot_price(db, ctx.household_id, lot.key)
        if existing := after.get(moved.key):
            moved = merge(existing, moved)
            if price != await lot_price(db, ctx.household_id, moved.key):
                price = None
        after[moved.key] = moved
        moved_keys.add(moved.key)
        await set_lot_price(db, ctx.household_id, moved.key, price)
    await write_lots(db, ctx, before, after)
    return moved_keys, sum(counted_units(lot.units, lot.level) for lot in after.values())


async def _merge_habits(
    db: AsyncSession, ctx: Context, source: Food, target: Food
) -> FoodHabit | None:
    old = await locked_habit(db, ctx, source.id)
    current = await locked_habit(db, ctx, target.id)
    if _unit(source, old) != _unit(target, current):
        return current
    prices = await db.get(FoodPriceHabit, (ctx.household_id, source.id), with_for_update=True)
    if prices:
        known = await db.get(FoodPriceHabit, (ctx.household_id, target.id), with_for_update=True)
        if known is None:
            prices.food_id = target.id
        else:
            known.recent_unit_prices_cents = (
                prices.recent_unit_prices_cents + known.recent_unit_prices_cents
            )[-MAX_RECENT_PRICES:]
    if old is None:
        return current
    if current is None:
        old.food_id = target.id
        return old
    # Adding stock also creates a habit row with a default minimum.
    explicit = set(
        await db.scalars(
            select(EventRow.food_id)
            .where(
                EventRow.household_id == ctx.household_id,
                EventRow.food_id.in_([source.id, target.id]),
                EventRow.undone_by.is_(None),
                or_(
                    EventRow.kind == "set_min_quantity",
                    EventRow.payload["previous_min_quantity"].as_integer().is_not(None),
                    EventRow.payload[("habit", "min_quantity")].as_integer().is_not(None),
                ),
            )
            .distinct()
        )
    )
    if source.id in explicit and target.id not in explicit:
        current.min_quantity = old.min_quantity
    current.add_count += old.add_count
    if old.last_added_at and (
        not current.last_added_at or old.last_added_at > current.last_added_at
    ):
        current.last_added_at = old.last_added_at
        current.default_location_id = old.default_location_id
    recent = dict(current.recent_shelf_lives)
    for location, samples in old.recent_shelf_lives.items():
        recent[location] = remember_shelf_lives(samples, recent.get(location, []))
    current.recent_shelf_lives = recent
    current.recent_opened_days = remember_shelf_lives(
        old.recent_opened_days, current.recent_opened_days
    )
    current.fixed_shelf_lives = {**old.fixed_shelf_lives, **current.fixed_shelf_lives}
    current.pack_size = current.pack_size or old.pack_size
    current.variant_pack_sizes = {**old.variant_pack_sizes, **current.variant_pack_sizes}
    current.count_by_piece = (
        current.count_by_piece if current.count_by_piece is not None else old.count_by_piece
    )
    current.date_kind = current.date_kind or old.date_kind
    current.icon = current.icon or old.icon
    return current


def _combine_entries(a: ShoppingEntry, b: ShoppingEntry) -> ShoppingEntry:
    # Product replacement may not move part of a basket back onto the list.
    if (a.checked_at is None) != (b.checked_at is None):
        raise Rejected("shopping_conflict")
    return merge_entries(a, b)


async def _move_shopping(
    db: AsyncSession, ctx: Context, source: UUID, target: UUID, missing: int
) -> set[ShoppingKey]:
    rows = await db.execute(
        select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
        .where(
            ShoppingEntryRow.household_id == ctx.household_id,
            ShoppingEntryRow.food_id.in_([source, target]),
        )
        .order_by(ShoppingEntryRow.food_id == source)
        .with_for_update()
    )
    before: dict[ShoppingKey, ShoppingEntry | None] = {}
    after: dict[ShoppingKey, ShoppingEntry | None] = {}
    automatic = None
    for row in rows:
        entry = ShoppingEntry(**row._mapping)
        before[entry.key] = entry
        if (
            entry.auto
            and entry.variant is None
            and entry.checked_at is None
            and entry.claimed_by is None
        ):
            automatic = automatic or entry
            continue
        moved = structs.replace(entry, food_id=target)
        existing = after.get(moved.key)
        after[moved.key] = _combine_entries(existing, moved) if existing else moved
    key = ShoppingKey(target, None)
    if automatic and missing:
        requested = after.get(key)
        if requested is None:
            after[key] = structs.replace(automatic, food_id=target, quantity=missing)
        elif requested.checked_at is None and requested.claimed_by is None:
            after[key] = structs.replace(requested, quantity=max(requested.quantity, missing))
        elif requested.quantity < missing:
            # Recalculating demand must not silently change a claimed item or a basket.
            raise Rejected("shopping_conflict")
    await write_entries(db, ctx, before, after)
    return {
        k
        for k in before.keys() | after.keys()
        if k.food_id == target and before.get(k) != after.get(k)
    }


async def _protect_snapshots(
    db: AsyncSession, ctx: Context, source: UUID, lots: set[LotKey], shopping: set[ShoppingKey]
) -> None:
    ids = {source, *(key.food_id for key in lots), *(key.food_id for key in shopping)}
    events = await db.scalars(
        select(EventRow)
        .where(
            EventRow.household_id == ctx.household_id,
            EventRow.kind.in_(UNDOABLE),
            EventRow.undone_by.is_(None),
            or_(
                *(
                    EventRow.payload.path_exists(
                        cast(f'$.**.food_id ? (@ == "{food_id}")', JSONPATH)
                    )
                    for food_id in ids
                )
            ),
        )
        .with_for_update()
    )
    for event in events:
        snapshot = stored_state(event.payload)
        if (
            (event.food_id == source and snapshot.habit is not None)
            or any(key.food_id == source or key in lots for key, _ in snapshot.lots)
            or any(key.food_id == source or key in lots for key, _ in snapshot.prices)
            or any(key.food_id == source or key in shopping for key, _ in snapshot.shopping)
            or any(state and state.food_id == source for _, state in snapshot.links)
        ):
            event.payload = {**event.payload, "merged_snapshot": True}


def _valid_replacement(ctx: Context, source: Food, target: Food) -> bool:
    if target.id == source.id:
        return False
    matched_catalog = catalog_match(source.name_de)
    if target.key is not None:
        return matched_catalog == target.id
    return (
        matched_catalog is None
        and target.household_id == ctx.household_id
        and normalized_food_name(source.name_de) == normalized_food_name(target.name_de)
    )


async def delete_food(db: AsyncSession, ctx: Context, source: Food, target: Food | None) -> None:
    if target is None:
        for model in (LotRow, ShoppingEntryRow, RecipeIngredient):
            if await db.scalar(
                select(model.food_id)
                .where(model.household_id == ctx.household_id, model.food_id == source.id)
                .limit(1)
            ):
                raise Rejected("food_in_use")
        await _protect_snapshots(db, ctx, source.id, set(), set())
    else:
        if not _valid_replacement(ctx, source, target):
            raise Rejected("invalid_entry")
        conflict = (
            select(RecipeIngredient.recipe_id)
            .where(
                RecipeIngredient.household_id == ctx.household_id,
                RecipeIngredient.food_id.in_([source.id, target.id]),
            )
            .group_by(RecipeIngredient.recipe_id)
            .having(func.count() > 1)
        )
        if await db.scalar(conflict.limit(1)):
            raise Rejected("recipe_conflict")
        source_habit = await locked_habit(db, ctx, source.id)
        target_habit = await locked_habit(db, ctx, target.id)
        lots, left = await _move_lots(db, ctx, source, target, source_habit, target_habit)
        habit = await _merge_habits(db, ctx, source, target)
        missing = shortfall(stock_minimum(target, habit), pack_size(target, habit) or 1, left)
        shopping = await _move_shopping(db, ctx, source.id, target.id, missing)
        await _protect_snapshots(db, ctx, source.id, lots, shopping)
        for model in (RecipeIngredient, BarcodeAlias, ReceiptAlias, EventRow):
            statement = update(model).where(
                model.household_id == ctx.household_id, model.food_id == source.id
            )
            if model is BarcodeAlias and _unit(source) != _unit(target):
                statement = statement.values(pack_size=None)
            await db.execute(statement.values(food_id=target.id))
        await rebuild_recent_add_days(db, ctx, target.id, create_if_missing=True)
    await db.delete(source)
