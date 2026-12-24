"""What the daily reminder says, decided from a household's lots alone."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal

from msgspec import Struct

from speis.domain import DateKind, Level, LocationKind
from speis.stock.drift import DriftFood, DriftLot, assess_stock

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


class Check(Struct, frozen=True, tag=True):
    """Unsure lots worth a quick fridge check. `first` is the highest-drift lot."""

    count: int
    first: str


Digest = Expiring | Check


def _urgency(lot: DigestLot) -> tuple[bool, date | None]:
    return lot.date_kind != "use_by", lot.expires_on


def _expiring(
    lots: Sequence[DigestLot],
    today: date,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
) -> Expiring | None:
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


def digest(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
    warning_days: Sequence[int] = DEFAULT_WARNING_DAYS,
) -> Digest | None:
    """The most important thing to say today, or None for a day with nothing to say."""
    if include_expiry and (expiring := _expiring(lots, today, warning_days)):
        return expiring
    if not include_check:
        return None

    nudged_lately = unsure_nudged_on is not None and today - unsure_nudged_on < UNSURE_EVERY
    checked_lately = (
        household_checked_on is not None
        and timedelta(0) <= today - household_checked_on < HOUSEHOLD_CHECK_COOLDOWN
    )
    if nudged_lately or checked_lately:
        return None

    drift_lots: list[DriftLot] = []
    foods_by_id: dict[str, DriftFood] = {}
    by_lot_id: dict[str, DigestLot] = {}
    for index, lot in enumerate(lots):
        lot_id = str(index)
        food_id = lot.food_id or lot.name
        by_lot_id[lot_id] = lot
        drift_lots.append(
            DriftLot(
                id=lot_id,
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

    unsure = [
        (by_lot_id[entry.lot.id], entry.assessment)
        for entry in assess_stock(drift_lots, foods_by_id, today)
        if entry.assessment.unsure
    ]
    if len(unsure) >= MIN_UNSURE:
        top_lot, _ = min(
            unsure,
            key=lambda pair: (-pair[1].drift, pair[0].confirmed_on, pair[0].name),
        )
        return Check(count=len(unsure), first=top_lot.name)
    return None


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
