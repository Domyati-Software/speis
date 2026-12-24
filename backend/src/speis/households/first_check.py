"""Booking the one check before the next shop. The first member to book it gets it."""

from datetime import date, datetime, time
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from litestar import Controller, Request, delete, get, post, put
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody
from msgspec import Meta, Struct
from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    ClosedPrompt,
    Household,
    Location,
    LotRow,
    Membership,
    Nudge,
    PushSubscription,
    User,
)
from speis.households.service import lock_member_household
from speis.notifications.nudges import (
    check_times,
    is_paused,
    lots_to_check,
    move,
    offer_days,
    wants_check,
)
from speis.stock.apply import LotKey

# Booking, cancelling and muting serialize on this, so two members booking at once cannot both
# get the check, and a mute cannot miss a booking that has not committed yet.
RESOURCE = "first-check"
Clock = Annotated[str, Meta(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]


class Booking(Struct, frozen=True):
    lot: LotKey
    day: date
    time: Clock


class CheckOptions(Struct, frozen=True):
    """The lots, days and times a booking may choose from, the suggestion first."""

    lots: list[LotKey]
    days: list[date]
    times: list[Clock]


class FirstCheck(Struct, frozen=True):
    """What this member sees of the household's check. "offered" comes with `options`; "booked" is
    their own `booking`, with `options` while it can still change; "taken" is another member's,
    by `booked_by`. "none" shows nothing. `stale` marks their booking at a time that is no longer
    one of their reminder times: it would not go out until they book another time."""

    status: Literal["none", "offered", "booked", "taken"]
    options: CheckOptions | None
    booking: Booking | None
    booked_by: str | None
    stale: bool


NONE = FirstCheck("none", None, None, None, stale=False)


class Landed(Struct):
    nudge_id: UUID


class Landing(Struct):
    """The lot the check asks about."""

    lot: LotKey


def _key(nudge: Nudge) -> LotKey:
    return LotKey(nudge.food_id, nudge.location_id, nudge.expires_on, nudge.variant)


def _booking(nudge: Nudge) -> Booking:
    slot = nudge.due_slot
    return Booking(_key(nudge), slot.date(), slot.strftime("%H:%M"))


async def _options(
    db: AsyncSession, user: User, membership: Membership, household: Household, now: datetime
) -> CheckOptions | None:
    """What a booking may choose, or None while this member is not offered the check."""
    zone = ZoneInfo(household.timezone)
    today = now.astimezone(zone).date()
    if (
        is_paused(user.reminders_paused_until, today)
        or not wants_check(user, membership)
        or not household.offers_first_check
    ):
        return None
    days = offer_days(membership.joined_at.astimezone(zone).date(), today)
    times = [clock.strftime("%H:%M") for clock in check_times(user.digest_times)]
    if not days or not times:
        return None
    rows = await db.execute(
        select(LotRow.food_id, LotRow.location_id, LotRow.expires_on, LotRow.variant, Location.kind)
        .join(Location, Location.id == LotRow.location_id)
        .where(LotRow.household_id == household.id)
    )
    lots = lots_to_check(
        [
            (LotKey(food, location, expires, variant), kind)
            for food, location, expires, variant, kind in rows
        ],
        today,
        days[-1],
        warning_days=membership.expiry_warning_days,
    )
    if not lots:
        return None
    return CheckOptions(lots, days, times)


async def _nudges(
    db: AsyncSession, user_id: UUID, household_id: UUID, *, lock: bool = False
) -> tuple[Nudge | None, Nudge | None]:
    """This member's check, and another member's that is not cancelled. A write locks them, so
    it waits for the reminder loop that may be sending one."""
    query = select(Nudge).where(
        Nudge.household_id == household_id,
        Nudge.kind == "first_check",
        or_(Nudge.user_id == user_id, Nudge.state != "cancelled"),
    )
    nudges = list(await db.scalars(query.with_for_update() if lock else query))
    mine = next((n for n in nudges if n.user_id == user_id), None)
    other = next((n for n in nudges if n.user_id != user_id), None)
    return mine, other


async def first_check(
    db: AsyncSession, user: User, membership: Membership, household: Household, now: datetime
) -> FirstCheck:
    mine, other = await _nudges(db, user.id, household.id)
    if mine is not None and mine.state == "booked":
        options = await _options(db, user, membership, household, now)
        stale = mine.due_slot.time() not in check_times(user.digest_times)
        return FirstCheck("booked", options, _booking(mine), None, stale)
    if other is not None:
        if other.state != "booked":
            return NONE
        by = await db.scalar(select(User.display_name).where(User.id == other.user_id))
        return FirstCheck("taken", None, _booking(other), by, stale=False)
    # Cancelled stays out of sight, and a sent, landed or dropped check is over.
    if mine is not None:
        return NONE
    closed = await db.scalar(
        select(ClosedPrompt.prompt).where(
            ClosedPrompt.user_id == user.id, ClosedPrompt.prompt == "first_check"
        )
    )
    options = None if closed else await _options(db, user, membership, household, now)
    if options is None:
        return NONE
    return FirstCheck("offered", options, None, None, stale=False)


async def book(
    db: AsyncSession, user_id: UUID, household_id: UUID, booking: Booking, now: datetime
) -> FirstCheck:
    household, membership = await lock_member_household(
        db, household_id, user_id, resource=RESOURCE
    )
    # Read after the lock, so a mute or pause that committed first counts.
    user = await db.get_one(User, user_id, populate_existing=True)
    mine, other = await _nudges(db, user.id, household_id, lock=True)
    if other is not None:
        raise ClientException("first_check_taken", status_code=409)
    if mine is not None and mine.state not in ("booked", "cancelled"):
        raise ClientException("first_check_over", status_code=409)
    options = await _options(db, user, membership, household, now)
    if (
        options is None
        or booking.lot not in options.lots
        or booking.day not in options.days
        or booking.time not in options.times
    ):
        raise ClientException("first_check_unavailable")
    # Only a booking someone can be reached for holds the household's one check.
    if not await db.scalar(select(exists().where(PushSubscription.user_id == user.id))):
        raise ClientException("first_check_no_phone")
    lot = booking.lot
    if mine is None:
        mine = Nudge(
            user_id=user.id,
            household_id=household_id,
            kind="first_check",
            state="booked",
            booked_at=now,
        )
        db.add(mine)
    else:
        move(mine, "booked", now)
    mine.food_id, mine.location_id = lot.food_id, lot.location_id
    mine.expires_on, mine.variant = lot.expires_on, lot.variant
    mine.due_slot = datetime.combine(booking.day, time.fromisoformat(booking.time))
    await db.flush()
    return await first_check(db, user, membership, household, now)


async def cancel(db: AsyncSession, user_id: UUID, household_id: UUID, now: datetime) -> FirstCheck:
    household, membership = await lock_member_household(
        db, household_id, user_id, resource=RESOURCE
    )
    user = await db.get_one(User, user_id, populate_existing=True)
    mine, _ = await _nudges(db, user.id, household_id, lock=True)
    if mine is not None and mine.state == "booked":
        move(mine, "cancelled", now)
        await db.flush()
    return await first_check(db, user, membership, household, now)


async def cancel_on_mute(
    db: AsyncSession, user_id: UUID, household_id: UUID, now: datetime
) -> None:
    """Muting expiry reminders or fridge checks for a household cancels the person's check there.
    Waits for a booking in progress, so it sees that booking once it commits."""
    await lock_member_household(db, household_id, user_id, resource=RESOURCE)
    nudge = await db.scalar(
        select(Nudge)
        .where(
            Nudge.user_id == user_id,
            Nudge.household_id == household_id,
            Nudge.state == "booked",
        )
        .with_for_update()
    )
    if nudge is not None:
        move(nudge, "cancelled", now)


class FirstCheckController(Controller):
    """The caller's check before their next shop in this household. Each needs the network."""

    path = "/first-check"

    @get("")
    async def show(
        self,
        membership: NamedDependency[Membership],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> FirstCheck:
        household = await db_session.get_one(Household, membership.household_id)
        return await first_check(
            db_session, request.user, membership, household, datetime.now().astimezone()
        )

    @put("")
    async def book(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[Booking],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> FirstCheck:
        """Books the check, or changes the lot or slot of the caller's booking, while the offer
        is open. 409 `first_check_taken` when another member booked it first, 400
        `first_check_no_phone` while no browser receives the caller's pushes."""
        now = datetime.now().astimezone()
        return await book(db_session, request.user.id, household_id, data, now)

    @delete("", status_code=200)
    async def cancel(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> FirstCheck:
        """Cancels the caller's booking. Nothing booked is nothing to cancel."""
        now = datetime.now().astimezone()
        return await cancel(db_session, request.user.id, household_id, now)

    @post("/landed", status_code=200)
    async def land(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[Landed],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Landing:
        """The caller opened their check from its push: records when, once, and answers the lot."""
        nudge = await db_session.scalar(
            select(Nudge)
            .where(
                Nudge.id == data.nudge_id,
                Nudge.user_id == request.user.id,
                Nudge.household_id == household_id,
            )
            .with_for_update()
        )
        if nudge is None or nudge.state not in ("sent", "landed"):
            raise NotFoundException()
        if nudge.state == "sent":
            move(nudge, "landed", datetime.now().astimezone())
        return Landing(_key(nudge))
