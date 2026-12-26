"""The fridge check reminder a member asks for after a shop, at a time they choose."""

from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import Response

from speis.domain import LocationKind
from speis.households.check_reminder import next_reminder_time
from speis.notifications.digest import Check, DigestLot, requested_check
from speis.notifications.push import Push, Sessions
from speis.notifications.reminders import send_due_reminders
from speis.notifications.requested_checks import send_requested_checks
from speis.notifications.schedule import send_due
from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import CREAM, MILK, PUDDING, Home, command, join, signed_up

BERLIN = ZoneInfo("Europe/Berlin")
TODAY = date(2026, 12, 8)


def lot(
    name: str, *, seen_days_ago: int, kind: LocationKind = "fridge", expires_in: int = 30
) -> DigestLot:
    return DigestLot(
        name=name,
        expires_on=TODAY + timedelta(days=expires_in),
        date_kind="best_before",
        confirmed_on=TODAY - timedelta(days=seen_days_ago),
        location_kind=kind,
        predicted_days=7,
    )


@pytest.mark.parametrize(
    ("lots", "expected"),
    [
        pytest.param(
            [lot("Butter", seen_days_ago=8), lot("Milch", seen_days_ago=12)],
            Check(count=2, first="Milch"),
            id="names-the-lot-most-in-doubt",
        ),
        pytest.param(
            [lot("Milch", seen_days_ago=12), lot("Butter", seen_days_ago=5)],
            Check(count=2, first="Milch"),
            id="counts-what-the-check-on-the-phone-asks",
        ),
        pytest.param([lot("Butter", seen_days_ago=5)], None, id="nothing-in-real-doubt"),
        pytest.param([lot("Milch", seen_days_ago=0)], None, id="seen-today"),
        pytest.param([lot("Milch", seen_days_ago=12, expires_in=-1)], None, id="past-its-date"),
        pytest.param(
            [lot("Erbsen", seen_days_ago=300, kind="freezer")], None, id="only-the-freezer"
        ),
        pytest.param([], None, id="nothing-in-stock"),
    ],
)
def test_a_requested_check_says_what_the_check_would_ask(
    lots: list[DigestLot], expected: Check | None
) -> None:
    assert requested_check(lots, TODAY) == expected


@pytest.mark.parametrize(
    ("clock", "expected"),
    [
        pytest.param(time(7, 59), datetime(2026, 12, 8, 8), id="later-today"),
        pytest.param(time(8), datetime(2026, 12, 8, 17), id="not-the-one-right-now"),
        pytest.param(time(17, 30), datetime(2026, 12, 9, 8), id="tomorrow-morning"),
    ],
)
def test_the_next_reminder_time_is_the_first_one_still_ahead(
    clock: time, expected: datetime
) -> None:
    now = datetime.combine(TODAY, clock, BERLIN)

    assert next_reminder_time([time(8), time(17)], now) == expected.replace(tzinfo=BERLIN)


def now() -> datetime:
    """In UTC, as an hour ahead on Berlin's clock is no hour later while the clocks change."""
    return datetime.now(UTC)


def old(home: Home, food: str = MILK, **fields: Any) -> dict[str, Any]:
    """A lot without a date that nobody has looked at for three weeks."""
    return home.add(
        food, occurred_at=(now() - timedelta(days=20)).isoformat(), expires_on=None, **fields
    )


async def ask(home: Home, **body: Any) -> Response:
    return await home.client.post(f"/api/households/{home.id}/check-reminder", json=body)


async def booked(home: Home, hours: float = 1) -> datetime:
    at = now() + timedelta(hours=hours)
    assert (await ask(home, at=at.isoformat())).status_code == 200
    return at


async def remind_at(home: Home) -> datetime | None:
    me = (await home.client.get("/api/me")).json()
    [value] = [h["check_remind_at"] for h in me["households"] if h["id"] == home.id]
    return None if value is None else datetime.fromisoformat(value)


async def english(make_user: MakeUser) -> Home:
    """Anna, reading English, with a phone and two fridge lots in doubt."""
    anna = await Home.of(await make_user("Anna", locale="en"))
    await signed_up(anna)
    await anna.send(old(anna, MILK), old(anna, CREAM))
    return anna


