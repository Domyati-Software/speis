"""Household reminders at each member's chosen times."""

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import anyio
from litestar import Litestar
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, Household, LotRow, Membership, PushSubscription, User
from speis.notifications.digest import Digest, DigestLot, Expiring, Unsure, digest, due_slots
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users

logger = logging.getLogger(__name__)

CHECK_SECONDS = 15 * 60


def reminder_url(message: Digest, household_id: UUID) -> str:
    match message:
        case Expiring():
            return f"/h/{household_id}"
        case Unsure():
            return f"/h/{household_id}/check?unsure=true"


async def _memberships_due_for_reminders(
    db: AsyncSession, now: datetime
) -> list[tuple[UUID, UUID]]:
    rows = await db.execute(
        select(
            Membership.user_id,
            Membership.household_id,
            Membership.last_digest_slot,
            Household.timezone,
            User.digest_times,
        )
        .join(Household, Household.id == Membership.household_id)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.expiry_reminders_enabled(),
            exists().where(PushSubscription.user_id == Membership.user_id),
        )
    )
    return [
        (user_id, household_id)
        for user_id, household_id, last_slot, timezone, times in rows
        if due_slots(now.astimezone(ZoneInfo(timezone)), times, last_slot)
    ]


async def _claim_due_reminders(
    db: AsyncSession, user_id: UUID, household_id: UUID, now: datetime
) -> list[tuple[datetime, Digest]]:
    row = (
        await db.execute(
            select(Membership, User, Household.timezone)
            .join(User, User.id == Membership.user_id)
            .join(Household, Household.id == Membership.household_id)
            .where(
                Membership.user_id == user_id,
                Membership.household_id == household_id,
                Membership.expiry_reminders_enabled(),
            )
            .with_for_update(of=Membership, skip_locked=True, key_share=True)
        )
    ).one_or_none()
    if row is None:
        return []
    membership, user, timezone = row
    zone = ZoneInfo(timezone)
    slots = due_slots(now.astimezone(zone), user.digest_times, membership.last_digest_slot)
    if not slots:
        return []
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
    messages = []
    for slot in slots:
        message = digest(lots, slot.date(), membership.unsure_nudged_on)
        if message is None:
            continue
        membership.last_digest_slot = slot
        if isinstance(message, Unsure):
            membership.unsure_nudged_on = slot.date()
        messages.append((slot, message))
    return messages


async def send_due_reminders(sessionmaker: Sessions, now: datetime, push: PushSender) -> int:
    """Sends every reminder due at `now` and answers how many. Each slot is marked sent before the
    push goes out, so a crash in between loses a reminder and never sends one twice. A slot with
    nothing to say stays unmarked, so a later check in the window can still send."""
    async with sessionmaker() as db:
        due = await _memberships_due_for_reminders(db, now)
    sent = 0
    for user_id, household_id in due:
        async with sessionmaker() as db, db.begin():
            messages = await _claim_due_reminders(db, user_id, household_id, now)
        for slot, message in messages:
            url = reminder_url(message, household_id)
            tag = f"digest:{household_id}:{slot.isoformat(timespec='minutes')}"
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
