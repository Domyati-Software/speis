from collections.abc import Callable, Sequence
from math import ceil
from typing import Any
from uuid import UUID, uuid4

import msgspec
from msgspec import structs
from sqlalchemy import and_, delete, func, insert, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import (
    BarcodeAlias,
    EventRow,
    Food,
    FoodCategory,
    FoodHabit,
    FoodTerm,
    Household,
    Location,
    LotRow,
    ReceiptAlias,
)
from speis.foods.catalog import built_in_categories, catalog_shelf_life, tile_label
from speis.foods.predict import predicted_shelf_life, remember_shelf_life
from speis.foods.terms import insert_terms
from speis.receipts.aldi import readable_name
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
    ForgetLink,
    LinkBarcode,
    LinkReceiptText,
    LotEdit,
    Rejected,
    RenameFood,
    SetMinQuantity,
    SetPackSize,
    ShoppingAdd,
    ShoppingCheck,
    ShoppingClaim,
    ShoppingRemove,
    ShoppingSetQuantity,
    ShoppingSetVariant,
    Undo,
)
from speis.stock.impact import (
    Price,
    household_locale_settings,
    lot_price,
    record_avoided_duplicate_impact,
    record_event_impact,
    remember_receipt_price,
    set_lot_price,
)
from speis.stock.shopping import fulfil_shopping, replace_entries, restock, shopping
from speis.stock.state import (
    LOT_FIELDS,
    Context,
    LinkKey,
    LinkState,
    Record,
    StoredState,
    require_food,
)


async def run_commands(
    db: AsyncSession, household_id: UUID, user_id: UUID, commands: Sequence[Command]
) -> list[CommandResult]:
    """Applies commands in order, each once. A command id seen before is a duplicate."""
    # Serialize writers before allocating event sequence numbers, including first inserts
    # where there is no shopping row or habit to lock. Foreign key reads remain compatible.
    await db.get_one(Household, household_id, with_for_update={"key_share": True})
    ctx = Context(household_id, user_id)
    results: list[CommandResult] = []
    for command in commands:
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
    match command:
        case CreateCategory():
            return await _create_category(db, ctx, command)
        case CreateFood():
            return await _create_food(db, ctx, command)
        case RenameFood():
            return await _rename_food(db, ctx, command)
        case LinkBarcode():
            if not is_valid_barcode(command.barcode):
                raise Rejected("invalid_barcode")
            await require_food(db, ctx, command.food_id)
            state = LinkState(
                food_id=command.food_id,
                variant=command.variant,
                pack_size=command.pack_size,
                linked_by=ctx.user_id,
                linked_at=command.occurred_at,
                picked=True,
            )
            link = await _replace_link(db, ctx, LinkKey("barcode", command.barcode), state)
            return Record(food_id=command.food_id, links=[link])
        case LinkReceiptText():
            text = receipt_text(command.text)
            if not text:
                raise Rejected("invalid_entry")
            if command.food_id is not None:
                await require_food(db, ctx, command.food_id)
            link = await _replace_link(
                db,
                ctx,
                LinkKey("receipt_line", text),
                lambda before: LinkState(
                    food_id=command.food_id,
                    variant=command.variant,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=command.picked,
                    store=command.store or (before.store if before else None),
                    name=readable_name(text, command.name or (before.name if before else None)),
                ),
            )
            return Record(food_id=command.food_id, links=[link])
        case ForgetLink():
            key = LinkKey(
                command.source,
                receipt_text(command.key) if command.source == "receipt_line" else command.key,
            )
            link = await _replace_link(db, ctx, key, None)
            return Record(food_id=link[1].food_id if link[1] else None, links=[link])
        case SetPackSize():
            food = await _require_own_food(db, ctx, command.food_id)
            food.pack_size = command.pack_size
            await _upsert_habit(db, ctx, food.id, pack_size=command.pack_size)
            return Record(food_id=food.id)
        case SetMinQuantity():
            food = await require_food(db, ctx, command.food_id)
            habit = await _locked_habit(db, ctx, food.id)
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
        case (
            ShoppingAdd()
            | ShoppingCheck()
            | ShoppingClaim()
            | ShoppingSetQuantity()
            | ShoppingSetVariant()
            | ShoppingRemove()
        ):
            return await shopping(db, ctx, command)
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


