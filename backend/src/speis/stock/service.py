from collections.abc import Callable, Sequence
from math import ceil
from typing import Any
from uuid import UUID, uuid4

import msgspec
from msgspec import structs
from sqlalchemy import delete, func, insert, or_, select, update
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
)
from speis.foods.catalog import built_in_categories, catalog_shelf_life, tile_label
from speis.foods.predict import (
    FIXED_SHELF_LIFE_DAYS,
    predicted_shelf_life,
    remember_shelf_life,
    remember_shelf_lives,
)
from speis.foods.terms import insert_terms
from speis.households.service import lock_household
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
    UseUp,
    apply,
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
    Context,
    Record,
    StoredState,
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
    db: AsyncSession, household_id: UUID, user_id: UUID, commands: Sequence[Command]
) -> list[CommandResult]:
    """Applies commands in order, each once. A command id seen before is a duplicate."""
    resources = {_resource(command) for command in commands}
    resource = resources.pop() if len(resources) == 1 else None
    await lock_household(db, household_id, resource=resource)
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
            food = await _require_own_food(db, ctx, command.food_id)
            food.pack_size = command.pack_size
            await _upsert_habit(db, ctx, food.id, pack_size=command.pack_size)
            return Record(food_id=food.id)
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
                previous_min_quantity=previous,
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
                recent = habit.recent_shelf_lives.get(str(location.id), []) if habit else []
                fixed = habit.fixed_shelf_lives.get(str(location.id)) if habit else None
                catalog_days = catalog_shelf_life(
                    food.shelf_life_days, food.category, location.kind
                )
                needs_review = predicted_shelf_life(recent, catalog_days, fixed) is None
            await _remember_add(db, ctx, command, habit)
        case Move() | Freeze():
            await _require_location(db, ctx, command.to_location_id)
        case SetFood() if command.food_id is not None:
            await require_food(db, ctx, command.food_id)
        case _:
            pass
    keys = list(dict.fromkeys(touched_keys(command)))
    before = await lock_lots(db, ctx, keys)
    outcome = apply(list(before.values()), command, ctx.user_id, needs_review=needs_review)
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
    if (
        isinstance(command, SetFood)
        and (lot := before.get(command.lot)) is not None
        and command.food_id != lot.food_id
    ):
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
        record.previous_min_quantity = previous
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


def _learned(habit: FoodHabit | None, location_id: UUID, days: int | None) -> dict[str, list[int]]:
    recent = dict(habit.recent_shelf_lives) if habit else {}
    if days is not None and days >= 0:
        location = str(location_id)
        recent[location] = remember_shelf_life(recent.get(location, []), days)
    return recent


async def _change_shelf_lives(
    db: AsyncSession,
    ctx: Context,
    food_id: UUID,
    location_id: UUID,
    change: Callable[[list[int]], list[int]],
) -> list[int]:
    """Changes the learned shelf lives for a food in one place, and returns the ones before."""
    habit = await locked_habit(db, ctx, food_id)
    recent = dict(habit.recent_shelf_lives) if habit else {}
    before = recent.pop(str(location_id), [])
    after = change(before)
    if after:
        recent[str(location_id)] = after
    if before != after:
        await _upsert_habit(db, ctx, food_id, recent_shelf_lives=recent)
    return before


async def _forget_shelf_life(db: AsyncSession, ctx: Context, command: ForgetShelfLife) -> Record:
    food = await require_food(db, ctx, command.food_id)
    before = await _change_shelf_lives(db, ctx, food.id, command.location_id, lambda _: [])
    return Record(food_id=food.id, shelf_lives=[(command.location_id, before)] if before else [])


async def _change_fixed_shelf_life(
    db: AsyncSession, ctx: Context, food_id: UUID, location_id: UUID, days: int | None
) -> int | None:
    """Sets or with None removes the fixed shelf life for a food in one place, and returns the
    one before."""
    habit = await locked_habit(db, ctx, food_id)
    fixed = dict(habit.fixed_shelf_lives) if habit else {}
    before = fixed.pop(str(location_id), None)
    if days is not None:
        fixed[str(location_id)] = days
    if before != days:
        await _upsert_habit(db, ctx, food_id, fixed_shelf_lives=fixed)
    return before