async def test_a_member_books_one_reminder_and_a_later_one_replaces_it(anna: Home) -> None:
    await signed_up(anna)
    at = now() + timedelta(hours=1)

    first = await ask(anna, at=at.isoformat())
    later = await booked(anna, hours=3)

    assert first.json()["households"][0]["check_remind_at"] is not None
    assert await remind_at(anna) == later


async def test_the_next_reminder_books_the_members_next_daily_time(anna: Home) -> None:
    await signed_up(anna)

    response = await ask(anna, next_reminder=True)

    assert response.status_code == 200
    at = await remind_at(anna)
    assert at is not None
    assert at.astimezone(BERLIN).time() == time(8)
    assert timedelta(0) < at - now() <= timedelta(hours=25)


async def test_cancelling_takes_the_reminder_back(anna: Home) -> None:
    await signed_up(anna)
    await booked(anna)

    cancelled = await anna.client.delete(f"/api/households/{anna.id}/check-reminder")
    again = await anna.client.delete(f"/api/households/{anna.id}/check-reminder")

    assert (cancelled.status_code, again.status_code) == (200, 200)
    assert await remind_at(anna) is None


@pytest.mark.parametrize("ahead", [timedelta(days=3), timedelta(days=6, hours=23)])
async def test_a_member_can_book_a_reminder_up_to_seven_days_ahead(
    anna: Home, ahead: timedelta
) -> None:
    await signed_up(anna)
    at = now() + ahead

    response = await ask(anna, at=at.isoformat())

    assert response.status_code == 200
    assert await remind_at(anna) == at


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(lambda: {}, id="no-time"),
        pytest.param(lambda: {"at": (now() - timedelta(minutes=1)).isoformat()}, id="past"),
        pytest.param(
            lambda: {"at": (now() + timedelta(days=7, minutes=1)).isoformat()},
            id="more-than-seven-days",
        ),
        pytest.param(
            lambda: {"at": (now() + timedelta(hours=1)).isoformat(), "next_reminder": True},
            id="both",
        ),
        pytest.param(
            lambda: {"at": (now() + timedelta(hours=1)).replace(tzinfo=None).isoformat()},
            id="no-offset",
        ),
    ],
)
async def test_a_time_that_is_not_within_the_next_seven_days_is_refused(
    anna: Home, body: Any
) -> None:
    await signed_up(anna)

    refused = await ask(anna, **body())

    assert (refused.status_code, refused.json()["detail"]) == (400, "check_reminder_time")
    assert await remind_at(anna) is None


async def test_without_a_phone_there_is_nothing_to_book(anna: Home) -> None:
    refused = await ask(anna, next_reminder=True)

    assert (refused.status_code, refused.json()["detail"]) == (400, "check_reminder_no_phone")


async def test_a_member_whose_reminders_are_paused_cannot_book_one(anna: Home) -> None:
    await signed_up(anna)
    assert (await anna.client.put("/api/me", json={"pause_reminders": True})).is_success

    refused = await ask(anna, next_reminder=True)

    assert (refused.status_code, refused.json()["detail"]) == (409, "check_reminder_paused")