async def _find_link(db: AsyncSession, ctx: Context, key: LinkKey) -> LinkState | None:
    table, column, fields = _LINK_TABLES[key.source]
    row = (
        await db.execute(
            select(*(getattr(table, name) for name in fields))
            .where(table.household_id == ctx.household_id, column == key.key)
            .with_for_update()
        )
    ).one_or_none()
    return None if row is None else LinkState(**row._mapping)


async def _replace_link(
    db: AsyncSession,
    ctx: Context,
    key: LinkKey,
    new: LinkState | Callable[[LinkState | None], LinkState | None] | None,
) -> tuple[LinkKey, LinkState | None]:
    """Sets what a barcode or receipt line is, or with None forgets it, and returns the state
    before. `new` may be built from that state, to keep what the command leaves out."""
    before = await _find_link(db, ctx, key)
    state = new(before) if callable(new) else new
    table, column, fields = _LINK_TABLES[key.source]
    if state is None:
        await db.execute(
            delete(table).where(table.household_id == ctx.household_id, column == key.key)
        )
        return key, before
    values = {name: getattr(state, name) for name in fields}
    statement = pg_insert(table).values(
        household_id=ctx.household_id, **{column.key: key.key}, **values
    )
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[table.household_id, column],
            set_={name: statement.excluded[name] for name in fields},
        )
    )
    return key, before


LINK_FIELDS = ("food_id", "variant", "linked_by", "linked_at", "picked")
BARCODE_LINK_FIELDS = (*LINK_FIELDS, "pack_size")
RECEIPT_LINK_FIELDS = (*LINK_FIELDS, "store", "name")
_LINK_TABLES = {
    "barcode": (BarcodeAlias, BarcodeAlias.barcode, BARCODE_LINK_FIELDS),
    "receipt_line": (ReceiptAlias, ReceiptAlias.text, RECEIPT_LINK_FIELDS),
}


async def _relink(
    db: AsyncSession, ctx: Context, lot: Lot, command: SetFood
) -> list[tuple[LinkKey, LinkState | None]]:
    """The code and receipt line a lot came from now name the lot's new food, as the member's
    choice. A code cannot be "not food", so with no food its link is forgotten."""
    links = []
    if lot.barcode is not None:
        food_id = command.food_id
        links.append(
            await _replace_link(
                db,
                ctx,
                LinkKey("barcode", lot.barcode),
                None
                if food_id is None
                else lambda before: LinkState(
                    food_id=food_id,
                    variant=lot.variant,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=True,
                    pack_size=before.pack_size if before else None,
                ),
            )
        )
    if (text := lot.receipt_text) is not None:
        links.append(
            await _replace_link(
                db,
                ctx,
                LinkKey("receipt_line", text),
                lambda before: LinkState(
                    food_id=command.food_id,
                    variant=lot.variant if command.food_id else None,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=True,
                    store=before.store if before else None,
                    name=readable_name(text, before.name if before else None),
                ),
            )
        )
    return links


