from collections.abc import Mapping, Sequence
from math import ceil
from typing import Any
from uuid import UUID, uuid4

import msgspec
from msgspec import structs
from sqlalchemy import delete, exists, func, insert, literal, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import (
    EventRow,
    Food,
    FoodCategory,
    FoodHabit,
    FoodTerm,
    Location,
    LotRow,
    pack_size,
    variant_pack_size,
)
from speis.domain import EventSource
from speis.foods.catalog import built_in_categories, tile_label, valid_food_icons
from speis.foods.predict import remember_shelf_lives, resolve, shelf_life_layers
from speis.foods.terms import insert_terms
from speis.households.service import lock_member_household
from speis.receipts.lines import receipt_text
from speis.recipes.commands import DeleteRecipe, SaveRecipe
from speis.recipes.service import delete_recipe, save_recipe
from speis.stock.apply import (
    MAX_UNITS,
    Add,
    Confirm,
    Discard,
    Freeze,
    Gone,
    Lot,
    LotCommand,
    LotKey,
    Move,
    SetExpiry,
    SetFood,
    SetLevel,
    SetVariant,
    UseUp,
    apply,
    learned_date_kind,
    learned_shelf_life,
    repack,
    touched_keys,
)
from speis.stock.commands import (
    UNDOABLE,
    AvoidDuplicate,
    CheckStock,
    Command,
    CommandResult,
    CreateCategory,
    CreateFood,
    DeleteFood,
    ForgetShelfLife,
    LotEdit,
    Rejected,
    RenameFood,
    SetFoodIcon,
    SetMinQuantity,
    SetPackSize,
    SetShelfLife,
    ShoppingCommand,
    Undo,
)
from speis.stock.food_migration import delete_food
from speis.stock.impact import (
    Price,
    household_locale_settings,
    lot_price,
    record_avoided_duplicate_impact,
    record_event_impact,
    remember_receipt_price,
    set_lot_price,
)
from speis.stock.links import LinkCommand, change_link, link_key, relink, replace_link
from speis.stock.shopping import fulfil_shopping, replace_entries, restock, shopping
from speis.stock.state import (
    LOT_FIELDS,
    Context,
    HabitBefore,
    PackSettings,
    Record,
    StoredState,
    stored_state,
)
from speis.stock.storage import lock_lots, locked_habit, require_food, write_lots


def _resource(command: Command) -> str | None:
    """All lots, habits and shopping variants for a food change together."""
    if isinstance(command, SetFood | Undo | DeleteFood):
        return None  # Reassigning, merging and restoring can touch other resources.
    if isinstance(
        command,
        Add
        | CheckStock
        | AvoidDuplicate
        | ShoppingCommand
        | RenameFood
        | SetFoodIcon
        | SetMinQuantity
        | SetPackSize,
    ):
        return str(command.food_id) if command.food_id else "free-text"
    if isinstance(command, LotCommand):
        return str(command.lot.food_id)
    if isinstance(command, CreateFood):
        return str(command.id)
    if isinstance(command, SaveRecipe | DeleteRecipe):
        return f"recipe:{command.recipe_id}"
    if isinstance(command, LinkCommand):
        key = link_key(command)
        return f"{key.source}:{key.key}"
    return None


async def run_commands(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    commands: Sequence[Command],
    *,
    source: EventSource = "app",
) -> list[CommandResult]:
    """Applies commands in order, each once. A command id seen before is a duplicate."""
    resources = {_resource(command) for command in commands}
    resource = resources.pop() if len(resources) == 1 else None
    await lock_member_household(db, household_id, user_id, resource=resource)
    ctx = Context(household_id, user_id)
    results: list[CommandResult] = []
    for command in commands:
        if command.occurred_at.tzinfo is None:
            results.append(CommandResult(command.id, "rejected", "invalid_entry"))
            continue
        savepoint = await db.begin_nested()
        inserted = await db.scalar(
            pg_insert(EventRow)
            .values(
                id=command.id,
                household_id=household_id,
                user_id=user_id,
                source=source,
                kind=command.__struct_config__.tag,
                payload={},
                occurred_at=command.occurred_at,
            )
            .on_conflict_do_nothing()
            .returning(EventRow.id)
        )
        if inserted is None:
            await savepoint.commit()
            results.append(CommandResult(command.id, "duplicate", None))
            continue
        try:
            record = await _handle(db, ctx, command)
        except Rejected as rejection:
            await savepoint.rollback()
            results.append(CommandResult(command.id, "rejected", rejection.reason))
            continue
        await db.execute(
            update(EventRow)
            .where(EventRow.household_id == household_id, EventRow.id == command.id)
            .values(
                payload=record.payload(command),
                food_id=record.food_id,
                units=record.units,
                lot_expires_on=record.lot_expires_on,
            )
        )
        await savepoint.commit()
        results.append(CommandResult(command.id, "applied", None, record.saving))
    return results


