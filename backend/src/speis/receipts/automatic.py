"""One transaction per delivery, one independently reversible group per known eBon."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import msgspec
from litestar import Controller, get, post
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    EbonImport,
    EventRow,
    Food,
    FoodHabit,
    Household,
    Location,
    LotRow,
    Membership,
    ReceiptAlias,
    WaitingReceipt,
    pack_size,
    variant_pack_size,
)
from speis.foods.locations import load_category_default_locations, resolve_default_location
from speis.foods.predict import cadence_days, opened_days, resolve, shelf_life_layers
from speis.households.service import lock_member_household
from speis.notifications.text import LocalizedName
from speis.receipts.collect import ModelOnlyReceipt
from speis.receipts.matching import recent_adds
from speis.receipts.stores import STORE_NAMES, StoreReceipt
from speis.receipts.waiting import REPEAT_WINDOW, keep_waiting
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS, Add
from speis.stock.commands import (
    Command,
    CreateCategory,
    CreateFood,
    LinkBarcode,
    LinkReceiptText,
    Undo,
)
from speis.stock.drift import DriftFood, DriftLot, first_replaced_food
from speis.stock.routes import MAX_COMMANDS
from speis.stock.service import can_undo_adds, run_commands

RECOVERY = timedelta(days=14)


class ImportedItem(msgspec.Struct):
    event_id: UUID
    food_id: UUID
    location_id: UUID
    name: str
    units: int
    expires_on: date | None
    variant: str | None


class ImportedEbon(msgspec.Struct):
    id: UUID
    store: str
    store_key: str
    received_at: datetime
    deadline: datetime
    items: list[ImportedItem]
    count: int
    seen: bool
    undone: bool
    can_undo: bool


class Arrival(msgspec.Struct, frozen=True):
    """A receipt that arrived by mail: the units it added on its own, 0 while it waits for
    review, and the food an older lot of which those purchases probably replaced."""

    receipt_id: UUID
    units: int
    replaced: LocalizedName | None = None


async def receive_ebon(
    db: AsyncSession,
    home: Household,
    receipt: StoreReceipt,
    capture_id: UUID | None,
    upload: bytes,
    user_id: UUID,
) -> Arrival | None:
    """What a receipt new to the household brought. A duplicate has no arrival."""
    # A manual take removed its waiting row and may just have taught us all aliases.
    if home.auto_add_ebons and await db.scalar(
        select(EventRow.id).where(
            EventRow.household_id == home.id,
            EventRow.kind == "take_receipt",
            EventRow.payload["waiting"]["upload_digest"].astext == msgspec.to_builtins(upload),
        )
    ):
        return None
    if await db.scalar(
        select(EbonImport.id).where(
            EbonImport.household_id == home.id, EbonImport.upload_digest == upload
        )
    ):
        return None
    row, new = await keep_waiting(
        db, home.id, receipt, via="mail", capture_id=capture_id, upload=upload
    )
    if not new:
        return None
    if await db.scalar(
        select(EbonImport.id).where(
            EbonImport.household_id == home.id,
            EbonImport.content_digest == row.content_digest,
            EbonImport.received_at > func.now() - REPEAT_WINDOW,
        )
    ):
        await db.delete(row)
        return None
    zone = ZoneInfo(home.timezone)
    now = datetime.now(UTC)
    today = now.astimezone(zone).date()
    items = await _auto_add(db, home, row, receipt, user_id, now, today)
    return Arrival(
        row.id,
        sum(item.units for item in items),
        await _replaced(db, home, items, zone, today) if items else None,
    )


async def _auto_add(
    db: AsyncSession,
    home: Household,
    row: WaitingReceipt,
    receipt: StoreReceipt,
    user_id: UUID,
    now: datetime,
    today: date,
) -> list[ImportedItem]:
    if (
        not home.auto_add_ebons
        or isinstance(receipt, ModelOnlyReceipt)
        or receipt.missing
        or receipt.store not in STORE_NAMES
        or not row.upload_digest
    ):
        return []
    # The interactive matcher also returns known for suggestions left unchanged.
    # Only explicit choices (including explicit non-food choices) authorize automation.
    choices = await db.execute(
        select(ReceiptAlias, Food, FoodHabit)
        .outerjoin(Food, ReceiptAlias.food_id == Food.id)
        .outerjoin(FoodHabit, (FoodHabit.food_id == Food.id) & (FoodHabit.household_id == home.id))
        .where(
            ReceiptAlias.household_id == home.id,
            ReceiptAlias.picked.is_(True),
            ReceiptAlias.text.in_([line.text for line in receipt.lines]),
        )
    )
    confirmed = {alias.text: (alias.variant, food, habit) for alias, food, habit in choices}
    if any(line.text is None or line.text not in confirmed for line in receipt.lines):
        return []
    locations = list(
        await db.scalars(
            select(Location).where(Location.household_id == home.id).order_by(Location.sort_order)
        )
    )
    defaults = await load_category_default_locations(db, home.id, locations)
    adds: list[Add] = []
    items: list[ImportedItem] = []
    by_id = {location.id: location for location in locations}
    for line in receipt.lines:
        assert line.text is not None
        variant, food, habit = confirmed[line.text]
        if food is None:
            continue
        if food.needs_variant and not variant:
            return []
        location_id = resolve_default_location(
            food.category,
            food.location_kind,
            locations,
            habit_location_id=habit.default_location_id if habit else None,
            category_defaults=defaults,
        )
        location = by_id.get(location_id) if location_id else None
        pack = variant_pack_size(food, habit, variant)
        units = line.units * (pack or 1)
        price = receipt.stock_price(line)
        if (
            not location
            or not 1 <= units <= MAX_UNITS
            or (price is not None and not 1 <= price <= MAX_UNIT_PRICE_CENTS)
        ):
            return []
        prediction = resolve(shelf_life_layers(food, habit, location))
        expiry = today + timedelta(days=prediction.days) if prediction else None
        add = Add(
            id=uuid4(),
            occurred_at=now,
            food_id=food.id,
            location_id=location.id,
            expires_on=expiry,
            estimated=expiry is not None,
            date_kind=habit.date_kind if habit and habit.date_kind else food.date_kind,
            units=units,
            pack_size=pack,
            variant=variant,
            receipt_text=line.text,
            unit_price_cents=price,
        )
        adds.append(add)
        items.append(ImportedItem(add.id, food.id, location.id, line.name, units, expiry, variant))
    if not adds:
        return []
    # Let the normal receipt review reconcile partial and full matches with recent stock.
    choices_added = {(add.food_id, add.variant) for add in adds}
    recent = await recent_adds(db, home.id, {add.food_id for add in adds})
    if any((item.food_id, item.variant) in choices_added for item in recent):
        return []
    # A rejected command must leave even the successfully applied lines waiting.
    savepoint = await db.begin_nested()
    results = await run_commands(db, home.id, user_id, adds)
    if any(result.status != "applied" for result in results):
        await savepoint.rollback()
        return []
    db.add(
        EbonImport(
            id=row.id,
            household_id=home.id,
            store=receipt.store,
            received_at=now,
            items=msgspec.to_builtins(items),
            upload_digest=row.upload_digest,
            content_digest=row.content_digest,
            seen=[],
        )
    )
    await db.delete(row)
    await savepoint.commit()
    return items


async def _replaced(
    db: AsyncSession,
    home: Household,
    items: list[ImportedItem],
    zone: ZoneInfo,
    today: date,
) -> LocalizedName | None:
    """The food the push asks about: an older lot of it was open or nearly empty, so one of
    these purchases probably replaced it."""
    bought_ids = {item.food_id for item in items}
    rows = await db.execute(
        select(LotRow, Food, Location, FoodHabit)
        .join(Food, Food.id == LotRow.food_id)
        .join(Location, Location.id == LotRow.location_id)
        .outerjoin(
            FoodHabit,
            and_(
                FoodHabit.food_id == LotRow.food_id,
                FoodHabit.household_id == LotRow.household_id,
            ),
        )
        .where(LotRow.household_id == home.id, LotRow.food_id.in_(bought_ids))
    )
    drift_lots: list[DriftLot] = []
    drift_foods: dict[str, DriftFood] = {}
    food_names: dict[str, LocalizedName] = {}
    for index, (lot_row, food, location, habit) in enumerate(rows):
        food_id = str(lot_row.food_id)
        prediction = resolve(shelf_life_layers(food, habit, location))
        p_size = pack_size(food, habit)
        counted = (food.key is None and food.category == "leftovers") or p_size is not None
        drift_lots.append(
            DriftLot(
                id=str(index),
                food_id=food_id,
                location_kind=location.kind,
                confirmed_on=lot_row.last_confirmed_at.astimezone(zone).date(),
                added_on=lot_row.added_at.astimezone(zone).date(),
                level=lot_row.level,
                units=lot_row.units,
                counted=counted,
                expires_on=lot_row.expires_on,
                estimated=lot_row.estimated,
                opened_on=lot_row.opened_on,
                opened_days=opened_days(food, habit),
                needs_variant=food.needs_variant,
                variant=lot_row.variant,
                predicted_days=prediction.days if prediction is not None else None,
            )
        )
        if food_id not in drift_foods:
            drift_foods[food_id] = DriftFood(
                id=food_id,
                cadence_days=cadence_days(habit.recent_add_days) if habit is not None else None,
                pack_size=p_size,
                variant_pack_sizes=habit.variant_pack_sizes if habit is not None else {},
            )
            food_names[food_id] = LocalizedName(de=food.name_de, en=food.name_en)
    matched = first_replaced_food(
        drift_lots,
        drift_foods,
        [(str(item.food_id), item.variant) for item in items],
        today,
    )
    return food_names[matched] if matched is not None else None


def _recent(home: UUID):
    return select(EbonImport).where(
        EbonImport.household_id == home, EbonImport.received_at > datetime.now(UTC) - RECOVERY
    )


class Correction(msgspec.Struct):
    commands: Annotated[
        list[Add | LinkReceiptText | LinkBarcode | CreateFood | CreateCategory],
        msgspec.Meta(max_length=MAX_COMMANDS),
    ]


async def _originals(db: AsyncSession, row: EbonImport) -> list[Add]:
    items = msgspec.convert(row.items, list[ImportedItem])
    ids = [item.event_id for item in items]
    events = await db.scalars(
        select(EventRow).where(EventRow.household_id == row.household_id, EventRow.id.in_(ids))
    )
    by_id = {event.id: msgspec.convert(event.payload["command"], Add) for event in events}
    if not all(i in by_id for i in ids):
        raise ClientException("stock_changed", status_code=409)
    return [by_id[i] for i in ids]


async def _reverse(db: AsyncSession, row: EbonImport, user: UUID) -> None:
    ids = [item.event_id for item in msgspec.convert(row.items, list[ImportedItem])]
    if not await can_undo_adds(db, row.household_id, ids):
        raise ClientException("stock_changed", status_code=409)
    commands = [Undo(id=uuid4(), occurred_at=datetime.now(UTC), event_id=i) for i in reversed(ids)]
    results = await run_commands(db, row.household_id, user, commands)
    if any(result.status != "applied" for result in results):
        raise ClientException("stock_changed", status_code=409)


class ImportsController(Controller):
    path = "/ebon-imports"

    @get("")
    async def recent(
        self, membership: NamedDependency[Membership], db_session: NamedDependency[AsyncSession]
    ) -> list[ImportedEbon]:
        rows = await db_session.scalars(
            _recent(membership.household_id).order_by(EbonImport.received_at.desc())
        )
        imports: list[ImportedEbon] = []
        for row in rows:
            items = msgspec.convert(row.items, list[ImportedItem])
            available = not row.undone and await can_undo_adds(
                db_session, row.household_id, [item.event_id for item in items]
            )
            imports.append(
                ImportedEbon(
                    row.id,
                    STORE_NAMES[row.store],
                    row.store,
                    row.received_at,
                    row.received_at + RECOVERY,
                    items,
                    sum(i.units for i in items),
                    membership.user_id in row.seen,
                    row.undone,
                    available,
                )
            )
        return imports

    @post("/{import_id:uuid}/dismiss", status_code=204)
    async def dismiss(
        self,
        import_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        row = await db_session.scalar(
            _recent(membership.household_id).where(EbonImport.id == import_id).with_for_update()
        )
        if row is None:
            raise NotFoundException()
        if membership.user_id not in row.seen:
            row.seen = [*row.seen, membership.user_id]

    @post("/{import_id:uuid}/undo", status_code=204)
    async def undo(
        self,
        import_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        home, user = membership.household_id, membership.user_id
        await lock_member_household(db_session, home, user)
        row = await db_session.scalar(
            _recent(home).where(EbonImport.id == import_id).with_for_update()
        )
        if row is None:
            raise NotFoundException()
        if row.undone:
            return
        await _reverse(db_session, row, user)
        row.undone = True

    @get("/{import_id:uuid}/review")
    async def review(
        self,
        import_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> list[Add]:
        """Read the exact lot choices, including prices and estimates, without taking stock out."""
        row = await db_session.scalar(
            _recent(membership.household_id).where(EbonImport.id == import_id)
        )
        if row is None or row.undone:
            raise NotFoundException()
        return await _originals(db_session, row)

    @post("/{import_id:uuid}/correct", status_code=204)
    async def correct(
        self,
        import_id: FromPath[UUID],
        data: JSONBody[Correction],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Replace atomically. Stale corrections and undos cannot target the next revision."""
        home, user = membership.household_id, membership.user_id
        await lock_member_household(db_session, home, user)
        row = await db_session.scalar(
            _recent(home).where(EbonImport.id == import_id).with_for_update()
        )
        if row is None or row.undone:
            raise ClientException("stock_changed", status_code=409)
        originals = await _originals(db_session, row)
        items = msgspec.convert(row.items, list[ImportedItem])
        lines = {
            add.receipt_text: (add, item.name) for add, item in zip(originals, items, strict=True)
        }
        revised: list[ImportedItem] = []
        commands: list[Command] = []
        for command in data.commands:
            if command.receipt:
                raise ClientException("invalid_entry")
            if isinstance(command, Add):
                if command.receipt_text not in lines:
                    raise ClientException("invalid_entry")
                original, name = lines[command.receipt_text]
                command = msgspec.structs.replace(command, occurred_at=original.occurred_at)
                revised.append(
                    ImportedItem(
                        command.id,
                        command.food_id,
                        command.location_id,
                        name,
                        command.units,
                        command.expires_on,
                        command.variant,
                    )
                )
            elif isinstance(command, LinkReceiptText):
                if command.text not in lines:
                    raise ClientException("invalid_entry")
                previous = lines[command.text][0]
                alias = await db_session.get(ReceiptAlias, (home, command.text))
                if not alias or (alias.food_id, alias.variant) != (
                    previous.food_id,
                    previous.variant,
                ):
                    raise ClientException("stock_changed", status_code=409)
            commands.append(command)
        await _reverse(db_session, row, user)
        results = await run_commands(db_session, home, user, commands)
        if any(result.status != "applied" for result in results):
            raise ClientException("stock_changed", status_code=409)
        if revised:
            row.id = uuid4()
            row.items = msgspec.to_builtins(revised)
        else:
            row.undone = True
