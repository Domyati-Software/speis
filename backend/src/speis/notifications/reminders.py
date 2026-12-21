"""Household reminders at each member's chosen times."""

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime, timedelta
from time import monotonic
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import anyio
from litestar import Litestar
from msgspec import Struct
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    EventRow,
    Food,
    Household,
    LotRow,
    Membership,
    Nudge,
    PushSubscription,
    User,
)
from speis.notifications.digest import Digest, DigestLot, Expiring, Unsure, digest, due_slots
from speis.notifications.nudges import QUIET, WINDOW, is_paused, move, reminds_of_expiry, window
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users
from speis.notifications.text import FirstCheckDue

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
            User.reminders_paused_until,
        )
        .join(Household, Household.id == Membership.household_id)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.expiry_reminders_enabled(),
            exists().where(PushSubscription.user_id == Membership.user_id),
        )
    )
    due = []
    for user_id, household_id, last_slot, timezone, times, paused_until in rows:
        local = now.astimezone(ZoneInfo(timezone))
        if not is_paused(paused_until, local.date()) and due_slots(local, times, last_slot):
            due.append((user_id, household_id))
    return due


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
    local = now.astimezone(zone)
    slots = due_slots(local, user.digest_times, membership.last_digest_slot)
    if not slots or is_paused(user.reminders_paused_until, local.date()):
        return []
    messages = await _digests(db, membership, user, zone, slots)
    for slot, message in messages:
        membership.last_digest_slot = slot
        if isinstance(message, Unsure):
            membership.unsure_nudged_on = slot.date()
    return messages


async def _digests(
    db: AsyncSession,
    membership: Membership,
    user: User,
    zone: ZoneInfo,
    slots: list[datetime],
) -> list[tuple[datetime, Digest]]:
    """What each slot's reminder says, leaving out slots with nothing to say."""
    food_name = Food.name_de if user.locale == "de" else Food.name_en
    rows = await db.execute(
        select(food_name, LotRow.expires_on, LotRow.date_kind, LotRow.last_confirmed_at)
        .join(Food, Food.id == LotRow.food_id)
        .where(LotRow.household_id == membership.household_id)
        .order_by(food_name)
    )
    lots = [
        DigestLot(name, expires_on, date_kind, confirmed_at.astimezone(zone).date())
        for name, expires_on, date_kind, confirmed_at in rows
    ]
    messages = []
    unsure_nudged_on = membership.unsure_nudged_on
    for slot in slots:
        message = digest(lots, slot.date(), unsure_nudged_on)
        if message is None:
            continue
        if isinstance(message, Unsure):
            unsure_nudged_on = slot.date()
        messages.append((slot, message))
    return messages


DropReason = Literal[
    "missed",
    "left",
    "paused",
    "muted",
    "no_phone",
    "time_changed",
    "digest",
    "household_active",
    "lot_gone",
    "lot_changed",
]


Clock = Callable[[], datetime]


def running_from(now: datetime) -> Clock:
    """A clock that starts at `now` and runs on, so a slow pass still knows the time."""
    start = monotonic()
    return lambda: now + timedelta(seconds=monotonic() - start)


class DueCheck(Struct, frozen=True):
    """A check claimed for sending: the push goes out after the claim commits, until `closes`."""

    nudge_id: UUID
    user_id: UUID
    household_id: UUID
    message: FirstCheckDue
    closes: datetime


async def _checks_due(db: AsyncSession, now: datetime) -> list[UUID]:
    """Booked checks whose window opened, including those it already closed on."""
    rows = await db.execute(
        select(Nudge.id, Nudge.due_slot, Household.timezone)
        .join(Household, Household.id == Nudge.household_id)
        .where(Nudge.state == "booked")
    )
    return [
        nudge_id
        for nudge_id, slot, timezone in rows
        if window(slot, now.astimezone(ZoneInfo(timezone))) != "early"
    ]


