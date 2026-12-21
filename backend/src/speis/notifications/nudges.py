"""The one check a new household asks for before its next shop: who is offered it, the moves
between its states, and when it may go out. Its only push is the one the person booked."""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from speis.db.models import Membership, Nudge, User
from speis.domain import LocationKind, NudgeState
from speis.stock.apply import LotKey

# Only people and memberships created from the day this shipped on are offered the check, so
# households that were here before never see it.
FIRST_CHECK_SINCE = datetime(2026, 12, 21, tzinfo=ZoneInfo("Europe/Berlin"))
# The joining day is day 1. The offer stays for days 1 to 3, and the check goes out on days 4 to 7.
OFFER_DAYS = 3
SLOT_DAYS = range(3, 7)
# A check goes out within WINDOW after its time, so the latest time keeps it before 20:00.
EARLIEST = time(8)
LATEST = time(19, 30)
WINDOW = timedelta(minutes=30)
# Anyone in the household acting this recently has seen the food: the check stays quiet.
QUIET = timedelta(hours=48)
# A lot expiring this soon brings an expiry push anyway, so no check is offered.
EXPIRY_AHEAD = timedelta(days=7)

# Every legal move. "booked" to "booked" changes the lot or the slot. A cancelled check can be
# booked again by its own person while the offer is open. Sent, landed and dropped checks are
# never sent again.
MOVES: dict[NudgeState, frozenset[NudgeState]] = {
    "booked": frozenset({"booked", "sent", "cancelled", "dropped"}),
    "cancelled": frozenset({"booked"}),
    "sent": frozenset({"landed"}),
    "landed": frozenset(),
    "dropped": frozenset(),
}


class IllegalMove(Exception):
    def __init__(self, start: NudgeState, to: NudgeState) -> None:
        super().__init__(f"{start} -> {to}")
        self.start = start
        self.to = to


def move(nudge: Nudge, to: NudgeState, now: datetime) -> None:
    """Moves the nudge to `to` and stamps the time it got there."""
    if to not in MOVES[nudge.state]:
        raise IllegalMove(nudge.state, to)
    nudge.state = to
    if to == "booked":
        nudge.booked_at = now
    elif to == "sent":
        nudge.sent_at = now
    elif to == "landed":
        nudge.landed_at = now


def is_new(user_created_at: datetime, joined_at: datetime) -> bool:
    return user_created_at >= FIRST_CHECK_SINCE and joined_at >= FIRST_CHECK_SINCE


def offer_days(joined_on: date, today: date) -> list[date]:
    """The days a check can go out on, or none once the offer has closed."""
    if not joined_on <= today < joined_on + timedelta(days=OFFER_DAYS):
        return []
    return [joined_on + timedelta(days=offset) for offset in SLOT_DAYS]


def check_times(digest_times: Sequence[time]) -> list[time]:
    """The person's reminder times a check can go out at."""
    return [clock for clock in digest_times if EARLIEST <= clock <= LATEST]


def lots_to_check(lots: Sequence[tuple[LotKey, LocationKind]], today: date) -> list[LotKey]:
    """Dated lots outside the freezer, the soonest first. None while a lot expires within a week:
    its expiry push brings the household back without a check."""
    if any(
        key.expires_on is not None and key.expires_on <= today + EXPIRY_AHEAD for key, _ in lots
    ):
        return []
    dated = [key for key, kind in lots if key.expires_on is not None and kind != "freezer"]
    return sorted(dated, key=lambda key: (key.expires_on, str(key.food_id), key.variant or ""))


Window = Literal["early", "open", "missed"]


def window(slot: datetime, now_local: datetime) -> Window:
    """Whether a check booked for `slot`, a household-local wall time, may go out now."""
    now = now_local.replace(tzinfo=None)
    if now < slot:
        return "early"
    return "open" if now < slot + WINDOW else "missed"


def is_paused(paused_until: date | None, day: date) -> bool:
    return paused_until is not None and day <= paused_until


def reminds_of_expiry(user: User, membership: Membership) -> bool:
    """`Membership.expiry_reminders_enabled` for loaded rows: the main household's by default."""
    if membership.notify_expiry is not None:
        return membership.notify_expiry
    return membership.household_id == user.main_household_id
