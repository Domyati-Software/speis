"""What the daily reminder says, decided from a household's lots alone."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal

from msgspec import Struct, structs

from speis.domain import DateKind, Level, LocationKind
from speis.stock.drift import DriftEntry, DriftFood, DriftLot, assess_stock, smart_queue

# Legacy fallback threshold retained for MCP stock search.
UNSURE_AFTER = timedelta(days=21)
MIN_UNSURE = 3
UNSURE_EVERY = timedelta(days=7)
HOUSEHOLD_CHECK_COOLDOWN = timedelta(days=2)
WINDOW = timedelta(hours=3)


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


# Where a lot stands on the three days the reminder names it: the day before its date, the date
# itself, and the day after. Earlier and later days are silent, so the reminder for a lot ends; an
# older overdue lot is left to the in-app ExpiredPrompt.
Due = Literal["yesterday", "today", "tomorrow"]
_DUE_IN_DAYS: dict[int, Due] = {-1: "yesterday", 0: "today", 1: "tomorrow"}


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
    """The lot most in doubt, when a fridge check rides along in this reminder instead of
    having a push of its own."""


class Check(Struct, frozen=True, tag=True):
    """Unsure lots worth a quick fridge check. `first` is the highest-drift lot."""

    count: int
    first: str


Digest = Expiring | Check


def _urgency(lot: DigestLot) -> tuple[bool, date | None]:
    return lot.date_kind != "use_by", lot.expires_on


def expiring(lots: Sequence[DigestLot], today: date) -> Expiring | None:
    """The most urgent lot the reminder names today, if any."""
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


def slot_messages(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    check_every: timedelta = UNSURE_EVERY,
    combine_check_with_expiry: bool = True,
) -> list[Digest]:
    """What to say for one reminder slot: zero, one, or (when unbundled) two pushes. Expiring
    lots come first; a due fridge check either rides along in `Expiring.also` or follows as its
    own `Check` push."""
    due_today = expiring(lots, today) if include_expiry else None
    unsure = (
        _unsure(lots, today, unsure_nudged_on, household_checked_on, check_every)
        if include_check
        else []
    )
    if due_today is None:
        return [Check(count=len(unsure), first=unsure[0].name)] if unsure else []
    if not unsure:
        return [due_today]
    # The lots the warning names are asked about already.
    other = next((lot.name for lot in unsure if due(lot.expires_on, today) is None), None)
    if combine_check_with_expiry:
        return [structs.replace(due_today, also=other)]
    return [due_today, Check(count=len(unsure), first=other or unsure[0].name)]


def digest(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    check_every: timedelta = UNSURE_EVERY,
) -> Digest | None:
    """What to say today when combined into at most one push, or None for a quiet day."""
    messages = slot_messages(
        lots,
        today,
        unsure_nudged_on,
        household_checked_on,
        include_expiry=include_expiry,
        include_check=include_check,
        check_every=check_every,
        combine_check_with_expiry=True,
    )
    return messages[0] if messages else None


def says_check(message: Digest) -> bool:
    """Whether the reminder asks for a fridge check, alone or along with expiring lots, so the
    next one waits its cadence."""
    return isinstance(message, Check) or message.also is not None


def _unsure(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None,
    check_every: timedelta = UNSURE_EVERY,
) -> list[DigestLot]:
    """The lots a fridge check is due for, the most doubtful first. Empty while there are
    fewer than three, or while the member or the household had a check lately."""
    nudged_lately = unsure_nudged_on is not None and today - unsure_nudged_on < check_every
    checked_lately = (
        household_checked_on is not None
        and timedelta(0) <= today - household_checked_on < HOUSEHOLD_CHECK_COOLDOWN
    )
    if nudged_lately or checked_lately:
        return []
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