async def _claim_slot(
    db: AsyncSession, nudge: Nudge, now: datetime, zone: ZoneInfo
) -> DropReason | None:
    """Claims the check's slot for it, or answers why the check must not go out. Decided under
    the membership lock the ordinary reminder takes too, so the two never share a slot."""
    local = now.astimezone(zone)
    if window(nudge.due_slot, local) == "missed":
        return "missed"
    row = (
        await db.execute(
            select(Membership, User)
            .join(User, User.id == Membership.user_id)
            .where(
                Membership.user_id == nudge.user_id,
                Membership.household_id == nudge.household_id,
            )
            .with_for_update(of=Membership, key_share=True)
        )
    ).one_or_none()
    if row is None:
        return "left"
    membership, user = row
    if is_paused(user.reminders_paused_until, local.date()):
        return "paused"
    if not reminds_of_expiry(user, membership):
        return "muted"
    if not await db.scalar(select(exists().where(PushSubscription.user_id == user.id))):
        return "no_phone"
    if nudge.due_slot.time() not in user.digest_times:
        return "time_changed"
    # The ordinary reminder wins a slot both would use: one that went out at or after the check's
    # slot, or one due now with something to say.
    last = membership.last_digest_slot
    if last is not None and last >= nudge.due_slot:
        return "digest"
    slots = due_slots(local, user.digest_times, last)
    if await _digests(db, membership, user, zone, slots):
        return "digest"
    household = EventRow.household_id == nudge.household_id
    if await db.scalar(select(exists().where(household, EventRow.occurred_at > now - QUIET))):
        return "household_active"
    shopped = await db.scalar(
        select(Household.last_trip_at).where(Household.id == nudge.household_id)
    )
    if shopped is not None and shopped > now - QUIET:
        return "household_active"
    lot = await db.scalar(
        select(
            exists().where(
                LotRow.household_id == nudge.household_id,
                LotRow.food_id == nudge.food_id,
                LotRow.location_id == nudge.location_id,
                LotRow.expires_on.is_not_distinct_from(nudge.expires_on),
                LotRow.variant.is_not_distinct_from(nudge.variant),
            )
        )
    )
    if not lot:
        return "lot_gone"
    changed = exists().where(
        household, EventRow.food_id == nudge.food_id, EventRow.recorded_at > nudge.booked_at
    )
    if await db.scalar(select(changed)):
        return "lot_changed"
    # The check's push covers its slot, so a reminder that later finds something to say for it
    # does not follow. A later empty slot stays open for its own reminder.
    membership.last_digest_slot = nudge.due_slot
    return None


async def _claim_due_check(db: AsyncSession, nudge_id: UUID, now: datetime) -> DueCheck | None:
    """Marks a due check sent, or dropped for good when it must not go out. Either way it is
    never sent again: a crash after the commit loses the push instead of sending it twice."""
    row = (
        await db.execute(
            select(Nudge, Household.timezone)
            .join(Household, Household.id == Nudge.household_id)
            .where(Nudge.id == nudge_id, Nudge.state == "booked")
            .with_for_update(of=Nudge, skip_locked=True)
        )
    ).one_or_none()
    if row is None:
        return None
    nudge, timezone = row
    zone = ZoneInfo(timezone)
    if window(nudge.due_slot, now.astimezone(zone)) == "early":
        return None
    reason = await _claim_slot(db, nudge, now, zone)
    if reason is not None:
        move(nudge, "dropped", now)
        logger.info("Dropped a first check (%s)", reason)
        return None
    move(nudge, "sent", now)
    locale = await db.scalar(select(User.locale).where(User.id == nudge.user_id))
    name = Food.name_de if locale == "de" else Food.name_en
    food = await db.scalar(select(name).where(Food.id == nudge.food_id))
    assert food is not None, "a lot that is still there has its food"
    closes = (nudge.due_slot + WINDOW).replace(tzinfo=zone)
    return DueCheck(nudge.id, nudge.user_id, nudge.household_id, FirstCheckDue(food), closes)


def check_url(household_id: UUID, nudge_id: UUID) -> str:
    return f"/h/{household_id}/check-one?nudge={nudge_id}"


async def send_due_checks(sessionmaker: Sessions, clock: Clock, push: PushSender) -> int:
    """Sends every booked check whose window is open, and drops those that must stay quiet.
    Each phone gets the push only until the window closes, and none once it has; the badge stays
    as it is."""
    async with sessionmaker() as db:
        due = await _checks_due(db, clock())
    sent = 0
    for nudge_id in due:
        async with sessionmaker() as db, db.begin():
            check = await _claim_due_check(db, nudge_id, clock())
        if check is None:
            continue
        url = check_url(check.household_id, check.nudge_id)
        tag = f"check:{check.household_id}"
        message = message_push(check.message, url, tag, deadline=check.closes)

        def remaining(closes: datetime = check.closes) -> int:
            return int((closes - clock()).total_seconds())

        await push_to_users(sessionmaker, [check.user_id], message, push, remaining)
        sent += 1
    return sent


async def send_due_reminders(
    sessionmaker: Sessions, now: datetime, push: PushSender, clock: Clock | None = None
) -> int:
    """Sends every reminder due at `now` and answers how many. Each slot is marked sent before the
    push goes out, so a crash in between loses a reminder and never sends one twice. A slot with
    nothing to say stays unmarked, so a later check in the window can still send. `clock` tells
    the time as the pass goes on; it runs on from `now` by default."""
    clock = clock or running_from(now)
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
    return sent + await send_due_checks(sessionmaker, clock, push)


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
