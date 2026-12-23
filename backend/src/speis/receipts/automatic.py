"""One transaction per delivery, one independently reversible group per known eBon."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import msgspec
from litestar import Controller, get, post
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.resolution import Known
from speis.db.models import (
    EbonImport,
    Food,
    FoodHabit,
    Household,
    Location,
    Membership,
    WaitingReceipt,
    variant_pack_size,
)
from speis.foods.locations import load_category_default_locations, resolve_default_location
from speis.foods.predict import resolve, shelf_life_layers
from speis.households.service import lock_member_household
from speis.receipts.collect import ModelOnlyReceipt
from speis.receipts.routes import NotFood, match_receipt
from speis.receipts.stores import STORE_NAMES, StoreReceipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS, Add
from speis.stock.commands import Undo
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
    received_at: datetime
    deadline: datetime
    items: list[ImportedItem]
    count: int
    seen: bool
    undone: bool
    can_undo: bool


async def auto_add(
    db: AsyncSession, row: WaitingReceipt, receipt: StoreReceipt, user_id: UUID
) -> int:
    home = await db.get_one(Household, row.household_id)
    if (
        not home.auto_add_ebons
        or isinstance(receipt, ModelOnlyReceipt)
        or receipt.missing
        or receipt.store not in STORE_NAMES
        or not row.upload_digest
    ):
        return 0
    matched = await match_receipt(db, home.id, receipt, receipt.store)
    lines = [line for line in matched.items if not isinstance(line.match, NotFood)]
    if not lines or any(not isinstance(line.match, Known) for line in lines):
        return 0
    locations = list(
        await db.scalars(
            select(Location).where(Location.household_id == home.id).order_by(Location.sort_order)
        )
    )
    defaults = await load_category_default_locations(db, home.id, locations)
    now = datetime.now(UTC)
    today = now.astimezone(ZoneInfo(home.timezone)).date()
    adds: list[Add] = []
    items: list[ImportedItem] = []
    for line in lines:
        match = line.match
        assert isinstance(match, Known)
        food = await db.get_one(Food, match.food_id)
        if food.needs_variant and not match.variant:
            return 0
        habit = await db.get(FoodHabit, (home.id, food.id))
        location_id = resolve_default_location(
            food.category,
            food.location_kind,
            locations,
            habit_location_id=habit.default_location_id if habit else None,
            category_defaults=defaults,
        )
        location = next((loc for loc in locations if loc.id == location_id), None)
        pack = variant_pack_size(food, habit, match.variant)
        units = line.units * (pack or 1)
        price = line.unit_price_cents
        if (
            not location
            or not 1 <= units <= MAX_UNITS
            or (price is not None and not 1 <= price <= MAX_UNIT_PRICE_CENTS)
        ):
            return 0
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
            variant=match.variant,
            receipt_text=line.text,
            unit_price_cents=price,
        )
        adds.append(add)
        items.append(
            ImportedItem(add.id, food.id, location.id, line.name, units, expiry, match.variant)
        )
    # A rejected command must leave even the successfully applied lines waiting.
    savepoint = await db.begin_nested()
    results = await run_commands(db, home.id, user_id, adds)
    if any(result.status != "applied" for result in results):
        await savepoint.rollback()
        return 0
    db.add(
        EbonImport(
            id=row.id,
            household_id=home.id,
            store=STORE_NAMES[receipt.store],
            received_at=now,
            items=msgspec.to_builtins(items),
            upload_digest=row.upload_digest,
            content_digest=row.content_digest,
            seen=[],
        )
    )
    await db.delete(row)
    await savepoint.commit()
    return sum(item.units for item in items)


def _recent(home: UUID):
    return select(EbonImport).where(
        EbonImport.household_id == home, EbonImport.received_at > datetime.now(UTC) - RECOVERY
    )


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
        ids = [item.event_id for item in msgspec.convert(row.items, list[ImportedItem])]
        if not await can_undo_adds(db_session, home, ids):
            raise ClientException("stock_changed", status_code=409)
        commands = [
            Undo(id=uuid4(), occurred_at=datetime.now(UTC), event_id=i) for i in reversed(ids)
        ]
        results = await run_commands(db_session, home, user, commands)
        if any(result.status != "applied" for result in results):
            raise ClientException("stock_changed", status_code=409)
        row.undone = True
