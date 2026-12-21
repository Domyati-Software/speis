"""What the daily reminder says, decided from a household's lots alone."""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal

from msgspec import Struct

from speis.domain import DateKind

# The same rule as `UNSURE_AFTER_DAYS` in the frontend: a lot nobody confirmed for longer is
# unsure on Inventory.
UNSURE_AFTER = timedelta(days=21)
MIN_UNSURE = 3
UNSURE_EVERY = timedelta(days=7)
WINDOW = timedelta(hours=3)


class DigestLot(Struct, frozen=True):
    # The food's name in the recipient's language.
    name: str
    expires_on: date | None
    date_kind: DateKind
    # The household-local day of the lot's last confirmation.
    confirmed_on: date


# Where a lot stands on the three days the reminder names it: the day before its date, the date
# itself, and the day after. Earlier and later days are silent, so the reminder for a lot ends; an
# older overdue lot is left to the in-app ExpiredPrompt.
Due = Literal["yesterday", "today", "tomorrow"]
_DUE_IN_DAYS: dict[int, Due] = {-1: "yesterday", 0: "today", 1: "tomorrow"}


def due(lot: DigestLot, today: date) -> Due | None:
    """When the lot's date is or was, if the reminder names it today."""
    if lot.expires_on is None:
        return None
    return _DUE_IN_DAYS.get((lot.expires_on - today).days)


class Expiring(Struct, frozen=True, tag=True):
    """Lots the reminder names today. `first` is the most urgent, `first_due` its day and
    `first_kind` the kind of its date."""

    count: int
    first: str
    first_due: Due
    first_kind: DateKind


class Unsure(Struct, frozen=True, tag=True):
    """Lots nobody has seen for longer than UNSURE_AFTER."""

    count: int


Digest = Expiring | Unsure


def _urgency(lot: DigestLot) -> tuple[bool, date | None]:
    return lot.date_kind != "use_by", lot.expires_on


def digest(lots: Sequence[DigestLot], today: date, unsure_nudged_on: date | None) -> Digest | None:
    """The most important thing to say today, or None for a day with nothing to say."""
    named: list[tuple[Due, DigestLot]] = [
        (when, lot) for lot in lots if (when := due(lot, today)) is not None
    ]
    if named:
        first_due, first = min(named, key=lambda pair: _urgency(pair[1]))
        return Expiring(len(named), first.name, first_due, first.date_kind)
    unsure = sum(1 for lot in lots if today - lot.confirmed_on > UNSURE_AFTER)
    nudged_lately = unsure_nudged_on is not None and today - unsure_nudged_on < UNSURE_EVERY
    if unsure >= MIN_UNSURE and not nudged_lately:
        return Unsure(count=unsure)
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