async def _handle(db: AsyncSession, ctx: Context, command: Command) -> Record:
    if isinstance(command, ShoppingCommand):
        return await shopping(db, ctx, command)
    if isinstance(command, LinkCommand):
        return await change_link(db, ctx, command)
    match command:
        case CreateCategory():
            return await _create_category(db, ctx, command)
        case CreateFood():
            return await _create_food(db, ctx, command)
        case RenameFood():
            return await _rename_food(db, ctx, command)
        case SetFoodIcon():
            return await _set_food_icon(db, ctx, command)
        case DeleteFood():
            source = await _require_own_food(db, ctx, command.food_id)
            target = (
                await require_food(db, ctx, command.replacement_id)
                if command.replacement_id
                else None
            )
            await delete_food(db, ctx, source, target)
            return Record(food_id=command.replacement_id)
        case SetPackSize():
            return await _set_pack_size(db, ctx, command)
        case ForgetShelfLife():
            return await _forget_shelf_life(db, ctx, command)
        case SetShelfLife():
            return await _set_shelf_life(db, ctx, command)
        case SetMinQuantity():
            food = await require_food(db, ctx, command.food_id)
            habit = await locked_habit(db, ctx, food.id)
            previous = habit.min_quantity if habit else 1
            await _upsert_habit(db, ctx, food.id, min_quantity=command.min_quantity)
            return Record(
                food_id=food.id,
                habit=HabitBefore(min_quantity=previous),
                shopping=await restock(db, ctx, food, command.occurred_at),
            )
        case CheckStock():
            return await _check_stock(db, ctx, command)
        case AvoidDuplicate():
            food = await require_food(db, ctx, command.food_id)
            saving = await record_avoided_duplicate_impact(db, ctx.household_id, food, command)
            return Record(food_id=food.id, units=command.units, saving=saving)
        case SaveRecipe():
            await save_recipe(db, ctx.household_id, command)
            return Record()
        case DeleteRecipe():
            await delete_recipe(db, ctx.household_id, command)
            return Record()
        case Undo():
            return await _undo(db, ctx, command)
        case _:
            return await _lot_command(db, ctx, command)


async def _require_own_food(db: AsyncSession, ctx: Context, food_id: UUID) -> Food:
    """A custom food of this household: catalog foods cannot be changed."""
    food = await db.scalar(
        select(Food)
        .where(Food.id == food_id, Food.household_id == ctx.household_id)
        .with_for_update()
    )
    if food is None:
        raise Rejected("food_not_found")
    return food


async def _require_location(db: AsyncSession, ctx: Context, location_id: UUID) -> Location:
    location = await db.scalar(
        select(Location).where(
            Location.id == location_id, Location.household_id == ctx.household_id
        )
    )
    if location is None:
        raise Rejected("location_not_found")
    return location


async def _replace_lots(
    db: AsyncSession, ctx: Context, states: Sequence[tuple[LotKey, Lot | None]]
) -> list[tuple[LotKey, Lot | None]]:
    keys = [key for key, _ in states]
    before = await lock_lots(db, ctx, keys)
    after = {key: lot for key, lot in states if lot is not None}
    await write_lots(db, ctx, before, after)
    return [(key, before.get(key)) for key in keys]


