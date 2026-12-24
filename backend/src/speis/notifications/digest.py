"""What the daily reminder says, decided from a household's lots alone."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal

from msgspec import Struct, structs

from speis.domain import DateKind, Level, LocationKind
from speis.stock.drift import (
    DriftEntry,
    DriftFood,
    DriftLot,
    assess_stock,
    replaced_by,
    smart_queue,
)

# Legacy fallback threshold retained for MCP stock search.
UNSURE_AFTER = timedelta(days=21)
MIN_UNSURE = 3
UNSURE_EVERY = timedelta(days=7)
HOUSEHOLD_CHECK_COOLDOWN = timedelta(days=2)
WINDOW = timedelta(hours=3)
# Frozen food keeps for months, so the reminder leaves it alone for three and then asks rarely.
FROZEN_LONG_AFTER = timedelta(days=90)
FROZEN_LONG_EVERY = timedelta(days=30)


class DigestLot(Struct, frozen=True):
    # The food's name in the recipient's language.
    name: str
    expires_on: date | None
    date_kind: DateKind
    # The household-local day of the lot's last confirmation.
    confirmed_on: date
    food_id: str = ""
    location_kind: LocationKind = "fridge"
    level: Level = "full"
    units: int = 1
    counted: bool = False
    estimated: bool = False
    opened_on: date | None = None
    opened_days: int | None = None
    needs_review: bool = False
    needs_variant: bool = False
    variant: str | None = None
    added_on: date | None = None
    predicted_days: int | None = None
    cadence_days: int | None = None
    pack_size: int | None = None
    variant_pack_sizes: Mapping[str, int] = {}
    min_quantity: int = 0
    location_id: str = ""
    # The day the lot went into a freezer, and None anywhere else.
    frozen_on: date | None = None


# Where a lot stands on the three days the reminder names it: two days before its date, while a
# meal can still be planned around it, the date itself, and the day after. The day before is
# silent, so a lot is named three times and not four. Earlier and later days are silent too, so
# the reminder for a lot ends; an older overdue lot is left to the in-app ExpiredPrompt.
Due = Literal["yesterday", "today", "in_two_days"]
_DUE_IN_DAYS: dict[int, Due] = {-1: "yesterday", 0: "today", 2: "in_two_days"}


def due(expires_on: date | None, today: date) -> Due | None:
    """When a lot's date is or was, if the reminder names the lot today."""
    if expires_on is None:
        return None
    return _DUE_IN_DAYS.get((expires_on - today).days)


class Expiring(Struct, frozen=True, tag=True):
    """Lots the reminder names today. `first` is the most urgent, `first_due` its day and
    `first_kind` the kind of its date."""

    count: int
    first: str
    first_due: Due
    first_kind: DateKind
    also: str | None = None
    """The lot most in doubt, when the weekly fridge check is due too. It then rides along in
    this reminder and has no push of its own."""


class Check(Struct, frozen=True, tag=True):
    """Unsure lots worth a quick fridge check. `first` is the highest-drift lot."""

    count: int
    first: str


class FrozenLong(Struct, frozen=True, tag=True):
    """Foods that have been in a freezer for over three months. `first` is the longest frozen,
    `months` how long, and `location_id` the freezer it is in."""

    count: int
    first: str
    months: int
    location_id: str


Digest = Expiring | Check | FrozenLong


def _urgency(lot: DigestLot) -> tuple[bool, date | None]:
    return lot.date_kind != "use_by", lot.expires_on


def _expiring(lots: Sequence[DigestLot], today: date) -> Expiring | None:
    named: list[tuple[Due, DigestLot]] = [
        (when, lot) for lot in lots if (when := due(lot.expires_on, today)) is not None
    ]
    if not named:
        return None
    first_due, first = min(named, key=lambda pair: _urgency(pair[1]))
    return Expiring(len(named), first.name, first_due, first.date_kind)


def assessed(lots: Sequence[DigestLot], today: date) -> list[tuple[DigestLot, DriftEntry]]:
    """Each lot with how far its stock may have drifted from what Speis shows."""
    drift_lots: list[DriftLot] = []
    foods_by_id: dict[str, DriftFood] = {}
    for index, lot in enumerate(lots):
        food_id = lot.food_id or lot.name
        drift_lots.append(
            DriftLot(
                id=str(index),
                food_id=food_id,
                location_kind=lot.location_kind,
                confirmed_on=lot.confirmed_on,
                added_on=lot.added_on or lot.confirmed_on,
                level=lot.level,
                units=lot.units,
                counted=lot.counted,
                expires_on=lot.expires_on,
                estimated=lot.estimated,
                opened_on=lot.opened_on,
                opened_days=lot.opened_days,
                needs_review=lot.needs_review,
                needs_variant=lot.needs_variant,
                variant=lot.variant,
                predicted_days=lot.predicted_days,
            )
        )
        if food_id not in foods_by_id:
            foods_by_id[food_id] = DriftFood(
                id=food_id,
                cadence_days=lot.cadence_days,
                pack_size=lot.pack_size,
                variant_pack_sizes=lot.variant_pack_sizes,
                min_quantity=lot.min_quantity,
            )
    return list(zip(lots, assess_stock(drift_lots, foods_by_id, today), strict=True))


