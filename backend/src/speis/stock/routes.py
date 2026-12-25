import hashlib
from collections import Counter, defaultdict
from collections.abc import Collection
from datetime import date, datetime, time, timedelta
from statistics import median_low
from typing import Annotated, Any, Literal, cast, get_args
from uuid import UUID
from zoneinfo import ZoneInfo

import msgspec
from litestar import Controller, Request, Response, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.params import FromPath, JSONBody, QueryParameter
from msgspec import Meta, Struct
from sqlalchemy import ColumnElement, Date, Select, and_, func, select
from sqlalchemy import cast as sql_cast
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import EventImpact, EventRow, Food, Household, User
from speis.stock.apply import Discard, Freeze, Lot, UseUp
from speis.stock.commands import AvoidDuplicate, Command, CommandKind, CommandResult
from speis.stock.impact import RESCUE_WINDOW_DAYS, household_locale_settings
from speis.stock.service import run_commands
from speis.stock.state import ShoppingEntry, StoredState, stored_state
from speis.stock.storage import load_lots, load_shopping
from speis.stock.streak import KITCHEN_KINDS, week_streak
from speis.stock.trips import Trip, running_trips

MAX_COMMANDS = 500
WASTE_TREND_MONTHS = 6
WASTE_TOP_MONTHS = 3
WASTE_TOP_FOODS = 3
IMPACT_TOP_SAVES = 5

ImpactRange = Literal["month", "3m", "year"]


class Stock(Struct):
    """`trips` are the members at the store now."""

    lots: list[Lot]
    shopping: list[ShoppingEntry]
    trips: list[Trip]


class EventOut(Struct):
    id: UUID
    kind: CommandKind
    user_id: UUID | None
    occurred_at: datetime
    recorded_at: datetime
    food_id: UUID | None
    units: int
    undone: bool
    command: Command


class EventPage(Struct):
    events: list[EventOut]
    next_before: UUID | None


class Tally(Struct):
    eaten: int
    frozen: int
    thrown_away: int


class Stats(Struct):
    rescued_this_week: int
    total_added: int
    this_month: Tally
    last_month: Tally
    # The first day of the month `last_month` counts, in the household's timezone.
    last_month_start: date
    currency: str = "EUR"
    rescued_cents_this_month: int = 0
    rescued_cents_last_month: int = 0
    # Weeks in the household's streak, and whether the week that is running is already one.
    week_streak: int = 0
    week_kept: bool = False


class WasteEntry(Struct):
    id: UUID
    food_id: UUID | None
    variant: str | None
    user_id: UUID | None
    occurred_at: datetime
    units: int


class WasteFood(Struct):
    """A food the household threw away often. `tip` says what the throws had in common:
    `opened` when most were opened lots, otherwise `days` is the usual age when thrown."""

    food_id: UUID
    times: int
    tip: Literal["opened", "days"]
    days: int


class WasteMonthTally(Struct):
    month: date
    tally: Tally


class WasteLog(Struct):
    """One month of what left the kitchen. `months` runs oldest first and ends with `month`;
    gone lots are left out, because nobody said they were wasted."""

    month: date
    months: list[WasteMonthTally]
    top: list[WasteFood]
    entries: list[WasteEntry]


class ImpactMonth(Struct):
    month: date
    tally: Tally
    saved_cents: int
    wasted_cents: int


SaveKind = Literal["use_up", "freeze", "avoid_duplicate"]
SAVE_KINDS = get_args(SaveKind)


class ImpactSave(Struct):
    id: UUID
    food_id: UUID | None
    variant: str | None
    kind: SaveKind
    units: int
    value_cents: int
    exact: bool
    occurred_at: datetime


class ImpactRescuedFood(Struct):
    """The units of one food and variety that the household ate or froze close to their date.
    `food_id` is None for food that was deleted since."""

    food_id: UUID | None
    variant: str | None
    eaten: int
    frozen: int


class ImpactWastedFood(Struct):
    food_id: UUID
    times: int
    tip: Literal["opened", "days"]
    days: int
    wasted_cents: int
    exact: bool = False
    early_location_id: UUID | None = None
    """Set when at least half of the lots were thrown away before their date, or had none: the
    place most of them were kept. The date came too late there, so a shorter shelf life helps."""


class ImpactWasteEntry(Struct):
    id: UUID
    food_id: UUID | None
    variant: str | None
    user_id: UUID | None
    occurred_at: datetime
    units: int
    wasted_cents: int
    exact: bool = False