async def _lot_command(db: AsyncSession, ctx: Context, command: LotCommand) -> Record:
    needs_review = False
    match command:
        case Add():
            # The units arrived whatever the code says, so a code no link could use is dropped.
            if command.barcode is not None and not is_valid_barcode(command.barcode):
                command = structs.replace(command, barcode=None)
            if command.receipt_text is not None:
                command = structs.replace(
                    command, receipt_text=receipt_text(command.receipt_text) or None
                )
            food = await require_food(db, ctx, command.food_id)
            location = await _require_location(db, ctx, command.location_id)
            habit = await locked_habit(db, ctx, command.food_id)
            if command.expires_on is None:
                needs_review = resolve(shelf_life_layers(food, habit, location)) is None
            await _remember_add(db, ctx, command, habit)
        case Move() | Freeze():
            await _require_location(db, ctx, command.to_location_id)
        case SetFood() if command.food_id is not None:
            await require_food(db, ctx, command.food_id)
        case _:
            pass
    if isinstance(command, UseUp | Discard) and command.bottle_pack_size is not None:
        food = await require_food(db, ctx, command.lot.food_id)
        habit = await locked_habit(db, ctx, food.id)
        size = (
            variant_pack_size(
                food,
                habit,
                command.lot.variant,
                (habit.pack_size if habit else None) or food.pack_size,
            )
            or 1
        )
        if pack_size(food, habit) is not None or size != command.bottle_pack_size:
            raise Rejected("incompatible_units")
    keys = list(dict.fromkeys(touched_keys(command)))
    before = await lock_lots(db, ctx, keys)
    capacities: dict[LotKey, int] = {}
    for key in keys:
        item = await require_food(db, ctx, key.food_id)
        item_habit = await locked_habit(db, ctx, key.food_id)
        if pack_size(item, item_habit) is None:
            capacity = variant_pack_size(
                item,
                item_habit,
                key.variant,
                (item_habit.pack_size if item_habit else None) or item.pack_size,
            )
            if capacity and capacity > 1:
                capacities[key] = capacity
    outcome = apply(
        list(before.values()),
        command,
        ctx.user_id,
        needs_review=needs_review,
        capacities=capacities,
    )
    if not isinstance(command, Add) and command.lot not in before:
        # Even a no-op event references a food. Reject stale custom IDs before the FK write.
        await require_food(db, ctx, command.lot.food_id)
        return Record(food_id=command.lot.food_id, lot_expires_on=command.lot.expires_on)
    after = {lot.key: lot for lot in outcome.stock}
    await write_lots(db, ctx, before, after)
    source = command.lot if not isinstance(command, Add) else keys[0]
    changed = [key for key in keys if before.get(key) != after.get(key)]
    prices = {
        key: await lot_price(db, ctx.household_id, key) if key in before else None for key in keys
    }
    incoming = prices[source]
    record = Record(
        prices=[(key, prices[key]) for key in changed],
        food_id=source.food_id,
        units=outcome.units,
        lot_expires_on=source.expires_on,
        lots=[(key, before.get(key)) for key in changed],
    )
    if isinstance(command, SetExpiry) and (lot := before.get(command.lot)) is not None:
        await _remember_correction(db, ctx, lot, command)
    if isinstance(command, SetFood | SetVariant) and (lot := before.get(command.lot)) is not None:
        record.links = await relink(db, ctx, lot, command)
    if isinstance(command, Add):
        if command.unit_price_cents is not None:
            _, currency = await household_locale_settings(db, ctx.household_id)
            incoming = Price(command.unit_price_cents, currency)
            await remember_receipt_price(db, ctx.household_id, source, command.unit_price_cents)
        else:
            incoming = None
        packs = (
            command.units if command.pack_size is None else ceil(command.units / command.pack_size)
        )
        record.shopping = await fulfil_shopping(db, ctx, command.food_id, packs, command.variant)
    elif isinstance(command, UseUp | Freeze | Discard | Gone | SetLevel) and source in before:
        food = await require_food(db, ctx, source.food_id)
        if isinstance(command, UseUp | Freeze | Discard) and outcome.units > 0:
            tag = command.__struct_config__.tag
            assert isinstance(tag, str)
            await record_event_impact(
                db,
                ctx.household_id,
                command.id,
                tag,
                food,
                source,
                outcome.units,
                command.occurred_at,
                incoming,
                bottle_pack_size=command.bottle_pack_size
                if isinstance(command, UseUp | Discard)
                else None,
            )
        if isinstance(command, UseUp | Discard | Gone | SetLevel):
            record.shopping = await restock(db, ctx, food, command.occurred_at)
    for key, old_price in record.prices:
        if key not in after:
            price = None
        elif (key != source or isinstance(command, Add)) and (
            key not in before or after[key].units > before[key].units
        ):
            # A merged lot is exact only when every unit has the same receipt price.
            price = incoming if key not in before or incoming == old_price else None
            if key.food_id != source.food_id and incoming and incoming.source == "receipt":
                await remember_receipt_price(db, ctx.household_id, key, incoming.cents)
        else:
            continue
        if price != old_price:
            await set_lot_price(db, ctx.household_id, key, price)
    return record