async def _require_own_food(db: AsyncSession, ctx: Context, food_id: UUID) -> Food:
    """A custom food of this household: catalog foods cannot be changed."""
    food = await db.scalar(
        select(Food).where(Food.id == food_id, Food.household_id == ctx.household_id)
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


def _key_clause(key: LotKey) -> Any:
    return and_(
        LotRow.food_id == key.food_id,
        LotRow.location_id == key.location_id,
        LotRow.expires_on.is_not_distinct_from(key.expires_on),
        LotRow.variant.is_not_distinct_from(key.variant),
    )


async def _lock_lots(db: AsyncSession, ctx: Context, keys: Sequence[LotKey]) -> dict[LotKey, Lot]:
    rows = await db.execute(
        select(*(getattr(LotRow, name) for name in LOT_FIELDS))
        .where(LotRow.household_id == ctx.household_id, or_(*(_key_clause(k) for k in keys)))
        .with_for_update()
    )
    lots = [Lot(**row._mapping) for row in rows]
    return {lot.key: lot for lot in lots}


async def _write_lots(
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


async def _replace_lots(
    db: AsyncSession, ctx: Context, states: Sequence[tuple[LotKey, Lot | None]]
) -> list[tuple[LotKey, Lot | None]]:
    keys = [key for key, _ in states]
    before = await _lock_lots(db, ctx, keys)
    after = {key: lot for key, lot in states if lot is not None}
    await _write_lots(db, ctx, before, after)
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
            if command.expires_on is None:
                habit = await db.get(FoodHabit, (ctx.household_id, command.food_id))
                recent = habit.recent_shelf_lives.get(str(location.id), []) if habit else []
                catalog_days = catalog_shelf_life(
                    food.shelf_life_days, food.category, location.kind
                )
                needs_review = predicted_shelf_life(recent, catalog_days) is None
        case Move() | Freeze():
            await _require_location(db, ctx, command.to_location_id)
        case SetFood() if command.food_id is not None:
            await require_food(db, ctx, command.food_id)
        case _:
            pass
    keys = list(dict.fromkeys(touched_keys(command)))
    before = await _lock_lots(db, ctx, keys)
    outcome = apply(list(before.values()), command, ctx.user_id, needs_review=needs_review)
    after = {lot.key: lot for lot in outcome.stock}
    await _write_lots(db, ctx, before, after)
    source = command.lot if not isinstance(command, Add) else keys[0]
    prices = {
        key: await lot_price(db, ctx.household_id, key) if key in before else None for key in keys
    }
    incoming = prices[source]
    record = Record(
        prices=list(prices.items()),
        food_id=source.food_id,
        units=outcome.units,
        lot_expires_on=source.expires_on,
        lots=[(key, before.get(key)) for key in keys],
    )
    if isinstance(command, SetExpiry) and (lot := before.get(command.lot)) is not None:
        await _remember_correction(db, ctx, lot, command)
    if (
        isinstance(command, SetFood)
        and (lot := before.get(command.lot)) is not None
        and command.food_id != lot.food_id
    ):
        record.links = await _relink(db, ctx, lot, command)
    if isinstance(command, Add):
        await _remember_add(db, ctx, command)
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
    for key, old_price in prices.items():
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
    before = await _lock_lots(db, ctx, keys)
    for edit in command.edits:
        if edit.lot not in before or edit.removed > before[edit.lot].units:
            raise Rejected("stock_changed")
        if (edit.increase and edit.removed) or (edit.gone and (edit.eaten or edit.discarded)):
            raise Rejected("invalid_entry")
    record = Record(food_id=food.id, lots=[(key, before[key]) for key in keys])
    if command.minimum:
        habit = await _locked_habit(db, ctx, food.id)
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
    await _write_lots(db, ctx, before, after)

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


async def _locked_habit(db: AsyncSession, ctx: Context, food_id: UUID) -> FoodHabit | None:
    return await db.scalar(
        select(FoodHabit)
        .where(FoodHabit.household_id == ctx.household_id, FoodHabit.food_id == food_id)
        .with_for_update()
    )


def _learned(habit: FoodHabit | None, location_id: UUID, days: int | None) -> dict[str, list[int]]:
    recent = dict(habit.recent_shelf_lives) if habit else {}
    if days is not None and days >= 0:
        location = str(location_id)
        recent[location] = remember_shelf_life(recent.get(location, []), days)
    return recent


async def _remember_add(db: AsyncSession, ctx: Context, command: Add) -> None:
    habit = await _locked_habit(db, ctx, command.food_id)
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
    days = (command.expires_on - lot.added_at.date()).days
    if days < 0:
        return
    habit = await _locked_habit(db, ctx, lot.food_id)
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
    await db.execute(
        insert(Food).values(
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
    )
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
    links = [await _replace_link(db, ctx, key, state) for key, state in stored.links]
    if stored.children:
        await db.execute(
            update(EventRow)
            .where(EventRow.household_id == ctx.household_id, EventRow.id.in_(stored.children))
            .values(undone_by=command.id)
        )
    event.undone_by = command.id
    return Record(food_id=event.food_id, lots=lots, shopping=shopping, links=links)
