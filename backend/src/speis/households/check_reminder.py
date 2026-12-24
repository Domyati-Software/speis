"""The fridge check reminder a member asks for after a shop, at a time they choose."""

from collections.abc import Sequence
from datetime import datetime, time, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from litestar import Controller, Request, delete, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException
from litestar.params import FromPath, JSONBody
from msgspec import Struct
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import PushSubscription, User
from speis.households.routes import Me, build_me
from speis.households.service import lock_member_household
from speis.notifications.nudges import is_paused

# A reminder is for today's shop, so it is at most a day away.
MAX_AHEAD = timedelta(hours=24)


class CheckReminder(Struct, frozen=True):
    """When to remind: `at`, an instant with its offset within the next 24 hours, or
    `next_reminder` for the caller's next daily reminder time. Exactly one of them."""

    at: datetime | None = None
    next_reminder: bool = False


def preferences(user_id: UUID) -> str:
    """Booking and muting serialize on this, so a mute cannot miss a booking in progress."""
    return f"preferences:{user_id}"


def next_reminder_time(times: Sequence[time], now_local: datetime) -> datetime:
    """The person's next daily reminder time after `now_local`, in the same zone."""
    days = (now_local.date(), now_local.date() + timedelta(days=1))
    return min(
        slot
        for day in days
        for clock in times
        if (slot := datetime.combine(day, clock, now_local.tzinfo)) > now_local
    )


async def book(
    db: AsyncSession, user_id: UUID, household_id: UUID, data: CheckReminder, now: datetime
) -> None:
    household, membership = await lock_member_household(
        db, household_id, user_id, resource=preferences(user_id)
    )
    # Read after the lock, so a mute or pause that committed first counts.
    user = await db.get_one(User, user_id, populate_existing=True)
    local = now.astimezone(ZoneInfo(household.timezone))
    if (data.at is None) == (not data.next_reminder):
        raise ClientException("check_reminder_time")
    if not membership.notify_check:
        raise ClientException("check_reminder_muted", status_code=409)
    if is_paused(user.reminders_paused_until, local.date()):
        raise ClientException("check_reminder_paused", status_code=409)
    if not await db.scalar(select(exists().where(PushSubscription.user_id == user.id))):
        raise ClientException("check_reminder_no_phone")
    at = data.at
    if at is None:
        at = next_reminder_time(user.digest_times, local)
    elif at.tzinfo is None or not now < at <= now + MAX_AHEAD:
        raise ClientException("check_reminder_time")
    membership.check_remind_at = at
    await db.flush()


async def cancel(db: AsyncSession, user_id: UUID, household_id: UUID) -> None:
    _, membership = await lock_member_household(
        db, household_id, user_id, resource=preferences(user_id)
    )
    membership.check_remind_at = None
    await db.flush()


class CheckReminderController(Controller):
    """The caller's fridge check reminder in this household. Each needs the network."""

    path = "/check-reminder"

    @post("", status_code=200)
    async def book(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[CheckReminder],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Me:
        """Sets the one time to remind the caller of a fridge check, replacing an earlier one.
        The push goes out within a quarter hour after it, and not at all once nothing is left to
        check. 400 `check_reminder_time` for a time that is past or more than a day away, 400
        `check_reminder_no_phone` while no browser receives the caller's pushes, 409
        `check_reminder_muted` or `check_reminder_paused` while they get no fridge checks."""
        now = datetime.now().astimezone()
        await book(db_session, request.user.id, household_id, data, now)
        return await build_me(db_session, request.user)

    @delete("", status_code=200)
    async def cancel(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Me:
        """Takes the reminder back. Nothing set is nothing to cancel."""
        await cancel(db_session, request.user.id, household_id)
        return await build_me(db_session, request.user)
