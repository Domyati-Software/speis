"""Household food value resolution and write-time event snapshotting."""

from datetime import datetime, time, timedelta
from statistics import median_low
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from msgspec import Struct
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    EventImpact,
    EventRow,
    Food,
    FoodHabit,
    FoodPriceHabit,
    FoodReferencePrice,
    Household,
    HouseholdImpactSettings,
    LotPrice,
    LotRow,
    pack_size,
)
from speis.domain import PriceSource
from speis.foods.catalog import catalog_price_cents
from speis.stock.apply import LotKey
from speis.stock.commands import AvoidDuplicate, Saving

MAX_RECENT_PRICES = 10
RESCUE_WINDOW_DAYS = 3
DEFAULT_COUNTRY = "DE"
DEFAULT_CURRENCY = "EUR"


async def household_locale_settings(db: AsyncSession, household_id: UUID) -> tuple[str, str]:
    """(country, currency) for a household, defaulting to Germany / EUR."""
    row = await db.get(HouseholdImpactSettings, household_id)
    if row is None:
        return DEFAULT_COUNTRY, DEFAULT_CURRENCY
    return row.country, row.currency


class Price(Struct, frozen=True):
    cents: int
    currency: str
    source: PriceSource = "receipt"


async def lot_price(db: AsyncSession, household_id: UUID, key: LotKey) -> Price | None:
    row = await db.scalar(
        select(LotPrice).where(
            LotPrice.household_id == household_id,
            LotPrice.food_id == key.food_id,
            LotPrice.location_id == key.location_id,
            LotPrice.expires_on.is_not_distinct_from(key.expires_on),
            LotPrice.variant.is_not_distinct_from(key.variant),
        )
    )
    return Price(row.unit_price_cents, row.currency, row.price_source) if row else None


async def set_lot_price(
    db: AsyncSession, household_id: UUID, key: LotKey, price: Price | None
) -> None:
    if price is None:
        await db.execute(
            delete(LotPrice).where(
                LotPrice.household_id == household_id,
                LotPrice.food_id == key.food_id,
                LotPrice.location_id == key.location_id,
                LotPrice.expires_on.is_not_distinct_from(key.expires_on),
                LotPrice.variant.is_not_distinct_from(key.variant),
            )
        )
        return
    values = dict(unit_price_cents=price.cents, currency=price.currency, price_source=price.source)
    stmt = pg_insert(LotPrice).values(
        id=uuid4(),
        household_id=household_id,
        food_id=key.food_id,
        location_id=key.location_id,
        expires_on=key.expires_on,
        variant=key.variant,
        **values,
    )
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=[
                LotPrice.household_id,
                LotPrice.food_id,
                LotPrice.location_id,
                LotPrice.expires_on,
                LotPrice.variant,
            ],
            set_=values,
        )
    )


async def remember_receipt_price(
    db: AsyncSession,
    household_id: UUID,
    key: LotKey,
    unit_price_cents: int,
) -> None:
    habit = await db.get(FoodPriceHabit, (household_id, key.food_id))
    recent = [*(habit.recent_unit_prices_cents if habit else []), unit_price_cents][
        -MAX_RECENT_PRICES:
    ]
    habit_stmt = pg_insert(FoodPriceHabit).values(
        household_id=household_id,
        food_id=key.food_id,
        recent_unit_prices_cents=recent,
    )
    await db.execute(
        habit_stmt.on_conflict_do_update(
            index_elements=[FoodPriceHabit.household_id, FoodPriceHabit.food_id],
            set_={"recent_unit_prices_cents": habit_stmt.excluded.recent_unit_prices_cents},
        )
    )