async def _check_stock(db: AsyncSession, ctx: Context, command: CheckStock) -> Record:
    food = await require_food(db, ctx, command.food_id)
    keys = [edit.lot for edit in command.edits]
    if not keys or len(set(keys)) != len(keys) or any(key.food_id != food.id for key in keys):
        raise Rejected("invalid_entry")
    if command.expiry and (len(keys) != 1 or command.expiry.lot != keys[0]):
        raise Rejected("invalid_entry")
    if command.pack and (command.pack.food_id != food.id or not command.pack.keep_mode):
        raise Rejected("invalid_entry")
    before = await lock_lots(db, ctx, keys)
    for edit in command.edits:
        if edit.lot not in before or edit.removed > before[edit.lot].units:
            raise Rejected("stock_changed")
        if (edit.increase and edit.removed) or (edit.gone and (edit.eaten or edit.discarded)):
            raise Rejected("invalid_entry")
    record = Record(food_id=food.id, lots=[(key, before[key]) for key in keys])
    if command.minimum:
        habit = await locked_habit(db, ctx, food.id)
        previous = habit.min_quantity if habit else 1
        if previous != command.minimum.previous:
            raise Rejected("stock_changed")
        record.habit = HabitBefore(min_quantity=previous)
        await _upsert_habit(db, ctx, food.id, min_quantity=command.minimum.quantity)

    after = {}
    for edit in command.edits:
        lot = await _count_lot(db, ctx, command, food, before[edit.lot], edit, record)
        if lot is not None:
            after[edit.lot] = lot
    await write_lots(db, ctx, before, after)

    purchase = command.purchase
    if purchase and purchase.action == "skip":
        skip = AvoidDuplicate(
            id=uuid4(),
            occurred_at=command.occurred_at,
            food_id=food.id,
            variant=purchase.variant,
            units=purchase.packs,
        )
        await _effect(db, ctx, command, record, skip, skip.units)
        record.saving = await record_avoided_duplicate_impact(db, ctx.household_id, food, skip)
    elif purchase is None or purchase.action == "buy":
        record.shopping = await restock(
            db,
            ctx,
            food,
            command.occurred_at,
            purchase,
            check_minimum=bool(command.minimum or any(edit.removed for edit in command.edits)),
        )
    for detail in (command.expiry, command.pack):
        if detail is None:
            continue
        effect = await _handle(db, ctx, structs.replace(detail, occurred_at=command.occurred_at))
        known_lots = {key for key, _ in record.lots}
        record.lots.extend((key, lot) for key, lot in effect.lots if key not in known_lots)
        known_prices = {key for key, _ in record.prices}
        record.prices.extend(
            (key, price) for key, price in effect.prices if key not in known_prices
        )
        record.links.extend(effect.links)
        if effect.habit is not None:
            if record.habit is None:
                record.habit = effect.habit
            else:
                record.habit.pack_settings = effect.habit.pack_settings
    return record


async def _effect(
    db: AsyncSession,
    ctx: Context,
    parent: CheckStock,
    record: Record,
    command: UseUp | Discard | Gone | Confirm | AvoidDuplicate,
    units: int,
    lot: Lot | None = None,
) -> None:
    """Keep usage, waste and savings in the regular history. Only the parent owns undo."""
    payload = {"command": command, "parent_id": parent.id, "lots": [(lot.key, lot)] if lot else []}
    await db.execute(
        insert(EventRow).values(
            id=command.id,
            household_id=ctx.household_id,
            user_id=ctx.user_id,
            kind=command.__struct_config__.tag,
            occurred_at=command.occurred_at,
            food_id=parent.food_id,
            units=units,
            lot_expires_on=lot.expires_on if lot else None,
            payload=msgspec.to_builtins(payload),
        )
    )
    record.children.append(command.id)


