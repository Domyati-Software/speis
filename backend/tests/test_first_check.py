"""The one check a new household books before its next shop, and the pause for reminders."""

import asyncio
import threading
from collections.abc import Callable
from datetime import date, datetime, time, timedelta
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import Nudge
from speis.domain import LocationKind, NudgeState
from speis.foods.catalog import built_in_food_id
from speis.notifications.nudges import (
    MOVES,
    IllegalMove,
    check_times,
    lots_to_check,
    move,
    offer_days,
    window,
)
from speis.notifications.push import Push, Sessions, message_badge
from speis.notifications.reminders import running_from, send_due_checks, send_due_reminders
from speis.notifications.text import FirstCheckDue, render
from speis.stock.apply import LotKey
from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import MILK, Home, command, join, signed_up

BERLIN = ZoneInfo("Europe/Berlin")
SKYR = str(built_in_food_id("skyr"))
BREAD = str(built_in_food_id("bread"))
DAY = date(2027, 1, 4)
STATES: list[NudgeState] = ["booked", "sent", "landed", "cancelled", "dropped"]


def nudge(state: NudgeState) -> Nudge:
    return Nudge(state=state, booked_at=datetime(2027, 1, 1, tzinfo=BERLIN))


@pytest.mark.parametrize("start", STATES)
@pytest.mark.parametrize("to", STATES)
def test_a_check_moves_only_along_its_legal_moves(start: NudgeState, to: NudgeState) -> None:
    check = nudge(start)
    now = datetime(2027, 1, 2, 12, tzinfo=BERLIN)
    legal = {
        ("booked", "booked"),
        ("booked", "sent"),
        ("booked", "cancelled"),
        ("booked", "dropped"),
        ("cancelled", "booked"),
        ("sent", "landed"),
    }
    assert {(s, t) for s, targets in MOVES.items() for t in targets} == legal

    if (start, to) not in legal:
        with pytest.raises(IllegalMove):
            move(check, to, now)
        assert check.state == start
        return
    move(check, to, now)
    assert check.state == to
    stamped = {"booked": check.booked_at, "sent": check.sent_at, "landed": check.landed_at}
    assert stamped.get(to, now) == now


@pytest.mark.parametrize(
    ("days_since_joining", "offered"), [(-1, False), (0, True), (2, True), (3, False)]
)
def test_the_offer_stays_three_days_for_days_four_to_seven(
    days_since_joining: int, offered: bool
) -> None:
    joined = date(2027, 1, 1)
    today = joined + timedelta(days=days_since_joining)
    days = [date(2027, 1, 4), date(2027, 1, 5), date(2027, 1, 6), date(2027, 1, 7)]

    assert offer_days(joined, today) == (days if offered else [])


def test_a_check_goes_out_only_at_reminder_times_from_eight_to_half_past_seven() -> None:
    times = [time(7, 59), time(8), time(12), time(19, 30), time(19, 31), time(21)]

    assert check_times(times) == [time(8), time(12), time(19, 30)]


def key(expires_in: int | None, food: str = "skyr") -> LotKey:
    expires_on = None if expires_in is None else DAY + timedelta(days=expires_in)
    return LotKey(built_in_food_id(food), uuid4(), expires_on)


def test_the_check_never_suggests_food_already_past_its_date() -> None:
    overdue, skyr = key(-3, "broccoli"), key(17)
    lots: list[tuple[LotKey, LocationKind]] = [(overdue, "fridge"), (skyr, "fridge")]

    assert lots_to_check(lots, DAY, DAY + timedelta(days=6)) == [skyr]


def test_the_check_suggests_the_soonest_dated_lot_outside_the_freezer() -> None:
    skyr, rice, broccoli, bread = key(17), key(None, "rice"), key(9, "broccoli"), key(30, "bread")
    lots: list[tuple[LotKey, LocationKind]] = [
        (bread, "pantry"),
        (rice, "pantry"),
        (broccoli, "freezer"),
        (skyr, "fridge"),
    ]

    assert lots_to_check(lots, DAY, DAY + timedelta(days=6)) == [skyr, bread]


