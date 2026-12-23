"""Shopping trips: a member at the store, so the others can add to the list in time."""

from datetime import datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from litestar import Controller, Request, Response, delete, put
from litestar.background_tasks import BackgroundTask
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.params import FromPath, SkipValidation
from msgspec import Struct
from sqlalchemy import case, exists, or_, select, update
from sqlalchemy import delete as sql_delete
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics
from speis.db.models import Membership, ShoppingEntryRow, ShoppingTrip, User
from speis.households.service import lock_member_household
from speis.notifications.push import Notice, PushSender, Sessions, push_quietly
from speis.notifications.text import TripStarted
from speis.stock.live import notify_stock

TRIP_LENGTH = timedelta(hours=2)
# Starting and ending trips in a row notifies the household once in this time.
PUSH_GAP = timedelta(minutes=30)


class Trip(Struct):
    user_id: UUID
    started_at: datetime


async def running_trips(db: AsyncSession, household_id: UUID, now: datetime) -> list[Trip]:
    rows = await db.execute(
        select(ShoppingTrip.user_id, ShoppingTrip.started_at)
        .where(ShoppingTrip.household_id == household_id, ShoppingTrip.ends_at > now)
        .order_by(ShoppingTrip.started_at)
    )
    return [Trip(user_id, started_at) for user_id, started_at in rows]


async def start_trip(
    db: AsyncSession, household_id: UUID, user_id: UUID, now: datetime
) -> tuple[list[UUID], bool]:
    """Starts the member's trip, or extends a running one to two hours from now, and answers
    the members to notify and whether this started a new trip for the caller. Only the first trip
    of a round notifies, so a second shopper or an extension says nothing, and a round starts with
    no claims left from the last one."""
    household, _ = await lock_member_household(db, household_id, user_id)
    household.last_trip_at = now
    await notify_stock(db, household_id)
    already_running = bool(
        await db.scalar(
            select(
                exists().where(
                    ShoppingTrip.household_id == household_id,
                    ShoppingTrip.user_id == user_id,
                    ShoppingTrip.ends_at > now,
                )
            )
        )
    )
    round_running = await db.scalar(
        select(
            exists().where(ShoppingTrip.household_id == household_id, ShoppingTrip.ends_at > now)
        )
    )
    statement = pg_insert(ShoppingTrip).values(
        household_id=household_id, user_id=user_id, started_at=now, ends_at=now + TRIP_LENGTH
    )
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[ShoppingTrip.household_id, ShoppingTrip.user_id],
            set_={
                "started_at": case(
                    (ShoppingTrip.ends_at > now, ShoppingTrip.started_at),
                    else_=statement.excluded.started_at,
                ),
                "ends_at": statement.excluded.ends_at,
            },
        )
    )
    started = not already_running
    if round_running:
        return [], started
    await db.execute(
        update(ShoppingEntryRow)
        .where(
            ShoppingEntryRow.household_id == household_id, ShoppingEntryRow.claimed_by.is_not(None)
        )
        .values(claimed_by=None)
    )
    if household.trip_pushed_at is not None and now - household.trip_pushed_at < PUSH_GAP:
        return [], started
    household.trip_pushed_at = now
    today = now.astimezone(ZoneInfo(household.timezone)).date()
    return (
        list(
            await db.scalars(
                select(Membership.user_id)
                .join(User, User.id == Membership.user_id)
                .where(
                    Membership.household_id == household_id,
                    Membership.user_id != user_id,
                    Membership.notify_trips,
                    or_(User.reminders_paused_until.is_(None), User.reminders_paused_until < today),
                )
            )
        ),
        started,
    )


class ShoppingTripController(Controller):
    """The caller's own trip. Both need the network: a trip is news for the others now."""

    path = "/shopping/trip"

    @put("", status_code=204)
    async def start(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        # Litestar cannot check a Protocol or a Callable.
        push: NamedDependency[SkipValidation[PushSender | None]],
        sessions: NamedDependency[SkipValidation[Sessions]],
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> Response[None]:
        """Starts the caller's trip, or extends it to two hours from now. The first trip of a
        round pushes the other members once, after the session commits."""
        user = request.user
        now = datetime.now().astimezone()
        notify, started = await start_trip(db_session, household_id, user.id, now)
        if started:
            analytics.capture(
                str(user.id), "shopping_trip_started", {"household_id": str(household_id)}
            )
        if not notify or push is None:
            return Response(None, status_code=204)
        notice = Notice(
            user_ids=notify,
            message=TripStarted(user.display_name),
            url=f"/h/{household_id}/shopping",
            tag=f"trip:{household_id}",
        )
        task = BackgroundTask(push_quietly, sessions, notice, push)
        return Response(None, status_code=204, background=task)

    @delete("", status_code=204)
    async def end(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> None:
        """Ends the caller's trip. What they said they would get and did not is up for grabs."""
        user_id = request.user.id
        now = datetime.now().astimezone()
        household, _ = await lock_member_household(db_session, household_id, user_id)
        await notify_stock(db_session, household_id)
        household.last_trip_at = now
        deleted_ends_at = await db_session.scalar(
            sql_delete(ShoppingTrip)
            .where(ShoppingTrip.household_id == household_id, ShoppingTrip.user_id == user_id)
            .returning(ShoppingTrip.ends_at)
        )
        await db_session.execute(
            update(ShoppingEntryRow)
            .where(
                ShoppingEntryRow.household_id == household_id,
                ShoppingEntryRow.claimed_by == user_id,
            )
            .values(claimed_by=None)
        )
        if deleted_ends_at is not None and deleted_ends_at > now:
            analytics.capture(
                str(user_id), "shopping_trip_ended", {"household_id": str(household_id)}
            )
