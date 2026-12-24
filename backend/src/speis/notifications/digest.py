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
# Frozen food keeps for months, so the reminder leaves it alone for three and then asks rarely.
FROZEN_LONG_AFTER = timedelta(days=90)
FROZEN_LONG_EVERY = timedelta(days=30)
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
    location_id: str = ""
    # The day the lot went into a freezer, and None anywhere else.
    frozen_on: date | None = None


# Default reminder days relative to a lot's date: two days before, the date itself, and the day
# after. Members can pick any non-empty subset in [-1, 30]; days outside their selection stay
# silent, and older overdue lots are left to the in-app ExpiredPrompt.
DEFAULT_WARNING_DAYS: tuple[int, ...] = (2, 0, -1)
MIN_WARNING_DAY = -1
MAX_WARNING_DAY = 30
Due = Literal["yesterday", "today", "tomorrow", "in_two_days", "in_days"]
_DUE_IN_DAYS: dict[int, Due] = {-1: "yesterday", 0: "today", 1: "tomorrow", 2: "in_two_days"}


def due(
    expires_on: date | None,
    today: date,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
) -> Due | None:
    """When a lot's date is or was, if the reminder names the lot today."""
    if expires_on is None:
        return None
    delta = (expires_on - today).days
    if delta not in warning_days:
        return None
    if delta in _DUE_IN_DAYS:
        return _DUE_IN_DAYS[delta]
    return "in_days" if delta >= 3 else None


class Expiring(Struct, frozen=True, tag=True):
    """Lots the reminder names today. `first` is the most urgent, `first_due` its day,
    `first_kind` the kind of its date, and `first_days` the count for `in_days`."""

    count: int
    first: str
    first_due: Due
    first_kind: DateKind
    first_days: int | None = None
    also: str | None = None
    """The lot most in doubt, when a fridge check rides along in this reminder instead of
    having a push of its own."""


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


def expiring(
    lots: Sequence[DigestLot],
    today: date,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
) -> Expiring | None:
    """The most urgent lot the reminder names today, if any."""
    named: list[tuple[Due, DigestLot]] = [
        (when, lot)
        for lot in lots
        if (when := due(lot.expires_on, today, warning_days)) is not None
    ]
    if not named:
        return None
    first_due, first = min(named, key=lambda pair: _urgency(pair[1]))
    first_days = (
        (first.expires_on - today).days
        if first_due == "in_days" and first.expires_on is not None
        else None
    )
    return Expiring(len(named), first.name, first_due, first.date_kind, first_days)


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


def requested_check(
    lots: Sequence[DigestLot],
    today: date,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
) -> Check | None:
    """The fridge check a member asked to be reminded of: what the check on their phone would ask
    about now. None once nothing is in real doubt, such as after someone looked."""
    pairs = assessed(lots, today)
    by_entry = {entry.lot.id: lot for lot, entry in pairs}
    queue = smart_queue([entry for _, entry in pairs], today)
    if not any(entry.assessment.drift >= 1.0 for entry in queue):
        return None
    asked = [by_entry[entry.lot.id] for entry in queue]
    # A lot the expiry warning names today is asked about there, so another one is named here.
    first = next(
        (lot for lot in asked if due(lot.expires_on, today, warning_days) is None),
        asked[0],
    )
    return Check(count=len(queue), first=first.name)


def slot_messages(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    include_freezer: bool = True,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
    check_every: timedelta = UNSURE_EVERY,
    combine_check_with_expiry: bool = True,
    freezer_after_months: int = 3,
    freezer_every_days: int = 30,
    frozen_nudged_on: date | None = None,
) -> list[Digest]:
    """What to say for one reminder slot: zero, one, or (when unbundled) two pushes. Expiring
    lots come first; a due fridge check either rides along in `Expiring.also` or follows as its
    own `Check` push. On a quiet day with neither, a freezer age reminder may fire."""
    due_today = expiring(lots, today, warning_days) if include_expiry else None
    unsure = (
        _unsure(lots, today, unsure_nudged_on, household_checked_on, check_every)
        if include_check and not _within(today, frozen_nudged_on, UNSURE_EVERY)
        else []
    )
    if due_today is not None:
        if not unsure:
            return [due_today]
        # The lots the warning names are asked about already.
        other = next(
            (lot.name for lot in unsure if due(lot.expires_on, today, warning_days) is None),
            None,
        )
        if combine_check_with_expiry:
            return [structs.replace(due_today, also=other)]
        return [due_today, Check(count=len(unsure), first=other or unsure[0].name)]
    if unsure:
        return [Check(count=len(unsure), first=unsure[0].name)]
    checked_lately = (
        household_checked_on is not None
        and timedelta(0) <= today - household_checked_on < HOUSEHOLD_CHECK_COOLDOWN
    )
    if (
        not include_freezer
        or checked_lately
        or _within(today, unsure_nudged_on, UNSURE_EVERY)
        or _within(today, frozen_nudged_on, timedelta(days=freezer_every_days))
    ):
        return []
    frozen = _frozen_long(lots, today, timedelta(days=freezer_after_months * 30))
    return [frozen] if frozen is not None else []


def digest(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    include_freezer: bool = True,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
    check_every: timedelta = UNSURE_EVERY,
    freezer_after_months: int = 3,
    freezer_every_days: int = 30,
    frozen_nudged_on: date | None = None,
) -> Digest | None:
    """What to say today when combined into at most one push, or None for a quiet day."""
    messages = slot_messages(
        lots,
        today,
        unsure_nudged_on,
        household_checked_on,
        include_expiry=include_expiry,
        include_check=include_check,
        include_freezer=include_freezer,
        warning_days=warning_days,
        check_every=check_every,
        combine_check_with_expiry=True,
        freezer_after_months=freezer_after_months,
        freezer_every_days=freezer_every_days,
        frozen_nudged_on=frozen_nudged_on,
    )
    return messages[0] if messages else None


def says_check(message: Digest) -> bool:
    """Whether the reminder asks for a fridge check, alone or along with expiring lots, so the
    next one waits its cadence."""
    return isinstance(message, Check) or (
        isinstance(message, Expiring) and message.also is not None
    )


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


def _frozen_long(
    lots: Sequence[DigestLot], today: date, after: timedelta = FROZEN_LONG_AFTER
) -> FrozenLong | None:
    old = [
        (lot.frozen_on, lot)
        for lot in lots
        if lot.frozen_on is not None and today - lot.frozen_on > after
    ]
    if not old:
        return None
    since, first = min(old, key=lambda pair: (pair[0], pair[1].name))
    foods = {lot.food_id or lot.name for _, lot in old}
    return FrozenLong(len(foods), first.name, (today - since).days // 30, first.location_id)


def _within(today: date, since: date | None, period: timedelta) -> bool:
    return since is not None and today - since < period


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