# The expiry reminder names a lot the day before its date, on it and the day after.
@pytest.mark.parametrize(
    ("expires_in", "offered"),
    [(8, True), (7, False), (0, False), (-1, False), (-2, True), (-30, True)],
)
def test_an_expiry_push_up_to_the_last_check_day_leaves_no_check(
    expires_in: int, offered: bool
) -> None:
    soon = key(expires_in, "broccoli")
    lots: list[tuple[LotKey, LocationKind]] = [(soon, "freezer"), (key(20), "fridge")]

    assert bool(lots_to_check(lots, DAY, DAY + timedelta(days=6))) is offered


@pytest.mark.parametrize(
    ("after", "expected"),
    [
        (timedelta(seconds=-1), "early"),
        (timedelta(0), "open"),
        (timedelta(minutes=29, seconds=59), "open"),
        (timedelta(minutes=30), "missed"),
    ],
)
def test_a_check_goes_out_within_thirty_minutes_of_its_slot(
    after: timedelta, expected: str
) -> None:
    slot = datetime(2027, 1, 4, 12)
    now = datetime.combine(slot.date(), slot.time(), tzinfo=BERLIN) + after

    assert window(slot, now) == expected


def test_the_check_names_the_food_in_both_languages_without_a_badge() -> None:
    check = FirstCheckDue("Skyr")

    assert render(check, "de") == ("Noch Skyr da?", "Vor dem Einkauf kurz prüfen")
    assert render(check, "en") == ("Any Skyr left?", "Check before buying more.")
    assert message_badge(check) is None


# The API books from the real clock, so these tests start on today in Berlin.


def today() -> date:
    return datetime.now(BERLIN).date()


def iso(day: date) -> str:
    return day.isoformat()


async def sql(settings: Settings, statement: str, **params: Any) -> list[tuple[Any, ...]]:
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        result = await connection.execute(text(statement), params)
        rows = [tuple(row) for row in result] if result.returns_rows else []
    await engine.dispose()
    return rows


def lot(home: Home, food: str = SKYR, *, location: str | None = None, days: int = 20) -> dict:
    return {
        "food_id": food,
        "location_id": location or home.fridge,
        "expires_on": iso(today() + timedelta(days=days)),
        "variant": None,
    }


async def stocked(home: Home, *lots: dict[str, Any]) -> Home:
    await home.send(
        *(
            command(
                "add",
                food_id=entry["food_id"],
                location_id=entry["location_id"],
                expires_on=entry["expires_on"],
                date_kind="best_before",
            )
            for entry in lots
        )
    )
    return home


async def first_check(home: Home) -> dict[str, Any]:
    response = await home.client.get(f"/api/households/{home.id}/first-check")
    assert response.status_code == 200, response.text
    return response.json()


async def book(home: Home, chosen: dict[str, Any], day: int = 3, clock: str = "08:00") -> Any:
    booking = {"lot": chosen, "day": iso(today() + timedelta(days=day)), "time": clock}
    return await home.client.put(f"/api/households/{home.id}/first-check", json=booking)


async def booked(home: Home, chosen: dict[str, Any], day: int = 3, clock: str = "08:00") -> None:
    response = await book(home, chosen, day, clock)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "booked"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    """A new household whose phone gets pushes, as booking needs."""
    home = await Home.of(await make_user("Anna"))
    await signed_up(home)
    return home


async def test_a_new_household_is_offered_its_soonest_fridge_lot_at_its_reminder_times(
    anna: Home,
) -> None:
    skyr, bread = lot(anna, days=17), lot(anna, BREAD, days=30)
    frozen = lot(anna, str(built_in_food_id("broccoli")), location=anna.freezer, days=9)
    await stocked(anna, bread, skyr, frozen)

    offer = await first_check(anna)

    assert offer == {
        "status": "offered",
        "lots": [skyr, bread],
        "days": [iso(today() + timedelta(days=n)) for n in range(3, 7)],
        "times": ["08:00"],
        "lot": None,
        "day": None,
        "time": None,
        "booked_by": None,
        "stale": False,
    }