class SpendingCategory(Struct):
    """What a household paid for one food category. `category` is None for food that was
    deleted since."""

    category: str | None
    cents: int


class SpendingMonth(Struct):
    """What a household paid for food it added in a month, by category, largest first."""

    month: date
    cents: int
    categories: list[SpendingCategory]


class ImpactReport(Struct):
    """Household food value analytics for a timeframe (`month`, `3m`, `year`). `spending` covers
    the months of `months`, whatever the timeframe. `rescued_items` is the units of
    `rescued_foods`, most first, plus the `avoided_items` nobody bought twice."""

    range: ImpactRange
    month: date
    currency: str
    rescued_cents: int
    wasted_cents: int
    rescued_items: int
    avoided_items: int
    rescued_foods: list[ImpactRescuedFood]
    exact_count: int
    estimated_count: int
    tally: Tally
    months: list[ImpactMonth]
    biggest_saves: list[ImpactSave]
    top_wasted: list[ImpactWastedFood]
    entries: list[ImpactWasteEntry]
    spending: list[SpendingMonth]


async def load_stock(db: AsyncSession, household_id: UUID) -> Stock:
    return Stock(
        lots=await load_lots(db, household_id),
        shopping=await load_shopping(db, household_id),
        trips=await running_trips(db, household_id, datetime.now().astimezone()),
    )


def _outcomes(household_id: UUID, start: datetime, end: datetime) -> Select[str, int]:
    return (
        select(EventRow.kind, func.coalesce(func.sum(EventRow.units), 0))
        .where(
            EventRow.household_id == household_id,
            EventRow.undone_by.is_(None),
            EventRow.kind.in_(("use_up", "freeze", "discard")),
            EventRow.occurred_at >= start,
            EventRow.occurred_at < end,
        )
        .group_by(EventRow.kind)
    )


def _as_tally(totals: dict[str, int]) -> Tally:
    return Tally(
        eaten=totals.get("use_up", 0),
        frozen=totals.get("freeze", 0),
        thrown_away=totals.get("discard", 0),
    )


async def _tally(db: AsyncSession, household_id: UUID, start: datetime, end: datetime) -> Tally:
    rows = await db.execute(_outcomes(household_id, start, end))
    return _as_tally({kind: int(total) for kind, total in rows.all()})


def _month_start(day: date) -> date:
    return day.replace(day=1)


def _add_months(month: date, months: int) -> date:
    index = month.year * 12 + month.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


def _discarded_lots(rows: list[tuple[datetime, StoredState]]) -> list[tuple[datetime, Lot]]:
    return [(at, lot) for at, state in rows for _, lot in state.lots[:1] if lot is not None]


def _waste_tip(rows: list[tuple[datetime, StoredState]]) -> tuple[Literal["opened", "days"], int]:
    before = _discarded_lots(rows)
    opened = sum(1 for _, lot in before if lot.opened_on is not None)
    ages = [max(0, (at - lot.added_at).days) for at, lot in before]
    usual = median_low(ages) if ages else 0
    return ("opened" if before and opened * 2 >= len(before) else "days"), usual


def spoiled_early_in(rows: list[tuple[datetime, StoredState]], zone: ZoneInfo) -> UUID | None:
    """The place most of these thrown-away lots were kept, when at least half of them were thrown
    away before their date or had no date. None when most were thrown away on or after their
    date: the household was warned in time, and an earlier date would only add waste."""
    before = _discarded_lots(rows)
    early = sum(
        1
        for at, lot in before
        if lot.expires_on is None or at.astimezone(zone).date() < lot.expires_on
    )
    if not before or early * 2 < len(before):
        return None
    places = Counter(lot.location_id for _, lot in before)
    return min(places, key=lambda place: (-places[place], str(place)))


