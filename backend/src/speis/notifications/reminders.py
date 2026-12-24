"""Household reminders at each member's chosen times."""

from datetime import date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from msgspec import Struct
from sqlalchemy import and_, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    EventRow,
    Food,
    FoodHabit,
    Household,
    Location,
    LotRow,
    Membership,
    PushSubscription,
    User,
    pack_size,
    stock_minimum,
)
from speis.foods.predict import cadence_days, opened_days, resolve, shelf_life_layers
from speis.notifications.digest import (
    Check,
    Digest,
    DigestLot,
    Expiring,
    FrozenLong,
    due_slots,
    says_check,
    slot_messages,
)
from speis.notifications.nudges import is_paused
from speis.notifications.push import PushSender, Sessions, message_push, push_to_users


class _Nudges(Struct, frozen=True):
    unsure: date | None
    frozen: date | None

    def after(self, message: Digest, day: date) -> "_Nudges":
        if says_check(message):
            return _Nudges(day, self.frozen)
        if isinstance(message, FrozenLong):
            return _Nudges(self.unsure, day)
        return self


def slot_tag(household_id: UUID, slot: datetime) -> str:
    """One notification per reminder time: a later push for the slot replaces the first."""
    return f"digest:{household_id}:{slot.isoformat(timespec='minutes')}"


def reminder_tag(message: Digest, household_id: UUID, slot: datetime, *, split: bool) -> str:
    """Tag for a scheduled reminder. When expiry and check go out separately in the same slot,
    each gets its own tag so the phone keeps both visible."""
    if not split:
        return slot_tag(household_id, slot)
    match message:
        case Expiring():
            return f"reminder:{household_id}"
        case Check():
            return f"check:{household_id}"
        case FrozenLong():
            return slot_tag(household_id, slot)


def reminder_url(message: Digest, household_id: UUID) -> str:
    match message:
        case Expiring():
            return f"/h/{household_id}"
        case Check():
            return f"/h/{household_id}/check?unsure=true"
        case FrozenLong(location_id=location_id):
            return f"/h/{household_id}/inventory?place={location_id}"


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
            Membership.reminders_enabled(),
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
) -> list[tuple[datetime, Digest, str]]:
    row = (
        await db.execute(
            select(Membership, User, Household.timezone)
            .join(User, User.id == Membership.user_id)
            .join(Household, Household.id == Membership.household_id)
            .where(
                Membership.user_id == user_id,
                Membership.household_id == household_id,
                Membership.reminders_enabled(),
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
    messages = await digests(db, membership, user, zone, slots, now)
    nudges = _Nudges(membership.unsure_nudged_on, membership.frozen_nudged_on)
    for slot, message, _ in messages:
        membership.last_digest_slot = slot
        nudges = nudges.after(message, slot.date())
    membership.unsure_nudged_on = nudges.unsure
    membership.frozen_nudged_on = nudges.frozen
    return messages


async def household_lots(
    db: AsyncSession, membership: Membership, user: User, zone: ZoneInfo
) -> list[DigestLot]:
    """The household's lots as a reminder to `user` sees them, by the food's name."""
    food_name = Food.name_de if user.locale == "de" else Food.name_en
    rows = await db.execute(
        select(LotRow, Food, Location, FoodHabit)
        .join(Food, Food.id == LotRow.food_id)
        .join(Location, Location.id == LotRow.location_id)
        .outerjoin(
            FoodHabit,
            and_(
                FoodHabit.food_id == LotRow.food_id,
                FoodHabit.household_id == LotRow.household_id,
            ),
        )
        .where(LotRow.household_id == membership.household_id)
        .order_by(food_name)
    )
    lots: list[DigestLot] = []
    for lot_row, food, location, habit in rows:
        prediction = resolve(shelf_life_layers(food, habit, location))
        p_size = pack_size(food, habit)
        counted = (food.key is None and food.category == "leftovers") or p_size is not None
        lots.append(
            DigestLot(
                name=food.name_de if user.locale == "de" else food.name_en,
                expires_on=lot_row.expires_on,
                date_kind=lot_row.date_kind,
                confirmed_on=lot_row.last_confirmed_at.astimezone(zone).date(),
                food_id=str(lot_row.food_id),
                location_kind=location.kind,
                level=lot_row.level,
                units=lot_row.units,
                counted=counted,
                estimated=lot_row.estimated,
                opened_on=lot_row.opened_on,
                opened_days=opened_days(food, habit),
                needs_review=lot_row.needs_review,
                needs_variant=food.needs_variant,
                variant=lot_row.variant,
                added_on=lot_row.added_at.astimezone(zone).date(),
                predicted_days=prediction.days if prediction is not None else None,
                cadence_days=cadence_days(habit.recent_add_days) if habit is not None else None,
                pack_size=p_size,
                variant_pack_sizes=habit.variant_pack_sizes if habit is not None else {},
                min_quantity=stock_minimum(food, habit),
                location_id=str(lot_row.location_id),
                frozen_on=lot_row.frozen_on,
            )
        )
    return lots


async def digests(
    db: AsyncSession,
    membership: Membership,
    user: User,
    zone: ZoneInfo,
    slots: list[datetime],
    now: datetime,
) -> list[tuple[datetime, Digest, str]]:
    """What each slot's reminder says, leaving out slots with nothing to say."""
    lots = await household_lots(db, membership, user, zone)
    last_confirm = await db.scalar(
        select(func.max(EventRow.occurred_at)).where(
            EventRow.household_id == membership.household_id,
            EventRow.kind == "confirm",
            EventRow.units > 0,
            EventRow.occurred_at <= now,
            EventRow.undone_by.is_(None),
        )
    )
    household_checked_on = (
        last_confirm.astimezone(zone).date() if last_confirm is not None else None
    )
    messages: list[tuple[datetime, Digest, str]] = []
    nudges = _Nudges(membership.unsure_nudged_on, membership.frozen_nudged_on)
    check_every = timedelta(days=membership.check_every_days)
    for slot in slots:
        batch = slot_messages(
            lots,
            slot.date(),
            nudges.unsure,
            household_checked_on,
            include_expiry=membership.reminds_of_expiry(user),
            include_check=membership.notify_check,
            include_freezer=membership.notify_freezer,
            warning_days=membership.expiry_warning_days,
            check_every=check_every,
            combine_check_with_expiry=membership.combine_check_with_expiry,
            freezer_after_months=membership.freezer_after_months,
            freezer_every_days=membership.freezer_every_days,
            frozen_nudged_on=nudges.frozen,
        )
        split = len(batch) > 1
        for message in batch:
            nudges = nudges.after(message, slot.date())
            tag = reminder_tag(message, membership.household_id, slot, split=split)
            messages.append((slot, message, tag))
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
        for _slot, message, tag in messages:
            url = reminder_url(message, household_id)
            await push_to_users(sessionmaker, [user_id], message_push(message, url, tag), push)
            sent += 1
    return sent