async def test_households_from_before_the_check_shipped_are_never_offered_it(
    anna: Home, make_user: MakeUser, settings: Settings
) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    assert (await first_check(anna))["status"] == "offered"
    # A second before the deploy's migration wrote the instant it shipped.
    await sql(
        settings,
        "update households set created_at = (select at from rollouts"
        " where name = 'first_check') - interval '1 second'",
    )

    assert (await first_check(anna))["status"] == "none"
    assert (await book(anna, skyr)).json()["detail"] == "first_check_unavailable"

    # A brand-new account that joins it as its main household gets no check there either.
    ben = await join(anna, await make_user("Ben"))
    await ben.client.put("/api/me", json={"main_household_id": anna.id})
    await signed_up(ben)
    assert (await first_check(ben))["status"] == "none"
    assert (await book(ben, skyr)).json()["detail"] == "first_check_unavailable"


async def test_nothing_is_offered_without_a_dated_lot_outside_the_freezer(anna: Home) -> None:
    await stocked(anna, lot(anna, location=anna.freezer))

    assert (await first_check(anna))["status"] == "none"


async def test_a_booking_must_name_an_offered_lot_day_and_time(
    anna: Home, make_user: MakeUser
) -> None:
    skyr, frozen = lot(anna), lot(anna, MILK, location=anna.freezer)
    await stocked(anna, skyr, frozen)
    olga = await Home.of(await make_user("Olga"))
    await stocked(olga, lot(olga))

    for wrong in [
        await book(anna, frozen),
        await book(anna, {**skyr, "expires_on": iso(today() + timedelta(days=21))}),
        await book(anna, lot(olga)),
        await book(anna, skyr, day=2),
        await book(anna, skyr, day=7),
        await book(anna, skyr, clock="12:00"),
    ]:
        assert (wrong.status_code, wrong.json()["detail"]) == (400, "first_check_unavailable")
    assert (await book(anna, skyr, clock="8 Uhr")).status_code == 400
    assert (await book(olga, skyr)).status_code == 400

    stranger = await olga.client.put(
        f"/api/households/{anna.id}/first-check",
        json={"lot": skyr, "day": iso(today() + timedelta(days=3)), "time": "08:00"},
    )
    assert stranger.status_code in (403, 404)


async def test_the_first_member_to_book_gets_the_check(anna: Home, make_user: MakeUser) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    ben = await join(anna, await make_user("Ben"))
    await ben.client.put("/api/me", json={"main_household_id": anna.id})
    await signed_up(ben)

    await booked(anna, skyr, day=4, clock="08:00")

    # While the offer is open, the booking keeps its choices to change to.
    assert await first_check(anna) == {
        "status": "booked",
        "lots": [skyr],
        "days": [iso(today() + timedelta(days=n)) for n in range(3, 7)],
        "times": ["08:00"],
        "lot": skyr,
        "day": iso(today() + timedelta(days=4)),
        "time": "08:00",
        "booked_by": None,
        "stale": False,
    }
    taken = await first_check(ben)
    assert (taken["status"], taken["booked_by"], taken["lot"]) == ("taken", "Anna", skyr)
    assert (taken["lots"], taken["days"], taken["times"]) == ([], [], [])
    refused = await book(ben, skyr)
    assert (refused.status_code, refused.json()["detail"]) == (409, "first_check_taken")

    cancelled = await anna.client.delete(f"/api/households/{anna.id}/first-check")
    assert cancelled.json()["status"] == "none"
    assert (await first_check(ben))["status"] == "offered"
    await booked(ben, skyr)
    assert (await first_check(anna))["status"] == "taken"


async def test_a_member_changes_their_booking_and_books_again_after_cancelling(
    anna: Home,
) -> None:
    skyr, bread = lot(anna), lot(anna, BREAD, days=25)
    await stocked(anna, skyr, bread)
    await booked(anna, skyr)

    await booked(anna, bread, day=6)
    assert ((await first_check(anna))["lot"], (await first_check(anna))["day"]) == (
        bread,
        iso(today() + timedelta(days=6)),
    )

    await anna.client.delete(f"/api/households/{anna.id}/first-check")
    assert (await first_check(anna))["status"] == "none"
    await booked(anna, skyr)


async def test_a_person_gets_the_check_once_per_household_ever(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    await booked(anna, skyr)

    assert await send_due_reminders(sessions, slot_time(3, minutes=5), pushes) == 1

    over = await book(anna, skyr, day=4)
    assert (over.status_code, over.json()["detail"]) == (409, "first_check_over")
    assert (await first_check(anna))["status"] == "none"
    with pytest.raises(IntegrityError):
        await sql(
            settings,
            "insert into nudges (id, user_id, household_id, kind, food_id, location_id,"
            " due_slot, state, booked_at) select gen_random_uuid(), user_id, household_id,"
            " kind, food_id, location_id, due_slot, 'booked', now() from nudges",
        )


async def test_muting_expiry_reminders_cancels_the_check(anna: Home, settings: Settings) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    await booked(anna, skyr)

    muted = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"notify_expiry": False}
    )

    assert muted.status_code == 200
    assert await sql(settings, "select state from nudges") == [("cancelled",)]