async def load_events(
    db: AsyncSession,
    household_id: UUID,
    *,
    food_id: UUID | None = None,
    before: UUID | None = None,
    limit: int = 50,
    exclude_kinds: Collection[str] | None = None,
) -> EventPage:
    statement = select(EventRow).where(EventRow.household_id == household_id)
    if food_id is not None:
        statement = statement.where(EventRow.food_id == food_id)
    if exclude_kinds:
        statement = statement.where(EventRow.kind.notin_(exclude_kinds))
    if before is not None:
        cursor = (
            select(EventRow.seq)
            .where(EventRow.id == before, EventRow.household_id == household_id)
            .scalar_subquery()
        )
        statement = statement.where(EventRow.seq < cursor)
    rows = list(await db.scalars(statement.order_by(EventRow.seq.desc()).limit(limit)))
    return EventPage(
        events=[
            EventOut(
                id=row.id,
                kind=row.kind,  # type: ignore[arg-type]
                user_id=row.user_id,
                occurred_at=row.occurred_at,
                recorded_at=row.recorded_at,
                food_id=row.food_id,
                units=row.units,
                undone=row.undone_by is not None,
                command=msgspec.convert(row.payload["command"], Command),  # type: ignore[arg-type]
            )
            for row in rows
        ],
        next_before=rows[-1].id if len(rows) == limit else None,
    )