_EMPTIEST_FIRST: dict[Level, int] = {"low": 0, "half": 1, "full": 2}


def replaced_lot(
    lots: Sequence[DigestLot], bought: Sequence[tuple[str, str | None]], today: date
) -> DigestLot | None:
    """The older lot to ask about after purchases nobody unpacked by hand. `bought` holds each
    purchase's food id and variant. The first purchase that probably replaced a lot decides, and
    of its lots the one likeliest gone: opened before sealed, then the emptiest, then the oldest.
    The app asks about the same lot first."""
    pairs = assessed(lots, today)
    for food_id, variant in bought:
        old = [
            lot
            for lot, entry in pairs
            if lot.food_id == food_id and replaced_by(entry, variant, today)
        ]
        if old:
            return min(
                old,
                key=lambda lot: (
                    lot.opened_on is None,
                    _EMPTIEST_FIRST[lot.level],
                    lot.added_on or lot.confirmed_on,
                    lot.name,
                ),
            )
    return None


def requested_check(lots: Sequence[DigestLot], today: date) -> Check | None:
    """The fridge check a member asked to be reminded of: what the check on their phone would ask
    about now. None once nothing is in real doubt, such as after someone looked."""
    pairs = assessed(lots, today)
    by_entry = {entry.lot.id: lot for lot, entry in pairs}
    queue = smart_queue([entry for _, entry in pairs], today)
    if not any(entry.assessment.drift >= 1.0 for entry in queue):
        return None
    asked = [by_entry[entry.lot.id] for entry in queue]
    # A lot the expiry warning names today is asked about there, so another one is named here.
    first = next((lot for lot in asked if due(lot.expires_on, today) is None), asked[0])
    return Check(count=len(queue), first=first.name)


def _frozen_long(lots: Sequence[DigestLot], today: date) -> FrozenLong | None:
    old = [
        (lot.frozen_on, lot)
        for lot in lots
        if lot.frozen_on is not None and today - lot.frozen_on > FROZEN_LONG_AFTER
    ]
    if not old:
        return None
    since, first = min(old, key=lambda pair: (pair[0], pair[1].name))
    foods = {lot.food_id or lot.name for _, lot in old}
    return FrozenLong(len(foods), first.name, (today - since).days // 30, first.location_id)


def digest(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    frozen_nudged_on: date | None = None,
) -> Digest | None:
    """What to say today, or None for a day with nothing to say. Expiring lots come first, and
    a fridge check that is due the same day rides along with them. A look at old stock comes at
    most once a week: the fridge check, or at most once a month what has been in the freezer
    for long."""
    expiring = _expiring(lots, today) if include_expiry else None
    old_stock_due = include_check and not _looked_lately(
        today, unsure_nudged_on, frozen_nudged_on, household_checked_on
    )
    unsure = _unsure(lots, today) if old_stock_due else []
    if expiring is not None:
        # The lots the warning names are asked about already.
        also = next((lot.name for lot in unsure if due(lot.expires_on, today) is None), None)
        return structs.replace(expiring, also=also)
    if unsure:
        return Check(count=len(unsure), first=unsure[0].name)
    if not old_stock_due:
        return None
    if frozen_nudged_on is not None and today - frozen_nudged_on < FROZEN_LONG_EVERY:
        return None
    return _frozen_long(lots, today)


def says_check(message: Digest) -> bool:
    """Whether the reminder asks for a fridge check, alone or along with expiring lots, so the
    next one waits its week."""
    return isinstance(message, Check) or (
        isinstance(message, Expiring) and message.also is not None
    )


def _looked_lately(
    today: date,
    unsure_nudged_on: date | None,
    frozen_nudged_on: date | None,
    household_checked_on: date | None,
) -> bool:
    """Whether the member was asked about old stock this week, by a fridge check or about the
    freezer, or the household had a check in the last days."""
    nudges = [day for day in (unsure_nudged_on, frozen_nudged_on) if day is not None]
    nudged_lately = bool(nudges) and today - max(nudges) < UNSURE_EVERY
    checked_lately = (
        household_checked_on is not None
        and timedelta(0) <= today - household_checked_on < HOUSEHOLD_CHECK_COOLDOWN
    )
    return nudged_lately or checked_lately


def _unsure(lots: Sequence[DigestLot], today: date) -> list[DigestLot]:
    """The lots a fridge check would ask about, the most doubtful first. Empty while there are
    fewer than three."""
    unsure = [
        (lot, entry.assessment) for lot, entry in assessed(lots, today) if entry.assessment.unsure
    ]
    if len(unsure) < MIN_UNSURE:
        return []
    unsure.sort(key=lambda pair: (-pair[1].drift, pair[0].confirmed_on, pair[0].name))
    return [lot for lot, _ in unsure]


def due_slots(
    now_local: datetime, times: Sequence[time], last_slot: datetime | None
) -> list[datetime]:
    """Scheduled wall times, oldest first. A repeated hour still has just one of each."""
    now = now_local.replace(tzinfo=None)
    return [
        slot
        for day in (now.date() - timedelta(days=1), now.date())
        for clock in times
        if now - WINDOW < (slot := datetime.combine(day, clock)) <= now
        and (last_slot is None or last_slot < slot)
    ]
