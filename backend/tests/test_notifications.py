import asyncio
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import msgspec
import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.app import create_app
from speis.config import Settings
from speis.notifications.push import Push, Sessions
from speis.notifications.reminders import send_due_reminders
from tests.conftest import PUBLIC_URL, VAPID_PUBLIC_KEY, FakePush, MakeUser
from tests.stock_helpers import CREAM, MILK, PUDDING, SALT, Home, join
from tests.stock_helpers import command as stock_command

BERLIN = ZoneInfo("Europe/Berlin")


def at(day: date, hour: int, minute: int = 0, second: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute, second), tzinfo=BERLIN)


ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1"


def subscription(endpoint: str = ENDPOINT, p256dh: str = "key-1") -> dict[str, Any]:
    return {"endpoint": endpoint, "expirationTime": None, "keys": {"p256dh": p256dh, "auth": "a1"}}


async def subscriptions(settings: Settings) -> list[tuple[str, str, str]]:
    """Each row's owner, endpoint and p256dh key."""
    engine = create_async_engine(settings.database_url)
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "select u.display_name, s.endpoint, s.p256dh from push_subscriptions s"
                " join users u on u.id = s.user_id order by u.display_name, s.endpoint"
            )
        )
        result = [tuple(row) for row in rows]
    await engine.dispose()
    return result


async def test_the_push_key_is_the_public_vapid_key(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    response = await anna.get("/api/push/key")

    assert response.status_code == 200
    assert response.json() == {"key": VAPID_PUBLIC_KEY}


async def test_without_vapid_keys_there_is_no_push_key(settings: Settings) -> None:
    off = msgspec.structs.replace(settings, vapid_public_key=None, vapid_private_key=None)
    async with AsyncTestClient(app=create_app(off), base_url=PUBLIC_URL) as client:
        response = await client.get("/api/push/key")

    assert response.status_code == 404


async def test_a_phone_signs_up_once_and_again_with_new_keys(
    make_user: MakeUser, settings: Settings
) -> None:
    anna = await make_user("Anna")

    first = await anna.put("/api/me/push-subscriptions", json=subscription())
    again = await anna.put("/api/me/push-subscriptions", json=subscription(p256dh="key-2"))

    assert (first.status_code, again.status_code) == (204, 204)
    assert await subscriptions(settings) == [("Anna", ENDPOINT, "key-2")]


async def test_a_phone_moves_to_the_person_who_signed_up_last(
    make_user: MakeUser, settings: Settings
) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    await anna.put("/api/me/push-subscriptions", json=subscription())

    await ben.put("/api/me/push-subscriptions", json=subscription())

    assert await subscriptions(settings) == [("Ben", ENDPOINT, "key-1")]


async def test_me_counts_the_phones_that_reach_this_account(make_user: MakeUser) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    await anna.put("/api/me/push-subscriptions", json=subscription())
    assert (await anna.get("/api/me")).json()["push_devices"] == 1

    await ben.put("/api/me/push-subscriptions", json=subscription())

    assert (await anna.get("/api/me")).json()["push_devices"] == 0
    assert (await ben.get("/api/me")).json()["push_devices"] == 1


async def test_a_closed_reminder_card_stays_closed(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    assert (await anna.get("/api/me")).json()["closed_prompts"] == []

    closed = await anna.put("/api/me", json={"close_prompt": "reminder_card"})
    again = await anna.put("/api/me", json={"close_prompt": "reminder_card"})
    unknown = await anna.put("/api/me", json={"close_prompt": "anything"})

    assert closed.json()["closed_prompts"] == ["reminder_card"]
    assert again.json()["closed_prompts"] == ["reminder_card"]
    assert unknown.status_code == 400


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://push.example/1",
        "javascript:alert(1)",
        "",
        "https://127.0.0.1/push",
        "https://169.254.169.254/latest/meta-data",
        "https://[::1]/push",
        "https://localhost/push",
        "https://db/push",
        "https://printer.local/push",
        "https://user:pass@fcm.googleapis.com/fcm/send/1",
        "https://fcm.googleapis.com:8443/fcm/send/1",
    ],
)
async def test_an_endpoint_must_be_https(make_user: MakeUser, endpoint: str) -> None:
    anna = await make_user("Anna")

    response = await anna.put("/api/me/push-subscriptions", json=subscription(endpoint))

    assert response.status_code == 400


