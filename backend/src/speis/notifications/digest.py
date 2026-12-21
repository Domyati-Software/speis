"""What the daily reminder says, decided from a household's lots alone."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta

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


class Expiring(Struct, frozen=True, tag=True):
    """Lots that are overdue or expire today or tomorrow. `first` is the most urgent."""

    count: int
    first: str


class Check(Struct, frozen=True, tag=True):
    """Unsure lots worth a quick fridge check. `first` is the highest-drift lot."""

    count: int
    first: str


Digest = Expiring | Check


def _urgency(lot: DigestLot) -> tuple[bool, date | None]:
    return lot.date_kind != "use_by", lot.expires_on


def digest(
    lots: Sequence[DigestLot],
    today: date,
    unsure_nudged_on: date | None,
    household_checked_on: date | None = None,
    *,
    include_expiry: bool = True,
    include_check: bool = True,
) -> Digest | None:
    """The most important thing to say today, or None for a day with nothing to say."""
    if include_expiry:
        tomorrow = today + timedelta(days=1)
        expiring = sorted(
            (lot for lot in lots if lot.expires_on is not None and lot.expires_on <= tomorrow),
            key=_urgency,
        )
        if expiring:
            return Expiring(count=len(expiring), first=expiring[0].name)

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