async def test_the_reminder_goes_out_once_at_its_time(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    at = await booked(anna)

    early = await send_requested_checks(sessions, at - timedelta(minutes=1), pushes)
    on_time = await send_requested_checks(sessions, at, pushes)
    again = await send_requested_checks(sessions, at + timedelta(minutes=15), pushes)

    assert (early, on_time, again) == (0, 1, 0)
    assert [push for _, push in pushes.sent] == [
        Push(
            title="Fridge check",
            body="Is Cream still there? 2 items to check.",
            url=f"/h/{anna.id}/check",
            tag=f"check:{anna.id}",
        )
    ]
    assert await remind_at(anna) is None


async def test_only_the_member_who_asked_is_reminded(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    ben = await join(anna, await make_user("Ben"))
    asked = await signed_up(ben)
    at = await booked(ben)

    assert await send_requested_checks(sessions, at, pushes) == 1
    assert [endpoint for endpoint, _ in pushes.sent] == [asked]


async def test_a_reminder_due_with_an_expiry_warning_arrives_as_one_push(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    at = (await booked(anna)).astimezone(BERLIN)
    # Her daily reminder falls on the same minute, and the pudding expires that day.
    await anna.client.put("/api/me", json={"digest_times": [at.strftime("%H:%M")]})
    await anna.send(
        anna.add(
            PUDDING,
            occurred_at=now().isoformat(),
            expires_on=at.date().isoformat(),
        )
    )

    assert await send_due(sessions, at, pushes) == 1
    assert await send_due(sessions, at + timedelta(minutes=15), pushes) == 0
    slot = at.replace(tzinfo=None).isoformat(timespec="minutes")
    assert [push for _, push in pushes.sent] == [
        Push(
            title="Eat soon",
            body="Protein pudding expires today. Also: is Cream still there?",
            url=f"/h/{anna.id}/check",
            tag=f"digest:{anna.id}:{slot}",
            badge=1,
        )
    ]


async def test_the_weekly_fridge_check_waits_a_week_after_a_requested_one(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    await anna.send(old(anna, PUDDING))
    at = (await booked(anna)).astimezone(BERLIN)
    next_morning = datetime.combine(at.date() + timedelta(days=1), time(8, 30), BERLIN)

    assert await send_due(sessions, at, pushes) == 1
    assert await send_due_reminders(sessions, next_morning, pushes) == 0


async def confirm_everything(home: Home) -> None:
    seen = now().isoformat()
    await home.send(
        *(
            command("confirm", occurred_at=seen, lot=home.key(food, expires_on=None))
            for food in (MILK, CREAM)
        )
    )


async def pause(home: Home) -> None:
    assert (await home.client.put("/api/me", json={"pause_reminders": True})).is_success


async def lose_the_phone(home: Home) -> None:
    endpoint = await signed_up(home)
    removed = await home.client.request(
        "DELETE", "/api/me/push-subscriptions", json={"endpoint": endpoint}
    )
    assert removed.status_code == 204


@pytest.mark.parametrize(
    "before",
    [
        pytest.param(confirm_everything, id="someone-checked-the-fridge"),
        pytest.param(pause, id="reminders-paused"),
        pytest.param(lose_the_phone, id="no-phone-left"),
    ],
)
async def test_a_reminder_with_nothing_to_say_is_dropped(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, before: Any
) -> None:
    anna = await english(make_user)
    at = await booked(anna)
    await before(anna)

    assert await send_requested_checks(sessions, at, pushes) == 0
    assert pushes.sent == []
    assert await remind_at(anna) is None


async def test_a_reminder_three_hours_late_is_dropped(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    at = await booked(anna)

    assert await send_requested_checks(sessions, at + timedelta(hours=3), pushes) == 0
    assert pushes.sent == []
    assert await remind_at(anna) is None


async def test_a_member_with_weekly_fridge_checks_off_can_still_book_and_receive_one(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    muted = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"notify_check": False}
    )
    assert muted.status_code == 200
    at = await booked(anna)

    assert await send_requested_checks(sessions, at, pushes) == 1
    assert len(pushes.sent) == 1


async def test_turning_weekly_fridge_checks_off_keeps_a_booked_reminder(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await english(make_user)
    at = await booked(anna)

    muted = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"notify_check": False}
    )

    assert muted.status_code == 200
    assert await remind_at(anna) == at
    assert await send_requested_checks(sessions, at, pushes) == 1
    assert len(pushes.sent) == 1


async def test_after_shop_preferences_default_and_update(anna: Home) -> None:
    initial = (await anna.client.get("/api/me")).json()["households"][0]
    assert initial["show_after_shop"] is True
    assert initial["check_reminder_delay_minutes"] == 60

    updated = await anna.client.patch(
        f"/api/households/{anna.id}/membership",
        json={"show_after_shop": False, "check_reminder_delay_minutes": 120},
    )
    assert updated.status_code == 200
    saved = updated.json()["households"][0]
    assert saved["show_after_shop"] is False
    assert saved["check_reminder_delay_minutes"] == 120


@pytest.mark.parametrize(
    ("minutes", "status"),
    [
        pytest.param(15, 200, id="min-bound"),
        pytest.param(1440, 200, id="max-bound"),
        pytest.param(14, 400, id="below-min"),
        pytest.param(1441, 400, id="above-max"),
    ],
)
async def test_check_reminder_delay_minutes_bounds(anna: Home, minutes: int, status: int) -> None:
    response = await anna.client.patch(
        f"/api/households/{anna.id}/membership",
        json={"check_reminder_delay_minutes": minutes},
    )
    assert response.status_code == status
    if status == 200:
        assert response.json()["households"][0]["check_reminder_delay_minutes"] == minutes