async def test_a_user_cannot_register_unbounded_push_subscriptions(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    for i in range(20):
        ok = await anna.put(
            "/api/me/push-subscriptions",
            json=subscription(f"https://fcm.googleapis.com/fcm/send/phone-{i}"),
        )
        assert ok.status_code == 204

    too_many = await anna.put(
        "/api/me/push-subscriptions",
        json=subscription("https://fcm.googleapis.com/fcm/send/phone-overflow"),
    )

    assert too_many.status_code == 409


async def test_signing_off_removes_only_the_callers_phone(
    make_user: MakeUser, settings: Settings
) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    other = "https://fcm.googleapis.com/fcm/send/phone-2"
    await anna.put("/api/me/push-subscriptions", json=subscription())
    await ben.put("/api/me/push-subscriptions", json=subscription(other))

    by_ben = await ben.request("DELETE", "/api/me/push-subscriptions", json={"endpoint": ENDPOINT})
    assert by_ben.status_code == 204
    assert await subscriptions(settings) == [("Anna", ENDPOINT, "key-1"), ("Ben", other, "key-1")]

    by_anna = await anna.request(
        "DELETE", "/api/me/push-subscriptions", json={"endpoint": ENDPOINT}
    )
    assert by_anna.status_code == 204
    assert await subscriptions(settings) == [("Ben", other, "key-1")]


async def subscribed(home: Home, endpoint: str = ENDPOINT) -> Home:
    response = await home.client.put("/api/me/push-subscriptions", json=subscription(endpoint))
    assert response.status_code == 204
    return home


async def digest_history(settings: Settings) -> list[tuple[datetime | None, date | None]]:
    engine = create_async_engine(settings.database_url)
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("select last_digest_slot, unsure_nudged_on from memberships")
        )
        result = [tuple(row) for row in rows]
    await engine.dispose()
    return result


# Anna's reminder time is 08:00 and her household is in Berlin. The lots were added on 4 December.
MORNING = datetime(2026, 12, 9, 8, 30, tzinfo=BERLIN)


async def test_a_lot_expiring_in_two_days_brings_one_reminder_that_day(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))

    first = await send_due_reminders(sessions, MORNING, pushes)
    again = await send_due_reminders(sessions, MORNING + timedelta(minutes=15), pushes)

    assert (first, again) == (1, 0)
    assert pushes.sent == [
        (
            ENDPOINT,
            Push(
                title="Bald essen",
                body="Milch läuft übermorgen ab.",
                url=f"/h/{anna.id}",
                tag=f"digest:{anna.id}:2026-12-09T08:00",
                badge=1,
            ),
        )
    ]
    assert await digest_history(settings) == [(datetime(2026, 12, 9, 8), None)]


