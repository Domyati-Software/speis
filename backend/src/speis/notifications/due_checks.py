"""Sends the check a person booked before their next shop, or drops it when it must stay quiet."""

import logging
from datetime import datetime
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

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
from speis.notifications.digest import due_slots
from speis.notifications.nudges import QUIET, WINDOW, is_paused, move, wants_check, window
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users
from speis.notifications.reminders import digests
from speis.notifications.text import FirstCheckDue

logger = logging.getLogger(__name__)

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
    if not wants_check(user, membership):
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
    if await digests(db, membership, user, zone, slots, now):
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


async def send_due_checks(sessionmaker: Sessions, now: datetime, push: PushSender) -> int:
    """Sends every booked check whose window is open, and drops those that must stay quiet.
    Each phone gets the push only until the window closes, and none once it has; the badge stays
    as it is."""
    async with sessionmaker() as db:
        due = await _checks_due(db, now)
    sent = 0
    for nudge_id in due:
        async with sessionmaker() as db, db.begin():
            check = await _claim_due_check(db, nudge_id, now)
        if check is None:
            continue
        url = check_url(check.household_id, check.nudge_id)
        tag = f"check:{check.household_id}"
        message = message_push(check.message, url, tag, deadline=check.closes)
        await push_to_users(sessionmaker, [check.user_id], message, push)
        sent += 1
    return sent