async def _count_lot(
    db: AsyncSession,
    ctx: Context,
    parent: CheckStock,
    food: Food,
    lot: Lot,
    edit: LotEdit,
    record: Record,
) -> Lot | None:
    """A positive recount leaves pack purchases, price, dates and food habits alone."""
    price = await lot_price(db, ctx.household_id, lot.key) if edit.removed else None
    for kind, count in ((UseUp, edit.eaten), (Discard, edit.discarded), (Gone, edit.gone)):
        # Merged lots can exceed the legacy per-event limit. All chunks share one savepoint.
        while count:
            units = min(count, MAX_UNITS)
            count -= units
            removal = kind(id=uuid4(), occurred_at=parent.occurred_at, lot=lot.key, units=units)
            await _effect(db, ctx, parent, record, removal, units, lot)
            if isinstance(removal, UseUp | Discard):
                await record_event_impact(
                    db,
                    ctx.household_id,
                    removal.id,
                    "use_up" if isinstance(removal, UseUp) else "discard",
                    food,
                    lot.key,
                    units,
                    parent.occurred_at,
                    price,
                )
            remaining = apply([lot], removal, ctx.user_id).stock
            if not remaining:
                record.prices.append((lot.key, price))
                await set_lot_price(db, ctx.household_id, lot.key, None)
                return None
            lot = remaining[0]
    if edit.increase:
        lot = structs.replace(lot, units=lot.units + edit.increase)
    confirm = Confirm(id=uuid4(), occurred_at=parent.occurred_at, lot=lot.key)
    await _effect(db, ctx, parent, record, confirm, lot.units, lot)
    return apply([lot], confirm, ctx.user_id).stock[0]


async def _set_pack_size(db: AsyncSession, ctx: Context, command: SetPackSize) -> Record:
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
        if command.pack_size is None:
            raise Rejected("invalid_entry")
        old_size = variant_pack_size(
            food, habit, command.variant, (habit.pack_size if habit else None) or food.pack_size
        )
        lots_before: list[tuple[LotKey, Lot | None]] = []
        if prev_pack is None and old_size is not None and old_size != command.pack_size:
            stmt = select(*(getattr(LotRow, name) for name in LOT_FIELDS)).where(
                LotRow.household_id == ctx.household_id,
                LotRow.food_id == food.id,
            )
            if command.variant is not None:
                stmt = stmt.where(LotRow.variant == command.variant)
            rows = await db.execute(stmt.with_for_update())
            before = {lot.key: lot for lot in (Lot(**row._mapping) for row in rows)}
            overrides = habit.variant_pack_sizes if habit else {}
            after = {
                key: lot
                if command.variant is None and lot.variant in overrides
                else repack(lot, old_size, command.pack_size)
                for key, lot in before.items()
            }
            if before:
                await write_lots(db, ctx, before, after)
                lots_before = [(key, lot) for key, lot in before.items()]
        values: dict[str, Any] = {}
        if command.variant is not None:
            variant_packs = dict(habit.variant_pack_sizes) if habit else {}
            variant_packs[command.variant] = command.pack_size
            values["variant_pack_sizes"] = variant_packs
        else:
            values["pack_size"] = command.pack_size
            if food.household_id == ctx.household_id and prev_pack is not None:
                food.pack_size = command.pack_size
        await _upsert_habit(db, ctx, food.id, **values)
        return Record(food_id=food.id, lots=lots_before, habit=previous)

    next_pack = command.pack_size
    if food.household_id == ctx.household_id:
        food.pack_size = next_pack

    values: dict[str, Any] = {"count_by_piece": next_pack is not None}
    if next_pack is not None:
        values["pack_size"] = next_pack

    lots_before: list[tuple[LotKey, Lot | None]] = []
    if (prev_pack is None) != (next_pack is None):
        rows = await db.execute(
            select(*(getattr(LotRow, name) for name in LOT_FIELDS))
            .where(LotRow.household_id == ctx.household_id, LotRow.food_id == food.id)
            .with_for_update()
        )
        before = {lot.key: lot for lot in (Lot(**row._mapping) for row in rows)}
        after: dict[LotKey, Lot] = {}
        for key, lot in before.items():
            if prev_pack is not None and next_pack is None:
                per_pack = variant_pack_size(food, habit, lot.variant, prev_pack) or prev_pack
                after[key] = structs.replace(
                    lot,
                    units=ceil(lot.units / per_pack),
                    missing_bottles=(-lot.units) % per_pack,
                    bottle_pack_size=per_pack,
                )
            elif prev_pack is None and next_pack is not None:
                per_pack = variant_pack_size(food, habit, lot.variant, next_pack) or next_pack
                after[key] = structs.replace(
                    lot,
                    units=lot.units * per_pack - lot.missing_bottles,
                    missing_bottles=0,
                    bottle_pack_size=1,
                    level="full",
                    opened_on=None,
                )
        if before:
            await write_lots(db, ctx, before, after)
            lots_before = [(key, lot) for key, lot in before.items()]

        current_min = habit.min_quantity if habit else 1
        if current_min > 0:
            if prev_pack is not None and next_pack is None:
                values["min_quantity"] = ceil(current_min / prev_pack)
            elif prev_pack is None and next_pack is not None:
                values["min_quantity"] = min(MAX_UNITS, current_min * next_pack)

    await _upsert_habit(db, ctx, food.id, **values)
    return Record(food_id=food.id, lots=lots_before, habit=previous)