async def _spending(
    db: AsyncSession,
    household_id: UUID,
    local_month: ColumnElement[date],
    months: list[date],
    start: datetime,
    end: datetime,
) -> list[SpendingMonth]:
    """What the household paid per month and food category, from the prices its receipts
    printed. An add without a receipt price has no price to count, and an undone add was not
    bought. The price is per pack, and `units` counts pieces when the add names a pack size."""
    command = EventRow.payload["command"]
    price = command["unit_price_cents"].as_integer()
    pack = func.coalesce(command["pack_size"].as_integer(), 1)
    rows = await db.execute(
        select(local_month, Food.category, func.sum(price * ((EventRow.units + pack - 1) // pack)))
        .outerjoin(Food, Food.id == EventRow.food_id)
        .where(
            EventRow.household_id == household_id,
            EventRow.kind == "add",
            EventRow.undone_by.is_(None),
            EventRow.occurred_at >= start,
            EventRow.occurred_at < end,
            price.is_not(None),
        )
        .group_by(local_month, Food.category)
    )
    by_month: dict[date, list[SpendingCategory]] = defaultdict(list)
    for month, category, cents in rows.all():
        by_month[month].append(SpendingCategory(category=category, cents=int(cents)))
    return [
        SpendingMonth(
            month=month,
            cents=sum(entry.cents for entry in by_month[month]),
            categories=sorted(by_month[month], key=lambda e: (-e.cents, e.category or "")),
        )
        for month in months
    ]


def _rescued_foods(saves: list[ImpactSave]) -> list[ImpactRescuedFood]:
    """The units eaten and frozen by food and variety, most first. Foods rescued equally often
    keep the order of `saves`. A purchase skipped because the food was at home rescued none."""
    foods: dict[tuple[UUID | None, str | None], ImpactRescuedFood] = {}
    for save in saves:
        if save.kind == "avoid_duplicate":
            continue
        food = foods.setdefault(
            (save.food_id, save.variant),
            ImpactRescuedFood(save.food_id, save.variant, eaten=0, frozen=0),
        )
        if save.kind == "use_up":
            food.eaten += save.units
        else:
            food.frozen += save.units
    return sorted(foods.values(), key=lambda food: -(food.eaten + food.frozen))


async def load_impact(
    db: AsyncSession,
    household_id: UUID,
    *,
    period: ImpactRange = "month",
    month: date | None = None,
) -> ImpactReport:
    """Household food value analytics for month, 3m, or year."""
    household = await db.get_one(Household, household_id)
    _, currency = await household_locale_settings(db, household_id)
    zone = ZoneInfo(household.timezone)
    shown = _month_start(month or datetime.now(zone).date())

    def at(day: date) -> datetime:
        return datetime.combine(day, time(), zone)

    span_months = {"month": 1, "3m": 3, "year": 12}[period]
    range_start = _add_months(shown, 1 - span_months)
    range_end = _add_months(shown, 1)

    trend_months = [_add_months(shown, offset) for offset in range(1 - WASTE_TREND_MONTHS, 1)]
    local_month = sql_cast(
        func.date_trunc("month", func.timezone(household.timezone, EventRow.occurred_at)), Date
    )

    per_month = await db.execute(
        _outcomes(household_id, at(trend_months[0]), at(range_end))
        .add_columns(local_month)
        .group_by(local_month)
    )
    tally_by_month: dict[date, dict[str, int]] = defaultdict(dict)
    for kind, total, start in per_month.all():
        tally_by_month[start][kind] = int(total)

    impact_by_month_rows = await db.execute(
        select(
            local_month,
            EventRow.kind,
            EventImpact.rescued,
            func.coalesce(func.sum(EventImpact.value_cents), 0),
        )
        .join(
            EventImpact,
            and_(
                EventImpact.household_id == EventRow.household_id,
                EventImpact.event_id == EventRow.id,
            ),
        )
        .where(
            EventRow.household_id == household_id,
            EventRow.undone_by.is_(None),
            EventRow.kind.in_((*SAVE_KINDS, "discard")),
            EventRow.occurred_at >= at(trend_months[0]),
            EventRow.occurred_at < at(range_end),
        )
        .group_by(local_month, EventRow.kind, EventImpact.rescued)
    )
    saved_cents_m: dict[date, int] = defaultdict(int)
    wasted_cents_m: dict[date, int] = defaultdict(int)
    for m_date, kind, is_rescued, val_cents in impact_by_month_rows.all():
        if kind == "discard":
            wasted_cents_m[m_date] += int(val_cents)
        elif is_rescued:
            saved_cents_m[m_date] += int(val_cents)

    months = [
        ImpactMonth(
            month=m,
            tally=_as_tally(tally_by_month[m]),
            saved_cents=saved_cents_m[m],
            wasted_cents=wasted_cents_m[m],
        )
        for m in trend_months
    ]

    range_tally = await _tally(db, household_id, at(range_start), at(range_end))

    event_impact_rows = (
        await db.execute(
            select(EventRow, EventImpact)
            .outerjoin(
                EventImpact,
                and_(
                    EventImpact.household_id == EventRow.household_id,
                    EventImpact.event_id == EventRow.id,
                ),
            )
            .where(
                EventRow.household_id == household_id,
                EventRow.undone_by.is_(None),
                EventRow.kind.in_((*SAVE_KINDS, "discard")),
                EventRow.units > 0,
                EventRow.occurred_at >= at(range_start),
                EventRow.occurred_at < at(range_end),
            )
            .order_by(EventRow.occurred_at.desc(), EventRow.seq.desc())
        )
    ).all()

    rescued_cents = 0
    wasted_cents = 0
    rescued_items = 0
    exact_count = 0
    estimated_count = 0
    saves: list[ImpactSave] = []
    discards_by_food: dict[UUID, list[tuple[datetime, StoredState, int, bool]]] = defaultdict(list)
    waste_entries: list[ImpactWasteEntry] = []

    for row, imp in event_impact_rows:
        val_cents = imp.value_cents if imp is not None else 0
        is_exact = imp.value_exact if imp is not None else False
        is_rescued = imp.rescued if imp is not None else False

        if row.kind == "discard":
            wasted_cents += val_cents
            variant = msgspec.convert(row.payload["command"], Discard).lot.variant
            if row.food_id is not None:
                discards_by_food[row.food_id].append(
                    (
                        row.occurred_at,
                        stored_state(row.payload),
                        val_cents,
                        is_exact,
                    )
                )
            waste_entries.append(
                ImpactWasteEntry(
                    id=row.id,
                    food_id=row.food_id,
                    variant=variant,
                    user_id=row.user_id,
                    occurred_at=row.occurred_at,
                    units=row.units,
                    wasted_cents=val_cents,
                    exact=is_exact,
                )
            )
        elif is_rescued and row.kind in SAVE_KINDS:
            rescued_cents += val_cents
            rescued_items += row.units
            if is_exact:
                exact_count += row.units
            else:
                estimated_count += row.units
            if row.kind == "avoid_duplicate":
                variant = msgspec.convert(row.payload["command"], AvoidDuplicate).variant
            else:
                cmd_type = UseUp if row.kind == "use_up" else Freeze
                variant = msgspec.convert(row.payload["command"], cmd_type).lot.variant
            saves.append(
                ImpactSave(
                    id=row.id,
                    food_id=row.food_id,
                    variant=variant,
                    kind=cast(SaveKind, row.kind),
                    units=row.units,
                    value_cents=val_cents,
                    exact=is_exact,
                    occurred_at=row.occurred_at,
                )
            )

    biggest_saves = sorted(saves, key=lambda s: (-s.value_cents, s.occurred_at))[:IMPACT_TOP_SAVES]

    ranked_wasted = sorted(
        discards_by_food.items(),
        key=lambda item: (-len(item[1]), -sum(x[2] for x in item[1]), str(item[0])),
    )
    top_wasted: list[ImpactWastedFood] = []
    for fid, frows in ranked_wasted[:WASTE_TOP_FOODS]:
        thrown = [(at_dt, st) for at_dt, st, _, _ in frows]
        tip, days = _waste_tip(thrown)
        top_wasted.append(
            ImpactWastedFood(
                food_id=fid,
                times=len(frows),
                tip=tip,
                days=days,
                early_location_id=spoiled_early_in(thrown, zone),
                wasted_cents=sum(x[2] for x in frows),
                exact=bool(frows) and all(x[3] for x in frows),
            )
        )

    return ImpactReport(
        range=period,
        month=shown,
        currency=currency,
        rescued_cents=rescued_cents,
        wasted_cents=wasted_cents,
        rescued_items=rescued_items,
        avoided_items=sum(save.units for save in saves if save.kind == "avoid_duplicate"),
        rescued_foods=_rescued_foods(saves),
        exact_count=exact_count,
        estimated_count=estimated_count,
        tally=range_tally,
        months=months,
        biggest_saves=biggest_saves,
        top_wasted=top_wasted,
        entries=waste_entries[:50],
        spending=await _spending(
            db, household_id, local_month, trend_months, at(trend_months[0]), at(range_end)
        ),
    )


async def load_stats(db: AsyncSession, household_id: UUID) -> Stats:
    household = await db.get_one(Household, household_id)
    _, currency = await household_locale_settings(db, household_id)
    zone = ZoneInfo(household.timezone)
    today = datetime.now(zone).date()
    week_start = today - timedelta(days=today.weekday())

    def at(day: date) -> datetime:
        return datetime.combine(day, time(), zone)

    local_day = sql_cast(func.timezone(household.timezone, EventRow.occurred_at), Date)
    rescued = await db.scalar(
        select(func.coalesce(func.sum(EventRow.units), 0)).where(
            and_(
                EventRow.household_id == household_id,
                EventRow.kind == "use_up",
                EventRow.undone_by.is_(None),
                EventRow.occurred_at >= at(week_start),
                EventRow.lot_expires_on.is_not(None),
                EventRow.lot_expires_on - local_day <= RESCUE_WINDOW_DAYS,
            )
        )
    )
    total_added = await db.scalar(
        select(func.count(EventRow.id)).where(
            and_(
                EventRow.household_id == household_id,
                EventRow.kind == "add",
                EventRow.undone_by.is_(None),
            )
        )
    )
    week = sql_cast(
        func.date_trunc("week", func.timezone(household.timezone, EventRow.occurred_at)), Date
    )
    active_weeks = set(
        await db.scalars(
            select(week)
            .where(
                EventRow.household_id == household_id,
                EventRow.kind.in_(KITCHEN_KINDS),
                EventRow.undone_by.is_(None),
            )
            .distinct()
        )
    )
    this_month = _month_start(today)
    last_month = _month_start(this_month - timedelta(days=1))

    async def _saved_totals(start: datetime, end: datetime) -> int:
        row = (
            await db.execute(
                select(
                    func.coalesce(func.sum(EventImpact.value_cents), 0),
                )
                .join(
                    EventRow,
                    and_(
                        EventImpact.household_id == EventRow.household_id,
                        EventImpact.event_id == EventRow.id,
                    ),
                )
                .where(
                    EventRow.household_id == household_id,
                    EventRow.undone_by.is_(None),
                    EventRow.kind.in_(SAVE_KINDS),
                    EventImpact.rescued.is_(True),
                    EventRow.occurred_at >= start,
                    EventRow.occurred_at < end,
                )
            )
        ).scalar_one()
        return int(row)

    saved_this_cents = await _saved_totals(at(this_month), at(today) + timedelta(days=1))
    saved_last_cents = await _saved_totals(at(last_month), at(this_month))
    return Stats(
        rescued_this_week=int(rescued or 0),
        total_added=int(total_added or 0),
        this_month=await _tally(db, household_id, at(this_month), at(today) + timedelta(days=1)),
        last_month=await _tally(db, household_id, at(last_month), at(this_month)),
        last_month_start=last_month,
        currency=currency,
        rescued_cents_this_month=saved_this_cents,
        rescued_cents_last_month=saved_last_cents,
        week_streak=week_streak(active_weeks, week_start),
        week_kept=week_start in active_weeks,
    )


class StockController(Controller):
    path = ""

    @post("/commands", status_code=200)
    async def commands(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[Annotated[list[Command], Meta(max_length=MAX_COMMANDS)]],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> list[CommandResult]:
        return await run_commands(db_session, household_id, request.user.id, data)

    @get("/stock")
    async def stock(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[Stock]:
        """Every lot and shopping entry, and the running shopping trips. Send the last ETag as
        If-None-Match to get a 304."""
        stock = await load_stock(db_session, household_id)
        digest = hashlib.sha256(msgspec.json.encode(stock)).hexdigest()[:32]
        headers = {"etag": f'"{digest}"', "cache-control": "no-cache"}
        if request.headers.get("if-none-match") == headers["etag"]:
            return Response(cast(Stock, None), status_code=304, headers=headers)
        return Response(stock, headers=headers)

    @get("/events")
    async def events(
        self,
        household_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        food_id: Annotated[UUID | None, QueryParameter()] = None,
        before: Annotated[UUID | None, QueryParameter()] = None,
        limit: Annotated[int, QueryParameter(ge=1, le=200)] = 50,
    ) -> EventPage:
        return await load_events(
            db_session, household_id, food_id=food_id, before=before, limit=limit
        )

    @get("/waste")
    async def waste(
        self,
        household_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        month: Annotated[date | None, QueryParameter()] = None,
    ) -> WasteLog:
        """What was eaten, frozen and thrown away in a month, and what is thrown away most."""
        household = await db_session.get_one(Household, household_id)
        zone = ZoneInfo(household.timezone)
        shown = _month_start(month or datetime.now(zone).date())

        def at(day: date) -> datetime:
            return datetime.combine(day, time(), zone)

        months = [_add_months(shown, offset) for offset in range(1 - WASTE_TREND_MONTHS, 1)]
        local_month = sql_cast(
            func.date_trunc("month", func.timezone(household.timezone, EventRow.occurred_at)), Date
        )
        per_month = await db_session.execute(
            _outcomes(household_id, at(months[0]), at(_add_months(shown, 1)))
            .add_columns(local_month)
            .group_by(local_month)
        )
        totals: dict[date, dict[str, int]] = defaultdict(dict)
        for kind, total, start in per_month.all():
            totals[start][kind] = int(total)
        tallies = [WasteMonthTally(month=start, tally=_as_tally(totals[start])) for start in months]
        discards = (
            select(EventRow)
            .where(
                EventRow.household_id == household_id,
                EventRow.kind == "discard",
                EventRow.units > 0,
                EventRow.undone_by.is_(None),
                EventRow.occurred_at < at(_add_months(shown, 1)),
            )
            .order_by(EventRow.occurred_at.desc(), EventRow.seq.desc())
        )
        recent = list(
            await db_session.scalars(
                discards.where(EventRow.occurred_at >= at(_add_months(shown, 1 - WASTE_TOP_MONTHS)))
            )
        )
        by_food: dict[UUID, list[tuple[datetime, StoredState]]] = defaultdict(list)
        for row in recent:
            if row.food_id is not None:
                by_food[row.food_id].append((row.occurred_at, stored_state(row.payload)))
        ranked = sorted(by_food.items(), key=lambda item: (-len(item[1]), str(item[0])))
        top: list[WasteFood] = []
        for food_id, rows in ranked[:WASTE_TOP_FOODS]:
            tip, days = _waste_tip(rows)
            top.append(WasteFood(food_id=food_id, times=len(rows), tip=tip, days=days))
        return WasteLog(
            month=shown,
            months=tallies,
            top=top,
            entries=[
                WasteEntry(
                    id=row.id,
                    food_id=row.food_id,
                    variant=msgspec.convert(row.payload["command"], Discard).lot.variant,
                    user_id=row.user_id,
                    occurred_at=row.occurred_at,
                    units=row.units,
                )
                for row in recent
                if row.occurred_at >= at(shown)
            ],
        )

    @get("/impact")
    async def impact(
        self,
        household_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        period: Annotated[ImpactRange, QueryParameter(name="range")] = "month",
        month: Annotated[date | None, QueryParameter()] = None,
    ) -> ImpactReport:
        """Household food value analytics for month, 3m, or year."""
        return await load_impact(db_session, household_id, period=period, month=month)

    @get("/stats")
    async def stats(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> Stats:
        return await load_stats(db_session, household_id)
