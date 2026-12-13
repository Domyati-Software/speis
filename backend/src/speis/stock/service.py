from collections.abc import Callable, Sequence
from datetime import date, datetime
from math import ceil
from typing import Any
from uuid import UUID, uuid4

import msgspec
from msgspec import Struct, structs
from sqlalchemy import and_, cast, delete, func, insert, or_, select, update
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import (
    BarcodeAlias,
    EventRow,
    Food,
    FoodCategory,
    FoodHabit,
    FoodPriceHabit,
    FoodTerm,
    Location,
    LotRow,
    ReceiptAlias,
    RecipeIngredient,
    ShoppingEntryRow,
    pack_size,
)
from speis.domain import Level
from speis.foods.catalog import built_in_categories, catalog_match, catalog_shelf_life, tile_label
from speis.foods.predict import predicted_shelf_life, remember_shelf_life
from speis.foods.terms import insert_terms
from speis.receipts.aldi import readable_name
from speis.receipts.lines import receipt_text
from speis.recipes.commands import DeleteRecipe, SaveRecipe
from speis.recipes.service import delete_recipe, save_recipe
from speis.stock.apply import (
    Add,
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
    merge,
    touched_keys,
)
from speis.stock.commands import (
    UNDOABLE,
    Command,
    CommandResult,
    CreateCategory,
    CreateFood,
    DeleteFood,
    ForgetLink,
    LinkBarcode,
    LinkReceiptText,
    LinkSource,
    Rejected,
    RenameFood,
    SetMinQuantity,
    SetPackSize,
    ShoppingAdd,
    ShoppingCheck,
    ShoppingClaim,
    ShoppingCommand,
    ShoppingRemove,
    ShoppingSetQuantity,
    ShoppingSetVariant,
    Undo,
)
from speis.stock.impact import (
    MAX_RECENT_PRICES,
    Price,
    household_locale_settings,
    lot_price,
    record_event_impact,
    remember_receipt_price,
    set_lot_price,
)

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


class Record(Struct, kw_only=True):
    """What an event stores besides the command: the state before it, for undo and history."""

    food_id: UUID | None = None
    units: int = 0
    lot_expires_on: date | None = None
    prices: list[tuple[LotKey, Price | None]] = msgspec.field(default_factory=list)
    lots: list[tuple[LotKey, Lot | None]] = msgspec.field(default_factory=list)
    shopping: list[tuple[ShoppingKey, ShoppingEntry | None]] = msgspec.field(default_factory=list)
    links: list[tuple[LinkKey, LinkState | None]] = msgspec.field(default_factory=list)


class Context(Struct, frozen=True):
    household_id: UUID
    user_id: UUID


async def run_commands(
    db: AsyncSession, household_id: UUID, user_id: UUID, commands: Sequence[Command]
) -> list[CommandResult]:
    """Applies commands in order, each once. A command id seen before is a duplicate."""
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
            results.append(CommandResult(command.id, "duplicate"))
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
                payload=msgspec.to_builtins(
                    {
                        "command": command,
                        "lots": record.lots,
                        "prices": record.prices,
                        "shopping": record.shopping,
                        "links": record.links,
                    }
                ),
                food_id=record.food_id,
                units=record.units,
                lot_expires_on=record.lot_expires_on,
            )
        )
        await savepoint.commit()
        results.append(CommandResult(command.id, "applied"))
    return results


async def _handle(db: AsyncSession, ctx: Context, command: Command) -> Record:
    match command:
        case CreateCategory():
            return await _create_category(db, ctx, command)
        case CreateFood():
            return await _create_food(db, ctx, command)
        case RenameFood():
            return await _rename_food(db, ctx, command)
        case DeleteFood():
            return await _delete_food(db, ctx, command)
        case LinkBarcode():
            if not is_valid_barcode(command.barcode):
                raise Rejected("invalid_barcode")
            await _require_food(db, ctx, command.food_id)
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
                await _require_food(db, ctx, command.food_id)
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
            food = await _require_food(db, ctx, command.food_id)
            await _upsert_habit(db, ctx, food.id, min_quantity=command.min_quantity)
            return Record(
                food_id=food.id, shopping=await _top_up(db, ctx, food, command.occurred_at)
            )
        case (
            ShoppingAdd()
            | ShoppingCheck()
            | ShoppingClaim()
            | ShoppingSetQuantity()
            | ShoppingSetVariant()
            | ShoppingRemove()
        ):
            return await _shopping(db, ctx, command)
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
        select(Food)
        .where(Food.id == food_id, Food.household_id == ctx.household_id)
        .with_for_update()
    )
    if food is None:
        raise Rejected("food_not_found")
    return food