async def _upsert_habit(db: AsyncSession, ctx: Context, food_id: UUID, **values: Any) -> None:
    statement = pg_insert(FoodHabit).values(
        household_id=ctx.household_id, food_id=food_id, **values
    )
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[FoodHabit.household_id, FoodHabit.food_id],
            set_={name: statement.excluded[name] for name in values},
        )
    )


def _placed[T](places: Mapping[str, T], location_id: UUID, value: T | None) -> dict[str, T]:
    """A habit's values by location id, with this location's set, or dropped for None or []."""
    placed = {key: v for key, v in places.items() if key != str(location_id)}
    if value is not None and value != []:
        placed[str(location_id)] = value
    return placed


def _learned(recent: Mapping[str, list[int]], location_id: UUID, days: int) -> dict[str, list[int]]:
    return _placed(
        recent, location_id, remember_shelf_lives(recent.get(str(location_id), []), [days])
    )


async def _forget_shelf_life(db: AsyncSession, ctx: Context, command: ForgetShelfLife) -> Record:
    food = await require_food(db, ctx, command.food_id)
    habit = await locked_habit(db, ctx, food.id)
    recent = habit.recent_shelf_lives if habit else {}
    before = recent.get(str(command.location_id))
    if before is None:
        return Record(food_id=food.id)
    await _upsert_habit(
        db, ctx, food.id, recent_shelf_lives=_placed(recent, command.location_id, None)
    )
    return Record(
        food_id=food.id, habit=HabitBefore(recent_shelf_lives={command.location_id: before})
    )


async def _set_shelf_life(db: AsyncSession, ctx: Context, command: SetShelfLife) -> Record:
    food = await require_food(db, ctx, command.food_id)
    await _require_location(db, ctx, command.location_id)
    habit = await locked_habit(db, ctx, food.id)
    fixed = habit.fixed_shelf_lives if habit else {}
    before = fixed.get(str(command.location_id))
    if before == command.days:
        return Record(food_id=food.id)
    await _upsert_habit(
        db, ctx, food.id, fixed_shelf_lives=_placed(fixed, command.location_id, command.days)
    )
    return Record(
        food_id=food.id, habit=HabitBefore(fixed_shelf_lives={command.location_id: before})
    )


async def _restore_habit(
    db: AsyncSession, ctx: Context, food_id: UUID, before: HabitBefore
) -> None:
    """Puts back what an event changed. Dates typed since a forget stay, as the newest."""
    habit = await locked_habit(db, ctx, food_id)
    values: dict[str, Any] = {}
    if before.pack_settings is not None:
        settings = before.pack_settings
        values.update(
            pack_size=settings.pack_size,
            count_by_piece=settings.count_by_piece,
            variant_pack_sizes=settings.variant_pack_sizes,
        )
        food = await require_food(db, ctx, food_id)
        if food.household_id == ctx.household_id:
            food.pack_size = settings.food_pack_size
    if before.min_quantity is not None:
        values["min_quantity"] = before.min_quantity
    if before.recent_shelf_lives:
        recent = habit.recent_shelf_lives if habit else {}
        for location_id, days in before.recent_shelf_lives.items():
            restored = remember_shelf_lives(days, recent.get(str(location_id), []))
            recent = _placed(recent, location_id, restored)
        values["recent_shelf_lives"] = recent
    if before.fixed_shelf_lives:
        fixed = habit.fixed_shelf_lives if habit else {}
        for location_id, days in before.fixed_shelf_lives.items():
            fixed = _placed(fixed, location_id, days)
        values["fixed_shelf_lives"] = fixed
    await _upsert_habit(db, ctx, food_id, **values)