async def test_an_overdue_lot_is_named_once_the_day_after_and_then_never_again(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    await anna.send(anna.add(MILK, expires_on="2026-12-08"))

    day_after = await send_due_reminders(sessions, MORNING, pushes)
    later = [
        await send_due_reminders(sessions, MORNING + timedelta(days=days), pushes)
        for days in (1, 2, 7)
    ]

    assert (day_after, later) == (1, [0, 0, 0])
    assert [push.body for _, push in pushes.sent] == [
        "Milch ist seit gestern drüber. Noch gut oder weg?"
    ]


async def test_a_day_with_nothing_to_say_sends_nothing_and_stays_open(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    await anna.send(anna.add(MILK, expires_on="2026-12-20"))

    assert await send_due_reminders(sessions, MORNING, pushes) == 0
    assert pushes.sent == []
    assert await digest_history(settings) == [(None, None)]


async def test_lots_nobody_has_seen_open_the_fridge_check_at_most_weekly(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.client.put("/api/me", json={"digest_times": ["08:00", "08:05"]})
    await anna.send(
        anna.add(MILK, expires_on="2027-01-04"),
        anna.add(CREAM, expires_on="2027-01-05"),
        anna.add(PUDDING, expires_on="2027-01-05"),
    )
    four_weeks_on = MORNING + timedelta(days=22)

    sent = await send_due_reminders(sessions, four_weeks_on, pushes)
    next_day = await send_due_reminders(sessions, four_weeks_on + timedelta(days=1), pushes)

    assert (sent, next_day) == (1, 0)
    assert pushes.sent == [
        (
            ENDPOINT,
            Push(
                title="Fridge check",
                body="Is Fresh milk still there? 3 items to check.",
                url=f"/h/{anna.id}/check?unsure=true",
                tag=f"digest:{anna.id}:2026-12-31T08:00",
            ),
        )
    ]
    assert await digest_history(settings) == [(datetime(2026, 12, 31, 8), date(2026, 12, 31))]


async def test_a_due_fridge_check_arrives_in_the_expiry_reminder_and_counts_as_the_weekly_one(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(MILK, expires_on="2027-01-04"),
        anna.add(CREAM, expires_on="2027-01-05"),
        anna.add(PUDDING, expires_on="2027-01-05"),
        anna.add(SALT, expires_on="2026-12-31"),
    )
    four_weeks_on = MORNING + timedelta(days=22)

    sent = await send_due_reminders(sessions, four_weeks_on, pushes)
    next_day = await send_due_reminders(sessions, four_weeks_on + timedelta(days=1), pushes)

    assert (sent, next_day) == (1, 1)
    assert [(push.body, push.url) for _, push in pushes.sent] == [
        ("Salt expires today. Also: is Fresh milk still there?", f"/h/{anna.id}"),
        ("Salt passed its date yesterday. Still good or toss it?", f"/h/{anna.id}"),
    ]
    assert await digest_history(settings) == [(datetime(2027, 1, 1, 8), date(2026, 12, 31))]


async def test_recent_confirm_by_another_member_cools_down_check_digest(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    ben = await join(anna, await make_user("Ben", locale="en"))
    later = "2027-01-05"
    await anna.send(
        anna.add(MILK, expires_on="2027-01-04"),
        anna.add(CREAM, expires_on=later),
        anna.add(PUDDING, expires_on=later),
        anna.add(SALT, expires_on="2027-03-01"),
    )
    four_weeks_on = MORNING + timedelta(days=22)
    # Ben confirmed one lot yesterday -> household cooldown suppresses Anna's check nudge today.
    yesterday = (four_weeks_on - timedelta(days=1)).isoformat()
    await ben.send(
        stock_command(
            "confirm",
            occurred_at=yesterday,
            lot={"food_id": SALT, "location_id": anna.fridge, "expires_on": "2027-03-01"},
        )
    )

    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 0
    assert pushes.sent == []
    # Two days after Ben's confirm, the cooldown expires and Anna gets the check reminder.
    assert await send_due_reminders(sessions, four_weeks_on + timedelta(days=1), pushes) == 1
    assert len(pushes.sent) == 1
    assert pushes.sent[0][1].url == f"/h/{anna.id}/check?unsure=true"


async def test_freezer_only_unsure_household_links_to_unsure_check(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(
            MILK, location_id=anna.freezer, expires_on=None, occurred_at="2025-12-01T10:00:00Z"
        ),
        anna.add(
            CREAM, location_id=anna.freezer, expires_on=None, occurred_at="2025-12-01T10:00:00Z"
        ),
        anna.add(
            PUDDING, location_id=anna.freezer, expires_on=None, occurred_at="2025-12-01T10:00:00Z"
        ),
    )
    four_weeks_on = MORNING + timedelta(days=22)

    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 1
    assert len(pushes.sent) == 1
    assert pushes.sent[0][1].url == f"/h/{anna.id}/check?unsure=true"


async def test_old_food_in_the_freezer_opens_that_freezer_at_most_monthly(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    frozen = {"location_id": anna.freezer, "occurred_at": "2026-08-01T10:00:00Z"}
    await anna.send(anna.add(MILK, expires_on="2027-06-01", **frozen))
    # Anna turns off fridge checks, keeping freezer reminders on.
    await anna.client.patch(f"/api/households/{anna.id}/membership", json={"notify_check": False})
    # Ben has the same freezer and turned freezer reminders off.
    ben = await subscribed(await Home.of(await make_user("Ben", locale="en")), "https://x.test/b")
    await ben.send(ben.add(MILK, expires_on="2027-06-01", **{**frozen, "location_id": ben.freezer}))
    await ben.client.patch(f"/api/households/{ben.id}/membership", json={"notify_freezer": False})

    sent = [
        await send_due_reminders(sessions, MORNING + timedelta(days=days), pushes)
        for days in (0, 1, 29, 30)
    ]

    assert sent == [1, 0, 0, 1]
    assert pushes.sent[0] == (
        ENDPOINT,
        Push(
            title="From the freezer",
            body="Fresh milk has been frozen for 4 months. Eat it this week?",
            url=f"/h/{anna.id}/inventory?place={anna.freezer}",
            tag=f"digest:{anna.id}:2026-12-09T08:00",
        ),
    )
    assert pushes.sent[1][1].body == "Fresh milk has been frozen for 5 months. Eat it this week?"


async def test_custom_freezer_threshold_and_cadence_drive_reminders(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(
            MILK,
            expires_on="2027-06-01",
            location_id=anna.freezer,
            occurred_at="2026-11-01T10:00:00Z",
        )
    )
    await anna.client.patch(
        f"/api/households/{anna.id}/membership",
        json={
            "notify_expiry": False,
            "notify_check": False,
            "notify_freezer": True,
            "freezer_after_months": 1,
            "freezer_every_days": 14,
        },
    )

    sent = [
        await send_due_reminders(sessions, MORNING + timedelta(days=days), pushes)
        for days in (0, 13, 14)
    ]

    assert sent == [1, 0, 1]
    assert pushes.sent[0][1].body == "Fresh milk has been frozen for 1 month. Eat it this week?"


async def test_ineffective_and_future_confirms_do_not_cool_down_check_digest(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    later = "2027-01-05"
    await anna.send(
        anna.add(MILK, expires_on="2027-01-04"),
        anna.add(CREAM, expires_on=later),
        anna.add(PUDDING, expires_on=later),
        anna.add(SALT, expires_on="2027-03-01"),
    )
    four_weeks_on = MORNING + timedelta(days=22)
    yesterday = (four_weeks_on - timedelta(days=1)).isoformat()
    future = (four_weeks_on + timedelta(days=30)).isoformat()
    await anna.send(
        # No-op confirm on a missing lot (units == 0)
        stock_command(
            "confirm",
            occurred_at=yesterday,
            lot={"food_id": SALT, "location_id": anna.pantry, "expires_on": "2027-03-01"},
        ),
        # Future-dated confirm on an existing lot (occurred_at > now)
        stock_command(
            "confirm",
            occurred_at=future,
            lot={"food_id": SALT, "location_id": anna.fridge, "expires_on": "2027-03-01"},
        ),
    )

    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 1
    assert len(pushes.sent) == 1
    assert pushes.sent[0][1].url == f"/h/{anna.id}/check?unsure=true"


async def test_outside_the_three_hours_after_the_time_nothing_is_sent(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))

    early = await send_due_reminders(sessions, MORNING - timedelta(minutes=31), pushes)
    late = await send_due_reminders(sessions, MORNING + timedelta(hours=2, minutes=30), pushes)

    assert (early, late) == (0, 0)
    assert pushes.sent == []


async def test_a_phone_the_push_service_forgot_is_dropped(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    other = "https://fcm.googleapis.com/fcm/send/phone-2"
    anna = await subscribed(await subscribed(await Home.of(await make_user("Anna"))), other)
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))
    pushes.answers[ENDPOINT] = "gone"

    await send_due_reminders(sessions, MORNING, pushes)

    assert sorted(endpoint for endpoint, _ in pushes.sent) == [ENDPOINT, other]
    assert await subscriptions(settings) == [("Anna", other, "key-1")]


async def test_a_member_without_a_phone_signed_up_gets_nothing(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await Home.of(await make_user("Anna"))
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))

    assert await send_due_reminders(sessions, MORNING, pushes) == 0
    assert await digest_history(settings) == [(None, None)]


@pytest.mark.parametrize(("status", "expected"), [(201, "sent"), (302, "failed"), (410, "gone")])
async def test_push_contacts_only_the_validated_address(
    monkeypatch: pytest.MonkeyPatch, status: int, expected: str, caplog: pytest.LogCaptureFixture
) -> None:
    from unittest.mock import MagicMock

    from speis.db.models import PushSubscription
    from speis.notifications import push
    from tests.conftest import VAPID_PRIVATE_KEY

    resolver = MagicMock(return_value=[(2, 1, 6, "", ("8.8.8.8", 443))])
    monkeypatch.setattr(push.socket, "getaddrinfo", resolver)
    pool = MagicMock()
    monkeypatch.setattr(push.urllib3, "HTTPSConnectionPool", pool)
    post = pool.return_value.__enter__.return_value.urlopen
    post.return_value.status = status

    post.return_value.data = b"private-response"
    sender = push.WebPush(VAPID_PRIVATE_KEY, PUBLIC_URL)
    device = PushSubscription(
        endpoint=ENDPOINT, auth="YWFhYWFhYWFhYWFhYWFhYQ", p256dh=VAPID_PUBLIC_KEY
    )
    result = await sender(device, Push("Title", "Text", "/", "notice"))
    assert result == expected
    assert resolver.call_count == post.call_count == 1
    assert pool.call_args.args == ("8.8.8.8",)
    assert pool.call_args.kwargs["server_hostname"] == "fcm.googleapis.com"
    assert pool.call_args.kwargs["assert_hostname"] == "fcm.googleapis.com"
    assert post.call_args.kwargs["redirect"] is False
    assert isinstance(post.call_args.kwargs["body"], bytes)
    assert b"Title" not in post.call_args.kwargs["body"]
    assert post.call_args.kwargs["headers"]["Host"] == "fcm.googleapis.com"
    assert "private-response" not in caplog.text and "phone-1" not in caplog.text


@pytest.mark.parametrize(("left", "expected"), [(-1, "expired"), (0, "expired"), (90, "sent")])
async def test_push_rechecks_its_deadline_right_before_sending(
    monkeypatch: pytest.MonkeyPatch, left: int, expected: str
) -> None:
    from unittest.mock import MagicMock

    from speis.db.models import PushSubscription
    from speis.notifications import push
    from tests.conftest import VAPID_PRIVATE_KEY

    monkeypatch.setattr(
        push.socket, "getaddrinfo", MagicMock(return_value=[(2, 1, 6, "", ("8.8.8.8", 443))])
    )
    pool = MagicMock()
    monkeypatch.setattr(push.urllib3, "HTTPSConnectionPool", pool)
    post = pool.return_value.__enter__.return_value.urlopen
    post.return_value.status = 201
    sender = push.WebPush(VAPID_PRIVATE_KEY, PUBLIC_URL)
    device = PushSubscription(
        endpoint=ENDPOINT, auth="YWFhYWFhYWFhYWFhYWFhYQ", p256dh=VAPID_PUBLIC_KEY
    )
    deadline = datetime.now(UTC) + timedelta(seconds=left, milliseconds=500)
    check = Push("Noch Skyr da?", "Vor dem Einkauf kurz prüfen", "/", "check", None, deadline)

    result = await sender(device, check)

    assert result == expected
    if expected == "expired":
        assert post.call_count == 0
    else:
        headers = {k.lower(): v for k, v in post.call_args.kwargs["headers"].items()}
        assert 0 < int(headers["ttl"]) <= left


def test_push_refuses_mixed_dns_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    from speis.notifications import push

    monkeypatch.setattr(
        push.socket,
        "getaddrinfo",
        lambda *a, **k: [(2, 1, 6, "", ("8.8.8.8", 443)), (2, 1, 6, "", ("127.0.0.1", 443))],
    )
    assert push._public_address("push.example") is None


async def test_reminders_follow_the_main_household_after_joining_another(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    ben = await Home.of(await make_user("Ben"))
    joined = await join(ben, anna.client)
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))
    await ben.send(ben.add(CREAM, expires_on="2026-12-11"))

    assert await send_due_reminders(sessions, MORNING, pushes) == 1
    assert [(endpoint, push.url) for endpoint, push in pushes.sent] == [(ENDPOINT, f"/h/{anna.id}")]

    changed = await anna.client.put("/api/me", json={"main_household_id": joined.id})
    assert changed.status_code == 200
    assert {h["id"]: h["notify_expiry"] for h in changed.json()["households"]} == {
        anna.id: False,
        joined.id: True,
    }

    assert await send_due_reminders(sessions, MORNING + timedelta(days=2), pushes) == 1
    assert [(endpoint, push.url) for endpoint, push in pushes.sent[1:]] == [
        (ENDPOINT, f"/h/{joined.id}")
    ]


async def test_expiry_overrides_are_per_household_and_reopt_in_restores_the_default(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    main = await subscribed(await Home.of(await make_user("Anna")))
    created = await main.client.post("/api/households", json={"name": "Cabin"})
    assert created.status_code == 201
    cabin = await Home.of(main.client, created.json()["id"])
    await main.send(main.add(MILK, expires_on="2026-12-11"))
    await cabin.send(cabin.add(CREAM, expires_on="2026-12-11"))

    async def patch_membership(home: Home, **settings: bool) -> dict[str, tuple[bool, bool]]:
        response = await home.client.patch(f"/api/households/{home.id}/membership", json=settings)
        assert response.status_code == 200
        return {
            h["id"]: (h["notify_expiry"], h["notify_trips"]) for h in response.json()["households"]
        }

    assert await patch_membership(main, notify_expiry=False) == {
        main.id: (False, True),
        cabin.id: (False, True),
    }
    assert await patch_membership(cabin, notify_expiry=True, notify_trips=False) == {
        main.id: (False, True),
        cabin.id: (True, False),
    }
    for home in (cabin, main):
        response = await main.client.put("/api/me", json={"main_household_id": home.id})
        assert response.status_code == 200
    assert await patch_membership(main) == {main.id: (False, True), cabin.id: (True, False)}

    assert await send_due_reminders(sessions, MORNING, pushes) == 1
    assert [push.url for _, push in pushes.sent] == [f"/h/{cabin.id}"]

    assert await patch_membership(main, notify_expiry=True) == {
        main.id: (True, True),
        cabin.id: (True, False),
    }
    assert await patch_membership(cabin, notify_expiry=False) == {
        main.id: (True, True),
        cabin.id: (False, False),
    }
    assert await send_due_reminders(sessions, MORNING, pushes) == 1
    assert [push.url for _, push in pushes.sent[1:]] == [f"/h/{main.id}"]

    assert (
        await main.client.put("/api/me", json={"main_household_id": cabin.id})
    ).status_code == 200
    assert await send_due_reminders(sessions, MORNING + timedelta(days=2), pushes) == 1
    assert [push.url for _, push in pushes.sent[2:]] == [f"/h/{cabin.id}"]


async def test_workers_claim_every_due_time_once(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    other = "https://fcm.googleapis.com/fcm/send/phone-2"
    ben = await subscribed(await join(anna, await make_user("Ben")), other)
    enabled = await ben.client.patch(
        f"/api/households/{ben.id}/membership", json={"notify_expiry": True}
    )
    assert enabled.status_code == 200
    await anna.client.put("/api/me", json={"digest_times": ["08:29", "08:30", "17:00"]})
    await anna.send(anna.add(MILK, expires_on="2026-12-11"))

    counts = await asyncio.gather(
        *(send_due_reminders(sessions, MORNING, pushes) for _ in range(2))
    )
    assert sum(counts) == 3
    assert await send_due_reminders(sessions, MORNING, pushes) == 0
    assert await send_due_reminders(sessions, MORNING.replace(hour=17), pushes) == 1
    assert [endpoint for endpoint, _ in pushes.sent].count(other) == 1
    assert len({push.tag for endpoint, push in pushes.sent if endpoint == ENDPOINT}) == 3


async def test_notify_check_and_notify_expiry_control_reminders_independently(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(MILK, expires_on="2027-01-01"),
        anna.add(CREAM, expires_on="2027-01-05"),
        anna.add(PUDDING, expires_on="2027-01-05"),
    )
    four_weeks_on = MORNING + timedelta(days=22)

    # notify_expiry=False, notify_check=True -> still sends Check (not Expiring)
    res = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"notify_expiry": False, "notify_check": True}
    )
    assert res.status_code == 200
    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 1
    assert [push.url for _, push in pushes.sent] == [f"/h/{anna.id}/check?unsure=true"]

    # notify_expiry=True, notify_check=False -> suppresses Check when nothing expires soon
    ben = await subscribed(await Home.of(await make_user("Ben", locale="en")))
    await ben.send(
        ben.add(MILK, expires_on="2027-01-10"),
        ben.add(CREAM, expires_on="2027-01-10"),
        ben.add(PUDDING, expires_on="2027-01-10"),
    )
    res = await ben.client.patch(
        f"/api/households/{ben.id}/membership", json={"notify_expiry": True, "notify_check": False}
    )
    assert res.status_code == 200
    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 0

    # notify_expiry=False, notify_check=False -> sends neither Expiring nor Check
    clara = await subscribed(await Home.of(await make_user("Clara", locale="en")))
    await clara.send(
        clara.add(MILK, expires_on="2027-01-01"),
        clara.add(CREAM, expires_on="2027-01-05"),
        clara.add(PUDDING, expires_on="2027-01-05"),
    )
    res = await clara.client.patch(
        f"/api/households/{clara.id}/membership",
        json={"notify_expiry": False, "notify_check": False},
    )
    assert res.status_code == 200
    assert await send_due_reminders(sessions, four_weeks_on, pushes) == 0


async def test_expiry_warning_days_default_custom_and_validation(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna")))
    me = (await anna.client.get("/api/me")).json()
    assert me["households"][0]["expiry_warning_days"] == [2, 0, -1]

    # Deduplicates and sorts descending.
    updated = await anna.client.patch(
        f"/api/households/{anna.id}/membership",
        json={"expiry_warning_days": [1, 7, 1, -1]},
    )
    assert updated.status_code == 200
    assert updated.json()["households"][0]["expiry_warning_days"] == [7, 1, -1]

    # Validation rejects empty and out-of-range values.
    for bad in ([], [-2], [31]):
        rejected = await anna.client.patch(
            f"/api/households/{anna.id}/membership",
            json={"expiry_warning_days": bad},
        )
        assert rejected.status_code == 400

    # Reminder uses the member's custom days (7 days before 2026-12-16 is 2026-12-09).
    await anna.send(anna.add(MILK, expires_on="2026-12-16"))
    assert await send_due_reminders(sessions, MORNING, pushes) == 1
    assert [push.body for _, push in pushes.sent] == ["Milch läuft in 7 Tagen ab."]


@pytest.mark.parametrize("bad_days", [0, -1, 61])
async def test_check_every_days_rejects_out_of_range_values(anna: Home, bad_days: int) -> None:
    res = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"check_every_days": bad_days}
    )
    assert res.status_code == 400


async def test_custom_check_every_days_controls_cadence(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(MILK, expires_on=None),
        anna.add(CREAM, expires_on=None),
        anna.add(PUDDING, expires_on=None),
    )
    updated = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"check_every_days": 3}
    )
    assert updated.status_code == 200
    assert updated.json()["households"][0]["check_every_days"] == 3

    start = MORNING + timedelta(days=22)
    assert await send_due_reminders(sessions, start, pushes) == 1
    assert await send_due_reminders(sessions, start + timedelta(days=2), pushes) == 0
    assert await send_due_reminders(sessions, start + timedelta(days=3), pushes) == 1

    slower = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"check_every_days": 14}
    )
    assert slower.status_code == 200
    assert await send_due_reminders(sessions, start + timedelta(days=10), pushes) == 0
    assert await send_due_reminders(sessions, start + timedelta(days=17), pushes) == 1


