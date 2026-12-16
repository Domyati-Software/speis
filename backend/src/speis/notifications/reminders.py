"""The daily reminder: once a day per household, at each person's time, when there is something
to say."""

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import anyio
from litestar import Litestar
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, Household, LotRow, Membership, PushSubscription, User
from speis.notifications.digest import Digest, DigestLot, Expiring, Unsure, digest, due_slot
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users

logger = logging.getLogger(__name__)

CHECK_SECONDS = 15 * 60


def reminder_url(message: Digest, household_id: UUID) -> str:
    match message:
        case Expiring():
            return f"/h/{household_id}"
        case Unsure():
            return f"/h/{household_id}/check?unsure=true"


async def _due(db: AsyncSession, now: datetime) -> list[tuple[UUID, UUID, date]]:
    """Each membership whose reminder is due now and not yet sent, with the day it is for."""
    rows = await db.execute(
        select(
            Membership.user_id,
            Membership.household_id,
            Membership.digest_sent_on,
            Household.timezone,
            User.digest_time,
        )
        .join(Household, Household.id == Membership.household_id)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.notify_expiry,
            exists().where(PushSubscription.user_id == Membership.user_id),
        )
    )
    due = []
    for user_id, household_id, sent_on, timezone, digest_time in rows:
        slot = due_slot(now.astimezone(ZoneInfo(timezone)), digest_time)
        if slot is not None and (sent_on is None or sent_on < slot):
            due.append((user_id, household_id, slot))
    return due


async def _decide(db: AsyncSession, user_id: UUID, household_id: UUID, slot: date) -> Digest | None:
    """Claims the day's reminder for a membership and says what it is, or None when another
    worker holds it, it was sent, or there is nothing to say."""
    membership = await db.scalar(
        select(Membership)
        .where(Membership.user_id == user_id, Membership.household_id == household_id)
        .with_for_update(skip_locked=True)
    )
    if (
        membership is None
        or not membership.notify_expiry
        or (membership.digest_sent_on is not None and membership.digest_sent_on >= slot)
    ):
        return None
    user = await db.get_one(User, user_id)
    zone = ZoneInfo((await db.get_one(Household, household_id)).timezone)
    food_name = Food.name_de if user.locale == "de" else Food.name_en
    rows = await db.execute(
        select(food_name, LotRow.expires_on, LotRow.date_kind, LotRow.last_confirmed_at)
        .join(Food, Food.id == LotRow.food_id)
        .where(LotRow.household_id == household_id)
        .order_by(food_name)
    )
    lots = [
        DigestLot(name, expires_on, date_kind, confirmed_at.astimezone(zone).date())
        for name, expires_on, date_kind, confirmed_at in rows
    ]
    message = digest(lots, slot, membership.unsure_nudged_on)
    if message is None:
        return None
    membership.digest_sent_on = slot
    if isinstance(message, Unsure):
        membership.unsure_nudged_on = slot
    return message


async def send_due_reminders(sessionmaker: Sessions, now: datetime, push: PushSender) -> int:
    """Sends every reminder due at `now` and answers how many. The day is marked sent before the
    push goes out, so a crash in between loses a reminder and never sends one twice. A day with
    nothing to say stays unmarked, so a later check in the window can still send."""
    async with sessionmaker() as db:
        due = await _due(db, now)
    sent = 0
    for user_id, household_id, slot in due:
        async with sessionmaker() as db, db.begin():
            message = await _decide(db, user_id, household_id, slot)
        if message is None:
            continue
        url, tag = reminder_url(message, household_id), f"digest:{household_id}"
        await push_to_users(sessionmaker, [user_id], message_push(message, url, tag), push)
        sent += 1
    return sent


def send_reminders_every_quarter_hour(
    sessionmaker: Sessions, push: PushSender
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Runs send_due_reminders every CHECK_SECONDS while the app runs, the first time after one
    wait, so an app that starts and stops at once sends nothing. Every worker runs it, and the
    row lock lets one of them send each reminder. A failed run waits for the next."""

    async def run() -> None:
        while True:
            await anyio.sleep(CHECK_SECONDS)
            try:
                await send_due_reminders(sessionmaker, datetime.now().astimezone(), push)
            except Exception as error:
                logger.error("Sending the daily reminders failed (%s)", type(error).__name__)

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run)
            yield
            tasks.cancel_scope.cancel()

    return lifespan
