"""Sends the fridge check reminder a member asked for after a shop, or drops it when it has
nothing left to say."""

import logging
from datetime import datetime
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from msgspec import Struct
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Household, Membership, PushSubscription, User
from speis.notifications.digest import WINDOW, Check, due_slots, expiring, requested_check
from speis.notifications.nudges import is_paused
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users
from speis.notifications.reminders import household_lots, slot_tag
from speis.notifications.text import CheckWithExpiry

logger = logging.getLogger(__name__)

DropReason = Literal["missed", "muted", "paused", "no_phone", "checked"]


class RequestedCheck(Struct, frozen=True):
    """A reminder claimed for sending: the push goes out after the claim commits."""

    user_id: UUID
    household_id: UUID
    message: Check | CheckWithExpiry
    tag: str


async def _requested(db: AsyncSession, now: datetime) -> list[tuple[UUID, UUID]]:
    rows = await db.execute(
        select(Membership.user_id, Membership.household_id).where(Membership.check_remind_at <= now)
    )
    return [(user_id, household_id) for user_id, household_id in rows]


async def _claim(
    db: AsyncSession, user_id: UUID, household_id: UUID, now: datetime
) -> RequestedCheck | DropReason | None:
    """Clears a due reminder and answers what to send, or why it stays quiet. Either way it is
    never sent again: a crash after the commit loses the push instead of sending it twice.
    Decided under the membership lock the ordinary reminder takes too, so a reminder due at the
    same time is said in the same push and not in one of its own."""
    row = (
        await db.execute(
            select(Membership, User, Household.timezone)
            .join(User, User.id == Membership.user_id)
            .join(Household, Household.id == Membership.household_id)
            .where(
                Membership.user_id == user_id,
                Membership.household_id == household_id,
                Membership.check_remind_at <= now,
            )
            .with_for_update(of=Membership, skip_locked=True, key_share=True)
        )
    ).one_or_none()
    if row is None:
        return None
    membership, user, timezone = row
    asked_for = membership.check_remind_at
    assert asked_for is not None
    membership.check_remind_at = None
    zone = ZoneInfo(timezone)
    local = now.astimezone(zone)
    if now - asked_for >= WINDOW:
        return "missed"
    if not membership.notify_check:
        return "muted"
    if is_paused(user.reminders_paused_until, local.date()):
        return "paused"
    if not await db.scalar(select(exists().where(PushSubscription.user_id == user.id))):
        return "no_phone"
    lots = await household_lots(db, membership.household_id, user.locale, zone)
    check = requested_check(lots, local.date())
    if check is None:
        return "checked"
    # A fridge check went out: the weekly one waits its week again.
    membership.unsure_nudged_on = local.date()
    due_expiring = (
        [
            (slot, message)
            for slot in due_slots(local, user.digest_times, membership.last_digest_slot)
            if (message := expiring(lots, slot.date())) is not None
        ]
        if membership.reminds_of_expiry(user)
        else []
    )
    if not due_expiring:
        return RequestedCheck(user_id, household_id, check, f"check:{household_id}")
    # This push covers the reminder time, so the ordinary reminder does not follow it.
    slot, expiry = due_expiring[-1]
    membership.last_digest_slot = slot
    return RequestedCheck(
        user_id, household_id, CheckWithExpiry(check, expiry), slot_tag(household_id, slot)
    )


def requested_check_url(household_id: UUID) -> str:
    return f"/h/{household_id}/check"


async def send_requested_checks(sessionmaker: Sessions, now: datetime, push: PushSender) -> int:
    """Sends every fridge check reminder due at `now` and answers how many. A reminder whose
    fridge someone has looked at since, or that is more than three hours late, is dropped."""
    async with sessionmaker() as db:
        due = await _requested(db, now)
    sent = 0
    for user_id, household_id in due:
        async with sessionmaker() as db, db.begin():
            claimed = await _claim(db, user_id, household_id, now)
        if claimed is None:
            continue
        if not isinstance(claimed, RequestedCheck):
            logger.info("Dropped a requested fridge check (%s)", claimed)
            continue
        url = requested_check_url(claimed.household_id)
        await push_to_users(
            sessionmaker, [claimed.user_id], message_push(claimed.message, url, claimed.tag), push
        )
        sent += 1
    return sent