async def resolve_unit_price(
    db: AsyncSession,
    household_id: UUID,
    food: Food,
    price: Price | None,
) -> tuple[int, str, bool]:
    """Prefer a lot receipt, then the household median, then regional and catalog prices."""
    if price is not None:
        return price.cents, price.currency, price.source == "receipt"

    country, currency = await household_locale_settings(db, household_id)

    habit = await db.get(FoodPriceHabit, (household_id, food.id))
    if habit is not None and habit.recent_unit_prices_cents:
        return int(median_low(habit.recent_unit_prices_cents)), currency, False

    ref = await db.get(FoodReferencePrice, (food.id, country))
    if ref is None and country != DEFAULT_COUNTRY:
        ref = await db.get(FoodReferencePrice, (food.id, DEFAULT_COUNTRY))
    if ref is not None:
        return ref.unit_price_cents, ref.currency, False

    return catalog_price_cents(food.key, food.category), currency, False


async def record_event_impact(
    db: AsyncSession,
    household_id: UUID,
    event_id: UUID,
    kind: str,
    food: Food,
    key: LotKey,
    units: int,
    occurred_at: datetime,
    price: Price | None,
    bottle_pack_size: int | None = None,
) -> None:
    """Snapshots food value onto `event_impacts` at write time."""
    if kind not in ("use_up", "freeze", "discard") or units <= 0:
        return

    household = await db.get_one(Household, household_id)
    habit = await db.get(FoodHabit, (household_id, food.id))
    per_pack = bottle_pack_size or pack_size(food, habit)
    packs = units / per_pack if per_pack is not None and per_pack > 0 else float(units)

    unit_price_cents, currency, value_exact = await resolve_unit_price(
        db, household_id, food, price
    )

    local_day = occurred_at.astimezone(ZoneInfo(household.timezone)).date()
    rescued = (
        kind in ("use_up", "freeze")
        and key.expires_on is not None
        and (key.expires_on - local_day).days <= RESCUE_WINDOW_DAYS
    )

    stmt = pg_insert(EventImpact).values(
        household_id=household_id,
        event_id=event_id,
        value_cents=max(1, round(unit_price_cents * packs)),
        currency=currency,
        value_exact=value_exact,
        rescued=rescued,
    )
    await db.execute(stmt.on_conflict_do_nothing())


async def record_avoided_duplicate_impact(
    db: AsyncSession, household_id: UUID, food: Food, command: AvoidDuplicate
) -> Saving | None:
    """Count a skipped purchase once per household day, including concurrent skips."""
    stock = select(LotRow.food_id).where(
        LotRow.household_id == household_id, LotRow.food_id == food.id, LotRow.units > 0
    )
    if command.variant is not None:
        stock = stock.where(func.lower(LotRow.variant) == func.lower(command.variant))
    if await db.scalar(stock.limit(1)) is None:
        return None
    household = await db.get_one(Household, household_id)
    zone = ZoneInfo(household.timezone)
    day = command.occurred_at.astimezone(zone).date()
    start = datetime.combine(day, time(), zone)
    previous = await db.scalar(
        select(EventRow.id)
        .join(EventImpact)
        .where(
            EventRow.household_id == household_id,
            EventRow.kind == "avoid_duplicate",
            EventRow.food_id == food.id,
            EventRow.undone_by.is_(None),
            EventRow.id != command.id,
            EventRow.occurred_at >= start,
            EventRow.occurred_at < start + timedelta(days=1),
            func.lower(EventRow.payload["command"]["variant"].as_string()).is_not_distinct_from(
                func.lower(command.variant)
            ),
        )
        .limit(1)
    )
    if previous is not None:
        return None

    receipts = select(LotPrice).where(
        LotPrice.household_id == household_id,
        LotPrice.food_id == food.id,
        LotPrice.price_source == "receipt",
    )
    if command.variant is not None:
        receipts = receipts.where(func.lower(LotPrice.variant) == func.lower(command.variant))
    receipt = await db.scalar(receipts.order_by(LotPrice.expires_on, LotPrice.id).limit(1))
    price = Price(receipt.unit_price_cents, receipt.currency) if receipt else None
    cents, currency, exact = await resolve_unit_price(db, household_id, food, price)
    value = max(1, cents * command.units)
    db.add(
        EventImpact(
            household_id=household_id,
            event_id=command.id,
            value_cents=value,
            currency=currency,
            value_exact=exact,
            rescued=True,
        )
    )
    return Saving(value, currency, exact)