async def _remember_add(
    db: AsyncSession, ctx: Context, command: Add, habit: FoodHabit | None
) -> None:
    recent = habit.recent_shelf_lives if habit else {}
    if (days := learned_shelf_life(command)) is not None:
        recent = _learned(recent, command.location_id, days)
    variant_packs = dict(habit.variant_pack_sizes) if habit else {}
    if command.pack_size is not None and command.variant is not None:
        variant_packs[command.variant] = command.pack_size
    await _upsert_habit(
        db,
        ctx,
        command.food_id,
        default_location_id=command.location_id,
        recent_shelf_lives=recent,
        add_count=(habit.add_count if habit else 0) + 1,
        last_added_at=command.occurred_at,
        pack_size=command.pack_size or (habit.pack_size if habit else None),
        variant_pack_sizes=variant_packs,
        date_kind=learned_date_kind(command) or (habit.date_kind if habit else None),
    )


async def _remember_correction(
    db: AsyncSession, ctx: Context, lot: Lot, command: SetExpiry
) -> None:
    kind = learned_date_kind(command)
    if kind is None:
        return
    values: dict[str, Any] = {"date_kind": kind}
    if (days := learned_shelf_life(command, lot)) is not None:
        habit = await locked_habit(db, ctx, lot.food_id)
        recent = habit.recent_shelf_lives if habit else {}
        values["recent_shelf_lives"] = _learned(recent, lot.location_id, days)
    await _upsert_habit(db, ctx, lot.food_id, **values)


async def _create_category(db: AsyncSession, ctx: Context, command: CreateCategory) -> Record:
    if not command.name or "\x00" in command.name or command.id.version != 4:
        raise Rejected("invalid_entry")
    if any(
        command.name.casefold() in (c.name.de.casefold(), c.name.en.casefold())
        for c in built_in_categories().values()
    ):
        raise Rejected("invalid_entry")
    await db.execute(
        pg_insert(FoodCategory)
        .values(household_id=ctx.household_id, key=str(command.id), name=command.name)
        .on_conflict_do_nothing(
            index_elements=[FoodCategory.household_id, func.lower(FoodCategory.name)]
        )
    )
    return Record()


async def _category_key(db: AsyncSession, ctx: Context, key: str) -> str:
    if key in built_in_categories():
        return key
    try:
        parsed = UUID(key)
    except ValueError as exc:
        raise Rejected("invalid_entry") from exc
    if str(parsed) != key or parsed.version != 4:
        raise Rejected("invalid_entry")
    if await db.get(FoodCategory, (ctx.household_id, key)) is not None:
        return key

    # Two offline phones may create the same category under different ids.
    # Its event resolves the losing id even when the food arrives in a later batch.
    name = await db.scalar(
        select(EventRow.payload["command"]["name"].astext).where(
            EventRow.household_id == ctx.household_id,
            EventRow.id == parsed,
            EventRow.kind == "create_category",
        )
    )
    if name:
        canonical = await db.scalar(
            select(FoodCategory.key).where(
                FoodCategory.household_id == ctx.household_id,
                func.lower(FoodCategory.name) == func.lower(name),
            )
        )
        if canonical:
            return canonical
    raise Rejected("invalid_entry")


async def _create_food(db: AsyncSession, ctx: Context, command: CreateFood) -> Record:
    name = command.name.strip()
    # Built-in foods have UUIDv5 ids. A client-chosen v5 id could squat a food a later
    # catalog adds, and that food's sync would then fail.
    if not name or "\x00" in name or command.id.version != 4:
        raise Rejected("invalid_entry")
    if command.icon is not None and command.icon not in valid_food_icons():
        raise Rejected("invalid_entry")
    category = await _category_key(db, ctx, command.category)
    created = await db.scalar(
        pg_insert(Food)
        .values(
            id=command.id,
            key=None,
            household_id=ctx.household_id,
            name_de=name,
            name_en=name,
            short_de=tile_label(name),
            short_en=tile_label(name),
            aliases=[],
            category=category,
            location_kind=command.location_kind,
            shelf_life_days={},
            opened_days=None,
            date_kind=command.date_kind,
            off_categories=[],
        )
        .on_conflict_do_nothing(index_elements=[Food.id])
        .returning(Food.id)
    )
    if created is None:
        raise Rejected("invalid_entry")
    if command.icon is not None:
        await _upsert_habit(db, ctx, command.id, icon=command.icon)
    await insert_terms(db, ctx.household_id, [(command.id, name)])
    return Record(food_id=command.id)