async def test_unbundled_fridge_check_sends_two_pushes_with_distinct_tags(
    make_user: MakeUser, sessions: Sessions, pushes: FakePush, settings: Settings
) -> None:
    anna = await subscribed(await Home.of(await make_user("Anna", locale="en")))
    await anna.send(
        anna.add(MILK, expires_on="2027-01-04"),
        anna.add(CREAM, expires_on="2027-01-05"),
        anna.add(PUDDING, expires_on="2027-01-05"),
        anna.add(SALT, expires_on="2026-12-31"),
    )
    updated = await anna.client.patch(
        f"/api/households/{anna.id}/membership", json={"combine_check_with_expiry": False}
    )
    assert updated.status_code == 200
    assert updated.json()["households"][0]["combine_check_with_expiry"] is False

    four_weeks_on = MORNING + timedelta(days=22)
    sent = await send_due_reminders(sessions, four_weeks_on, pushes)
    next_day = await send_due_reminders(sessions, four_weeks_on + timedelta(days=1), pushes)

    assert (sent, next_day) == (2, 1)
    assert [(push.body, push.url, push.tag) for _, push in pushes.sent] == [
        ("Salt expires today.", f"/h/{anna.id}", f"reminder:{anna.id}"),
        (
            "Is Fresh milk still there? 4 items to check.",
            f"/h/{anna.id}/check?unsure=true",
            f"check:{anna.id}",
        ),
        (
            "Salt passed its date yesterday. Still good or toss it?",
            f"/h/{anna.id}",
            f"digest:{anna.id}:2027-01-01T08:00",
        ),
    ]
    assert await digest_history(settings) == [(datetime(2027, 1, 1, 8), date(2026, 12, 31))]