async def _require_food(db: AsyncSession, ctx: Context, food_id: UUID) -> Food:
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
            food = await _require_food(db, ctx, command.food_id)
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
            await _require_food(db, ctx, command.food_id)
        case _:
            pass
    keys = list(dict.fromkeys(touched_keys(command)))
    before = await _lock_lots(db, ctx, keys)
    if not isinstance(command, Add) and command.lot not in before:
        await _require_food(db, ctx, command.lot.food_id)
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
        record.shopping = await _fulfil_shopping(db, ctx, command.food_id, packs, command.variant)
    elif isinstance(command, UseUp | Freeze | Discard | Gone | SetLevel) and source in before:
        food = await _require_food(db, ctx, source.food_id)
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
            record.shopping = await _top_up(db, ctx, food, command.occurred_at)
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


async def _replace_entries(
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


async def _fulfil_shopping(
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
    return await _replace_entries(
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


async def _top_up(
    db: AsyncSession, ctx: Context, food: Food, at: datetime
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
    """With fewer than its minimum at home, a food goes on the shopping list for the difference.
    An entry that already asks for as much or more stays as it is, and so does one in the basket."""
    food_id = food.id
    habit = await db.get(FoodHabit, (ctx.household_id, food_id), populate_existing=True)
    lots = await db.execute(
        select(LotRow.units, LotRow.level).where(
            LotRow.household_id == ctx.household_id, LotRow.food_id == food_id
        )
    )
    left = sum(counted_units(units, level) for units, level in lots)
    missing = shortfall(habit.min_quantity if habit else 1, pack_size(food, habit) or 1, left)
    if missing == 0:
        return []
    key = ShoppingKey(food_id, None)
    entry = await _find_entry(db, ctx, key)
    if entry is not None and (entry.quantity >= missing or entry.checked_at is not None):
        return []
    new = (
        structs.replace(entry, quantity=missing)
        if entry is not None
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
    return await _replace_entries(db, ctx, [(key, new)])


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


async def _move_entry(
    db: AsyncSession, ctx: Context, entry: ShoppingEntry, new_key: ShoppingKey
) -> list[tuple[ShoppingKey, ShoppingEntry | None]]:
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
        else structs.replace(entry, id=uuid4(), food_id=new_key.food_id, variant=new_key.variant)
    )
    return await _replace_entries(db, ctx, [(entry.key, None), (new_key, merged)])


async def _shopping(db: AsyncSession, ctx: Context, command: ShoppingCommand) -> Record:
    if isinstance(command, ShoppingSetVariant):
        await _require_food(db, ctx, command.food_id)
        old_key = ShoppingKey(command.food_id, None, command.variant)
        entry = await _find_entry(db, ctx, old_key)
        if entry is None or command.variant == command.new_variant:
            return Record(food_id=command.food_id)
        new_key = ShoppingKey(command.food_id, None, command.new_variant)
        return Record(
            food_id=command.food_id,
            shopping=await _move_entry(db, ctx, entry, new_key),
        )
    text = command.text.strip() if command.text is not None else None
    if (command.food_id is None) == (text is None) or text == "":
        raise Rejected("invalid_entry")
    if command.food_id is None and command.variant is not None:
        raise Rejected("invalid_entry")
    if command.food_id is not None:
        await _require_food(db, ctx, command.food_id)
    key = ShoppingKey(command.food_id, text, command.variant)
    entry = await _find_entry(db, ctx, key)
    match command:
        case ShoppingAdd():
            new = (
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
    return Record(food_id=command.food_id, shopping=await _replace_entries(db, ctx, [(key, new)]))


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


async def _move_food_lots(db: AsyncSession, ctx: Context, source: UUID, target: UUID) -> None:
    rows = await db.execute(
        select(*(getattr(LotRow, name) for name in LOT_FIELDS))
        .where(LotRow.household_id == ctx.household_id, LotRow.food_id.in_([source, target]))
        .with_for_update()
    )
    lots = [Lot(**row._mapping) for row in rows]
    before = {lot.key: lot for lot in lots}
    after = {lot.key: lot for lot in lots if lot.food_id == target}
    for lot in lots:
        if lot.food_id != source:
            continue
        moved = structs.replace(lot, food_id=target)
        price = await lot_price(db, ctx.household_id, lot.key)
        if existing := after.get(moved.key):
            moved = merge(existing, moved)
            if price != await lot_price(db, ctx.household_id, moved.key):
                price = None
        after[moved.key] = moved
        await set_lot_price(db, ctx.household_id, moved.key, price)
    await _write_lots(db, ctx, before, after)


async def _move_food_habits(db: AsyncSession, ctx: Context, source: UUID, target: UUID) -> None:
    old = await _locked_habit(db, ctx, source)
    if old:
        current = await _locked_habit(db, ctx, target)
        if current is None:
            old.food_id = target
        else:
            current.add_count += old.add_count
            if old.last_added_at and (
                not current.last_added_at or old.last_added_at > current.last_added_at
            ):
                current.last_added_at = old.last_added_at
                current.default_location_id = old.default_location_id
            current.recent_shelf_lives = old.recent_shelf_lives | current.recent_shelf_lives
            current.pack_size = current.pack_size or old.pack_size
    prices = await db.get(FoodPriceHabit, (ctx.household_id, source), with_for_update=True)
    if prices:
        known = await db.get(FoodPriceHabit, (ctx.household_id, target), with_for_update=True)
        if known is None:
            prices.food_id = target
        else:
            known.recent_unit_prices_cents = (
                prices.recent_unit_prices_cents + known.recent_unit_prices_cents
            )[-MAX_RECENT_PRICES:]


async def _migrate_food(db: AsyncSession, ctx: Context, source: UUID, target: UUID) -> None:
    recipes = (
        select(RecipeIngredient.recipe_id)
        .where(
            RecipeIngredient.household_id == ctx.household_id,
            RecipeIngredient.food_id.in_([source, target]),
        )
        .group_by(RecipeIngredient.recipe_id)
        .having(func.count() > 1)
    )
    if await db.scalar(recipes.limit(1)):
        raise Rejected("recipe_conflict")
    await _move_food_lots(db, ctx, source, target)
    entries = await db.execute(
        select(*(getattr(ShoppingEntryRow, name) for name in SHOPPING_FIELDS))
        .where(
            ShoppingEntryRow.household_id == ctx.household_id, ShoppingEntryRow.food_id == source
        )
        .with_for_update()
    )
    for row in entries:
        entry = ShoppingEntry(**row._mapping)
        await _move_entry(db, ctx, entry, ShoppingKey(target, None, entry.variant))
    await _move_food_habits(db, ctx, source, target)
    for model in (RecipeIngredient, BarcodeAlias, ReceiptAlias, EventRow):
        await db.execute(
            update(model)
            .where(model.household_id == ctx.household_id, model.food_id == source)
            .values(food_id=target)
        )


async def _delete_food(db: AsyncSession, ctx: Context, command: DeleteFood) -> Record:
    food = await _require_own_food(db, ctx, command.food_id)
    target = command.replacement_id
    if target is None:
        for model in (LotRow, ShoppingEntryRow, RecipeIngredient):
            if await db.scalar(
                select(model.food_id)
                .where(model.household_id == ctx.household_id, model.food_id == food.id)
                .limit(1)
            ):
                raise Rejected("food_in_use")
    else:
        replacement = await _require_food(db, ctx, target)
        if replacement.key is None or catalog_match(food.name_de) != target:
            raise Rejected("invalid_entry")
        await _migrate_food(db, ctx, food.id, target)
    snapshot_food_ids = [food.id] if target is None else [food.id, target]
    await db.execute(
        update(EventRow)
        .where(
            EventRow.household_id == ctx.household_id,
            EventRow.kind.in_(UNDOABLE),
            or_(
                *(
                    EventRow.payload.path_exists(
                        cast(f'$.**.food_id ? (@ == "{food_id}")', JSONPATH)
                    )
                    for food_id in snapshot_food_ids
                )
            ),
        )
        .values(payload=EventRow.payload.concat({"merged_snapshot": True}))
        .execution_options(synchronize_session=False)
    )
    await db.delete(food)
    return Record(food_id=target)


async def _undo(db: AsyncSession, ctx: Context, command: Undo) -> Record:
    event = await db.scalar(
        select(EventRow)
        .where(EventRow.id == command.event_id, EventRow.household_id == ctx.household_id)
        .with_for_update()
    )
    if event is None:
        raise Rejected("event_not_found")
    if event.kind not in UNDOABLE:
        raise Rejected("cannot_undo")
    if event.undone_by is not None:
        return Record(food_id=event.food_id)
    # Restoring a snapshot from before a catalog merge would erase unrelated units.
    if event.payload.get("merged_snapshot"):
        raise Rejected("cannot_undo")
    stored = msgspec.convert(event.payload, StoredState)
    lots = await _replace_lots(db, ctx, stored.lots) if stored.lots else []
    for key, price in stored.prices:
        await set_lot_price(db, ctx.household_id, key, price)
    shopping = await _replace_entries(db, ctx, stored.shopping) if stored.shopping else []
    links = [await _replace_link(db, ctx, key, state) for key, state in stored.links]
    event.undone_by = command.id
    return Record(food_id=event.food_id, lots=lots, shopping=shopping, links=links)


class StoredState(Struct):
    prices: list[tuple[LotKey, Price | None]] = msgspec.field(default_factory=list)
    lots: list[tuple[LotKey, Lot | None]] = msgspec.field(default_factory=list)
    shopping: list[tuple[ShoppingKey, ShoppingEntry | None]] = msgspec.field(default_factory=list)
    links: list[tuple[LinkKey, LinkState | None]] = msgspec.field(default_factory=list)