async def _set_food_icon(db: AsyncSession, ctx: Context, command: SetFoodIcon) -> Record:
    if command.icon is not None and command.icon not in valid_food_icons():
        raise Rejected("invalid_entry")
    food = await require_food(db, ctx, command.food_id)
    await _upsert_habit(db, ctx, food.id, icon=command.icon)
    return Record(food_id=food.id)


async def _rename_food(db: AsyncSession, ctx: Context, command: RenameFood) -> Record:
    name = command.name.strip()
    if not name or "\x00" in name:
        raise Rejected("invalid_entry")
    food = await _require_own_food(db, ctx, command.food_id)
    food.name_de = food.name_en = name
    food.short_de = food.short_en = tile_label(name)
    await db.execute(delete(FoodTerm).where(FoodTerm.food_id == food.id))
    await insert_terms(
        db, ctx.household_id, [(food.id, name), *((food.id, a) for a in food.aliases)]
    )
    return Record(food_id=food.id)


async def _ensure_unchanged(db: AsyncSession, event: EventRow, stored: StoredState) -> None:
    """A later active writer blocks the undo. Undoing that writer exposes its predecessor."""
    keys = func.speis_undo_keys
    current = keys(event.household_id, event.food_id, literal(event.payload, type_=JSONB))
    later = keys(EventRow.household_id, EventRow.food_id, EventRow.payload)
    # Each key includes the household. Select matching writers before filtering by
    # sequence, even on a newly imported history without planner statistics.
    writers = (
        select(EventRow.household_id, EventRow.seq, EventRow.id, EventRow.kind)
        .where(EventRow.undone_by.is_(None), later.bool_op("&&")(current))
        .cte("writers")
        .prefix_with("MATERIALIZED")
    )
    if await db.scalar(
        select(
            exists().where(
                writers.c.household_id == event.household_id,
                writers.c.seq > event.seq,
                writers.c.id.not_in(stored.children),
                writers.c.kind != "undo",
            )
        )
    ):
        raise Rejected("stock_changed")


async def _undo(db: AsyncSession, ctx: Context, command: Undo) -> Record:
    event = await db.scalar(
        select(EventRow)
        .where(EventRow.id == command.event_id, EventRow.household_id == ctx.household_id)
        .with_for_update()
    )
    if event is None:
        raise Rejected("event_not_found")
    if event.kind not in UNDOABLE or event.payload.get("parent_id"):
        raise Rejected("cannot_undo")
    if event.undone_by is not None:
        return Record(food_id=event.food_id)
    # Restoring a snapshot from before a catalog merge would erase unrelated units.
    if event.payload.get("merged_snapshot"):
        raise Rejected("cannot_undo")
    stored = stored_state(event.payload)
    # A location may have been emptied and deleted since the original event.
    locations = {key.location_id for key, lot in stored.lots if lot is not None}
    if locations:
        existing = await db.scalar(
            select(func.count()).where(
                Location.household_id == ctx.household_id, Location.id.in_(locations)
            )
        )
        if existing != len(locations):
            raise Rejected("cannot_undo")
    await _ensure_unchanged(db, event, stored)
    if event.kind == "set_min_quantity" and (
        stored.habit is None or stored.habit.min_quantity is None
    ):
        raise Rejected("cannot_undo")
    if stored.habit is not None:
        if event.food_id is None:
            raise Rejected("cannot_undo")
        await _restore_habit(db, ctx, event.food_id, stored.habit)
    lots = await _replace_lots(db, ctx, stored.lots) if stored.lots else []
    for key, price in stored.prices:
        await set_lot_price(db, ctx.household_id, key, price)
    shopping = (
        await replace_entries(db, ctx, stored.shopping, event.recorded_at)
        if stored.shopping
        else []
    )
    links = [await replace_link(db, ctx, key, state) for key, state in stored.links]
    if stored.children:
        await db.execute(
            update(EventRow)
            .where(EventRow.household_id == ctx.household_id, EventRow.id.in_(stored.children))
            .values(undone_by=command.id)
        )
    event.undone_by = command.id
    return Record(food_id=event.food_id, lots=lots, shopping=shopping, links=links)