async def _set_shelf_life(db: AsyncSession, ctx: Context, command: SetShelfLife) -> Record:
    if command.days is not None and command.days not in FIXED_SHELF_LIFE_DAYS:
        raise Rejected("invalid_entry")
    food = await require_food(db, ctx, command.food_id)
    await _require_location(db, ctx, command.location_id)
    before = await _change_fixed_shelf_life(db, ctx, food.id, command.location_id, command.days)
    changed = [(command.location_id, before)] if before != command.days else []
    return Record(food_id=food.id, fixed_shelf_lives=changed)


async def _remember_add(
    db: AsyncSession, ctx: Context, command: Add, habit: FoodHabit | None
) -> None:
    days = None
    if command.expires_on is not None and not command.estimated:
        days = (command.expires_on - command.occurred_at.date()).days
    await _upsert_habit(
        db,
        ctx,
        command.food_id,
        default_location_id=command.location_id,
        recent_shelf_lives=_learned(habit, command.location_id, days),
        add_count=(habit.add_count if habit else 0) + 1,
        last_added_at=command.occurred_at,
        pack_size=command.pack_size or (habit.pack_size if habit else None),
    )


async def _remember_correction(
    db: AsyncSession, ctx: Context, lot: Lot, command: SetExpiry
) -> None:
    """A date typed for a sealed lot teaches the next estimate for this food in this place."""
    if command.estimated or command.expires_on is None or lot.opened_on is not None:
        return
    # The day of the add where the date was typed, as an add counts from its own local day.
    added_on = lot.added_at.astimezone(command.occurred_at.tzinfo).date()
    days = (command.expires_on - added_on).days
    if days < 0:
        return
    habit = await locked_habit(db, ctx, lot.food_id)
    await _upsert_habit(
        db, ctx, lot.food_id, recent_shelf_lives=_learned(habit, lot.location_id, days)
    )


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
    await insert_terms(db, ctx.household_id, [(command.id, name)])
    return Record(food_id=command.id)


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
    """Reject the entire undo if a newer event wrote one of its keys, even at the same value."""
    later = select(EventRow.food_id, EventRow.payload).where(
        EventRow.household_id == event.household_id,
        EventRow.seq > event.seq,
        or_(EventRow.food_id == event.food_id, EventRow.kind.in_(("set_food", "undo"))),
        EventRow.id.not_in(stored.children),
    )
    lots = {key for key, _ in stored.lots}
    entries = {key for key, _ in stored.shopping}
    for food_id, payload in await db.execute(later):
        other = msgspec.convert(payload, StoredState)
        if (
            stored.previous_min_quantity is not None
            and other.previous_min_quantity is not None
            and food_id == event.food_id
        ):
            raise Rejected("stock_changed")
        if any(key in lots for key, _ in other.lots) or any(
            key in entries for key, _ in other.shopping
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
    stored = msgspec.convert(event.payload, StoredState)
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
    if event.kind in ("set_min_quantity", "check_stock"):
        await _ensure_unchanged(db, event, stored)
    if event.kind == "set_min_quantity" and stored.previous_min_quantity is None:
        raise Rejected("cannot_undo")
    if stored.previous_min_quantity is not None:
        if event.food_id is None:
            raise Rejected("cannot_undo")
        await _upsert_habit(db, ctx, event.food_id, min_quantity=stored.previous_min_quantity)
    lots = await _replace_lots(db, ctx, stored.lots) if stored.lots else []
    for key, price in stored.prices:
        await set_lot_price(db, ctx.household_id, key, price)
    shopping = await replace_entries(db, ctx, stored.shopping) if stored.shopping else []
    links = [await replace_link(db, ctx, key, state) for key, state in stored.links]
    for location_id, days in stored.shelf_lives:
        if event.food_id is None:
            raise Rejected("cannot_undo")
        # Dates typed since the forget stay, as the newest.
        await _change_shelf_lives(
            db,
            ctx,
            event.food_id,
            location_id,
            lambda current, days=days: remember_shelf_lives(days, current),
        )
    for location_id, fixed in stored.fixed_shelf_lives:
        if event.food_id is None:
            raise Rejected("cannot_undo")
        await _change_fixed_shelf_life(db, ctx, event.food_id, location_id, fixed)
    if stored.children:
        await db.execute(
            update(EventRow)
            .where(EventRow.household_id == ctx.household_id, EventRow.id.in_(stored.children))
            .values(undone_by=command.id)
        )
    event.undone_by = command.id
    return Record(food_id=event.food_id, lots=lots, shopping=shopping, links=links)