def slot_time(day: int, *, minutes: float = 0, at: time = time(8)) -> datetime:
    """The slot at `at` `day` days from today, or `minutes` after it."""
    slot = datetime.combine(today() + timedelta(days=day), at, tzinfo=BERLIN)
    return slot + timedelta(minutes=minutes)


async def states(settings: Settings) -> list[tuple[str, bool]]:
    return [
        (state, sent)
        for state, sent in await sql(settings, "select state, sent_at is not null from nudges")
    ]


async def ready(anna: Home, clock: str = "08:00") -> dict[str, Any]:
    skyr = lot(anna)
    await stocked(anna, skyr)
    await booked(anna, skyr, clock=clock)
    return skyr


async def test_the_check_goes_out_once_within_thirty_minutes_of_its_slot(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    nudge_id = (await sql(settings, "select id from nudges"))[0][0]

    early = await send_due_reminders(sessions, slot_time(3, minutes=-1), pushes)
    ten_past = slot_time(3, minutes=10)
    sent = await send_due_reminders(sessions, ten_past, pushes, clock=ticking(ten_past))
    again = await send_due_reminders(sessions, slot_time(3, minutes=25), pushes)

    assert (early, sent, again) == (0, 1, 0)
    assert pushes.sent == [
        (
            "https://fcm.googleapis.com/fcm/send/Anna",
            Push(
                title="Noch Skyr da?",
                body="Vor dem Einkauf kurz prüfen",
                url=f"/h/{anna.id}/check-one?nudge={nudge_id}",
                tag=f"check:{anna.id}",
                badge=None,
                # The service worker drops it if it arrives after the window.
                deadline=slot_time(3, minutes=30),
            ),
        )
    ]
    # The push service keeps it only until the window closes.
    assert pushes.ttls == [20 * 60]
    assert await states(settings) == [("sent", True)]


async def test_a_check_whose_window_closed_is_dropped_never_sent(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)

    assert await send_due_reminders(sessions, slot_time(3, minutes=30), pushes) == 0
    assert await send_due_reminders(sessions, slot_time(4, minutes=0), pushes) == 0

    assert pushes.sent == []
    assert await states(settings) == [("dropped", False)]


async def dropped_after(
    sessions: Sessions, pushes: FakePush, settings: Settings, *, day: int = 3
) -> None:
    assert await send_due_reminders(sessions, slot_time(day, minutes=5), pushes) == 0
    assert [push.tag for _, push in pushes.sent if push.tag.startswith("check:")] == []
    assert await states(settings) == [("dropped", False)]
    # Dropped stays dropped: no later run sends it.
    assert await send_due_reminders(sessions, slot_time(day, minutes=20), pushes) == 0


async def test_a_check_stays_quiet_when_the_household_acted_in_the_last_two_days(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    acted = slot_time(3) - timedelta(hours=47)
    await anna.send({**command("shopping_add", food_id=BREAD), "occurred_at": acted.isoformat()})

    await dropped_after(sessions, pushes, settings)


async def test_a_check_goes_out_when_the_last_action_was_more_than_two_days_ago(
    anna: Home, sessions: Sessions, pushes: FakePush
) -> None:
    await ready(anna)
    earlier = slot_time(3) - timedelta(hours=49)
    await anna.send({**command("shopping_add", food_id=BREAD), "occurred_at": earlier.isoformat()})

    assert await send_due_reminders(sessions, slot_time(3, minutes=5), pushes) == 1


async def test_a_check_stays_quiet_when_its_lot_changed_after_booking(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    skyr = await ready(anna)
    await anna.send(command("confirm", lot=skyr))

    await dropped_after(sessions, pushes, settings)


async def test_a_check_stays_quiet_when_its_lot_is_gone(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    # Gone without an event of its own, as when its place is deleted.
    await sql(settings, "delete from lots where food_id = :food", food=built_in_food_id("skyr"))

    await dropped_after(sessions, pushes, settings)


async def test_a_check_stays_quiet_when_expiry_reminders_are_off(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    # Off without muting, as when the person makes another household their main one.
    await sql(settings, "update memberships set notify_expiry = false")

    await dropped_after(sessions, pushes, settings)


async def test_a_check_stays_quiet_while_reminders_are_paused(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    paused = await anna.client.put("/api/me", json={"pause_reminders": True})
    assert paused.json()["reminders_paused_until"] == iso(today() + timedelta(days=13))

    await dropped_after(sessions, pushes, settings)


async def test_a_check_stays_quiet_without_a_phone_to_reach(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    await sql(settings, "delete from push_subscriptions")

    await dropped_after(sessions, pushes, settings)


async def test_the_ordinary_reminder_wins_a_slot_both_would_use(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    # Milk expiring the day after the slot brings the usual reminder at the same time.
    milk = {**command("add", food_id=MILK, location_id=anna.fridge), "date_kind": "use_by"}
    milk["expires_on"] = iso(today() + timedelta(days=4))
    await anna.send(milk)

    assert await send_due_reminders(sessions, slot_time(3, minutes=5), pushes) == 1

    assert [push.title for _, push in pushes.sent] == ["Bald essen"]
    assert await states(settings) == [("dropped", False)]


async def test_opening_the_check_records_when_it_landed_once(
    anna: Home, make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    skyr = await ready(anna)
    nudge_id = str((await sql(settings, "select id from nudges"))[0][0])
    landed = f"/api/households/{anna.id}/first-check/landed"

    before = await anna.client.post(landed, json={"nudge_id": nudge_id})
    assert before.status_code == 404
    await send_due_reminders(sessions, slot_time(3, minutes=5), pushes)

    first = await anna.client.post(landed, json={"nudge_id": nudge_id})
    at = await sql(settings, "select state, landed_at from nudges")
    again = await anna.client.post(landed, json={"nudge_id": nudge_id})

    assert (first.status_code, first.json()) == (200, {"lot": skyr})
    assert again.json() == {"lot": skyr}
    assert await sql(settings, "select state, landed_at from nudges") == at
    assert at[0][0] == "landed"
    ben = await join(anna, await make_user("Ben"))
    assert (await ben.client.post(landed, json={"nudge_id": nudge_id})).status_code == 404


async def test_a_pause_stops_reminders_and_trip_pushes_until_resumed(
    anna: Home, make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    # Only Ben's phone gets pushes here.
    await sql(settings, "delete from push_subscriptions")
    ben = await join(anna, await make_user("Ben"))
    await ben.client.put("/api/me", json={"main_household_id": anna.id})
    await signed_up(ben)
    milk = command("add", food_id=MILK, location_id=anna.fridge, date_kind="best_before")
    await anna.send({**milk, "expires_on": iso(today() + timedelta(days=1))})

    paused = await ben.client.put("/api/me", json={"pause_reminders": True})
    assert paused.json()["reminders_paused_until"] == iso(today() + timedelta(days=13))
    morning = datetime.combine(today(), time(8, 30), tzinfo=BERLIN)
    assert await send_due_reminders(sessions, morning, pushes) == 0
    assert (await anna.client.put(f"/api/households/{anna.id}/shopping/trip")).status_code == 204
    assert pushes.sent == []

    resumed = await ben.client.put("/api/me", json={"pause_reminders": False})
    assert resumed.json()["reminders_paused_until"] is None
    assert await send_due_reminders(sessions, morning, pushes) == 1


async def test_a_booking_needs_a_phone_that_gets_its_push(
    make_user: MakeUser, settings: Settings
) -> None:
    olga = await Home.of(await make_user("Olga"))
    skyr = lot(olga)
    await stocked(olga, skyr)
    assert (await first_check(olga))["status"] == "offered"

    refused = await book(olga, skyr)

    assert (refused.status_code, refused.json()["detail"]) == (400, "first_check_no_phone")
    assert await sql(settings, "select count(*) from nudges") == [(0,)]


def tags(pushes: FakePush) -> list[str]:
    return [push.tag.split(":")[0] for _, push in pushes.sent]


def milk_due_after(home: Home, day: int, *, quiet_since: datetime) -> dict[str, Any]:
    """Milk the ordinary reminder names on day `day`, added long enough before to stay quiet."""
    milk = command("add", food_id=MILK, location_id=home.fridge, date_kind="use_by")
    milk["expires_on"] = iso(today() + timedelta(days=day + 1))
    milk["occurred_at"] = (quiet_since - timedelta(hours=49)).isoformat()
    return milk


async def test_a_reminder_that_finds_something_later_stays_quiet_after_the_check(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    # At 08:02 the ordinary reminder has nothing to say, so the check takes the slot.
    assert await send_due_reminders(sessions, slot_time(3, minutes=2), pushes) == 1
    await anna.send(milk_due_after(anna, 3, quiet_since=slot_time(3)))

    # At 08:17 it would: the slot is the check's.
    assert await send_due_reminders(sessions, slot_time(3, minutes=17), pushes) == 0

    assert tags(pushes) == ["check"]
    assert await states(settings) == [("sent", True)]


async def test_a_check_yields_to_reminders_that_covered_its_slot_or_are_due(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await anna.client.put("/api/me", json={"digest_times": ["08:00", "08:10"]})
    await ready(anna)
    await anna.send(milk_due_after(anna, 3, quiet_since=slot_time(3)))

    # Checks first: the reminder due now has something to say, so it wins under the same lock.
    late = slot_time(3, minutes=12)
    assert await send_due_checks(sessions, running_from(late), pushes) == 0
    assert await states(settings) == [("dropped", False)]
    # The reminder for both slots then goes out, and covers the 08:00 slot.
    assert await send_due_reminders(sessions, late, pushes) == 2
    assert tags(pushes) == ["digest", "digest"]


async def test_a_check_after_reminders_for_a_later_slot_stays_quiet(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await anna.client.put("/api/me", json={"digest_times": ["08:00", "08:10"]})
    await ready(anna)
    await anna.send(milk_due_after(anna, 3, quiet_since=slot_time(3)))

    # One pass claims 08:00 and 08:10 together: the check at 08:00 is covered.
    assert await send_due_reminders(sessions, slot_time(3, minutes=12), pushes) == 2

    assert tags(pushes) == ["digest", "digest"]
    assert await states(settings) == [("dropped", False)]


def ticking(*times: datetime) -> Callable[[], datetime]:
    """A clock that answers `times` in turn, then the last one."""
    left = list(times)
    return lambda: left.pop(0) if len(left) > 1 else left[0]


async def test_a_check_found_late_lives_only_as_long_as_its_window(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await anna.client.put("/api/me", json={"digest_times": ["19:30"]})
    await ready(anna, clock="19:30")
    late = slot_time(3, minutes=29 + 50 / 60, at=time(19, 30))

    assert await send_due_reminders(sessions, late, pushes, clock=ticking(late)) == 1

    assert pushes.ttls == [10]


async def test_a_check_whose_window_closes_before_its_push_leaves_is_not_sent(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await anna.client.put("/api/me", json={"digest_times": ["19:30"]})
    await ready(anna, clock="19:30")
    found = slot_time(3, minutes=29 + 50 / 60, at=time(19, 30))
    # Claimed at 19:59:59, but slow phones before it reach this one at 20:00:01.
    clock = ticking(found, found + timedelta(seconds=9), found + timedelta(seconds=11))

    await send_due_reminders(sessions, found, pushes, clock=clock)

    assert pushes.sent == []
    # Claimed is claimed: it is never sent again.
    assert await states(settings) == [("sent", True)]


async def test_a_check_stays_quiet_once_its_time_left_the_reminder_times(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    await anna.client.put("/api/me", json={"digest_times": ["12:00"]})

    await dropped_after(sessions, pushes, settings)


async def test_a_check_stays_quiet_after_a_shopping_trip_in_the_last_two_days(
    anna: Home, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    await ready(anna)
    trip = f"/api/households/{anna.id}/shopping/trip"
    assert (await anna.client.put(trip)).status_code == 204
    assert (await anna.client.delete(trip)).status_code == 204
    assert await sql(settings, "select last_trip_at is not null from households") == [(True,)]
    # The trip changed no stock. Shift it to 47 hours before the slot.
    await sql(
        settings, "update households set last_trip_at = :at", at=slot_time(3) - timedelta(hours=47)
    )

    await dropped_after(sessions, pushes, settings)


def book_slowly(settings: Settings, row: dict[str, Any], ready: threading.Event) -> None:
    """A booking that holds the household's check lock, with its row not committed for a
    second. Runs on its own loop, as the test client blocks the test's."""

    async def run() -> None:
        engine = create_async_engine(settings.database_url)
        try:
            async with engine.begin() as booking:
                await booking.execute(
                    text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                    {"key": f"{row['household']}:first-check"},
                )
                await booking.execute(
                    text(
                        "insert into nudges (id, user_id, household_id, kind, food_id,"
                        " location_id, expires_on, due_slot, state, booked_at) values"
                        " (gen_random_uuid(), :user, :household, 'first_check', :food,"
                        " :location, :expires, :slot, 'booked', now())"
                    ),
                    row,
                )
                ready.set()
                await asyncio.sleep(1)
        finally:
            await engine.dispose()

    asyncio.run(run())


async def test_muting_waits_for_a_booking_in_progress_and_cancels_it(
    anna: Home, settings: Settings
) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    me = (await anna.client.get("/api/me")).json()
    row = {
        "user": me["id"],
        "household": anna.id,
        "food": skyr["food_id"],
        "location": skyr["location_id"],
        "expires": date.fromisoformat(skyr["expires_on"]),
        "slot": slot_time(3).replace(tzinfo=None),
    }
    ready = threading.Event()
    booking = threading.Thread(target=book_slowly, args=(settings, row, ready))
    booking.start()
    assert await asyncio.to_thread(ready.wait, 10)

    muted = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"notify_expiry": False}
    )
    booking.join()

    assert muted.status_code == 200
    # Muting waited for the booking to commit, and cancelled it.
    assert await sql(settings, "select state from nudges") == [("cancelled",)]


async def test_a_command_says_when_it_put_its_food_on_the_shopping_list(
    anna: Home, make_user: MakeUser
) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    ben = await join(anna, await make_user("Ben"))

    # Ben takes the last skyr out first: his command puts it on the list.
    [first] = await ben.send(command("gone", lot=skyr))
    # Anna's answer finds nothing left to take, and puts nothing on the list.
    [late] = await anna.send(command("gone", lot=skyr))

    assert (first["status"], first.get("listed")) == ("applied", True)
    assert (late["status"], late.get("listed", False)) == ("applied", False)


async def test_a_check_leaves_a_later_empty_slot_to_its_own_reminder(
    anna: Home, sessions: Sessions, pushes: FakePush
) -> None:
    await anna.client.put("/api/me", json={"digest_times": ["08:00", "08:10"]})
    await ready(anna)
    # At 08:12 both slots are empty: the check goes out for 08:00.
    assert await send_due_reminders(sessions, slot_time(3, minutes=12), pushes) == 1
    await anna.send(milk_due_after(anna, 3, quiet_since=slot_time(3)))

    # Milk added at 08:15 still gets the 08:10 reminder.
    assert await send_due_reminders(sessions, slot_time(3, minutes=27), pushes) == 1

    assert tags(pushes) == ["check", "digest"]


async def test_a_booking_whose_time_left_the_reminder_times_asks_for_a_new_one(
    anna: Home,
) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    await booked(anna, skyr)

    await anna.client.put("/api/me", json={"digest_times": ["12:00"]})
    moved = await first_check(anna)
    assert (moved["status"], moved["time"], moved["times"], moved["stale"]) == (
        "booked",
        "08:00",
        ["12:00"],
        True,
    )
    # Changing only the day keeps the old time, which is no longer offered.
    other_day = await book(anna, skyr, day=4, clock="08:00")
    assert other_day.json()["detail"] == "first_check_unavailable"

    await booked(anna, skyr, clock="12:00")
    assert (await first_check(anna))["stale"] is False


async def test_a_retried_command_hears_that_it_put_its_food_on_the_list(anna: Home) -> None:
    skyr = lot(anna)
    await stocked(anna, skyr)
    gone = command("gone", lot=skyr)

    [first] = await anna.send(gone)
    # The answer got lost, and the outbox sends the same command again.
    [again] = await anna.send(gone)

    assert (first["status"], first.get("listed")) == ("applied", True)
    assert (again["status"], again.get("listed")) == ("duplicate", True)
