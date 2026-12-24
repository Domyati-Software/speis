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
from speis.domain import DateKind, Locale
from speis.notifications.digest import (
    Check,
    Digest,
    DigestLot,
    Expiring,
    FrozenLong,
    digest,
    due_slots,
)
from speis.notifications.push import Push, Sessions, message_badge, message_push
from speis.notifications.reminders import send_due_reminders
from speis.notifications.text import (
    TEXTS,
    CheckRequested,
    FoodName,
    ForwardingRequested,
    Message,
    ReceiptArrived,
    TripStarted,
    render,
)
from tests.conftest import PUBLIC_URL, VAPID_PUBLIC_KEY, FakePush, MakeUser
from tests.stock_helpers import CREAM, MILK, PUDDING, SALT, Home, join
from tests.stock_helpers import command as stock_command

TODAY = date(2026, 12, 8)
BERLIN = ZoneInfo("Europe/Berlin")


def lot(
    name: str = "Joghurt",
    *,
    expires_in: int | None = None,
    kind: DateKind = "best_before",
    seen_days_ago: int = 0,
    opened_days_ago: int | None = None,
    opened_days: int | None = None,
    predicted_days: int | None = None,
    cadence_days: int | None = None,
    frozen_days_ago: int | None = None,
) -> DigestLot:
    return DigestLot(
        name=name,
        expires_on=None if expires_in is None else TODAY + timedelta(days=expires_in),
        date_kind=kind,
        confirmed_on=TODAY - timedelta(days=seen_days_ago),
        opened_on=None if opened_days_ago is None else TODAY - timedelta(days=opened_days_ago),
        opened_days=opened_days,
        predicted_days=predicted_days,
        cadence_days=cadence_days,
        location_id="chest" if frozen_days_ago is not None else "fridge",
        frozen_on=None if frozen_days_ago is None else TODAY - timedelta(days=frozen_days_ago),
    )


def unsure_lots(count: int) -> list[DigestLot]:
    return [lot(f"Old {n}", seen_days_ago=22) for n in range(count)]


@pytest.mark.parametrize(
    ("lots", "expected"),
    [
        pytest.param(
            [lot("Brot", expires_in=2)],
            Expiring(1, "Brot", "in_two_days", "best_before"),
            id="two-days-before",
        ),
        pytest.param(
            [lot("Brot", expires_in=0)], Expiring(1, "Brot", "today", "best_before"), id="day-of"
        ),
        pytest.param(
            [lot("Brot", expires_in=-1)],
            Expiring(1, "Brot", "yesterday", "best_before"),
            id="day-after",
        ),
        pytest.param([lot("Brot", expires_in=-2)], None, id="two-days-overdue-is-silent"),
        pytest.param([lot("Brot", expires_in=-30)], None, id="long-overdue-is-silent"),
        pytest.param([lot("Brot", expires_in=1)], None, id="day-before-is-silent"),
        pytest.param([lot("Brot", expires_in=3)], None, id="three-days-ahead-is-silent"),
        pytest.param([lot("Brot")], None, id="undated"),
        pytest.param(
            [
                lot("Alt", expires_in=-5),
                lot("Gestern", expires_in=-1),
                lot("Heute", expires_in=0),
                lot("Morgen", expires_in=1),
                lot("Übermorgen", expires_in=2),
                lot("Später", expires_in=3),
            ],
            Expiring(3, "Gestern", "yesterday", "best_before"),
            id="overdue-and-due-count-only-the-window",
        ),
        pytest.param(
            [lot("Alt", expires_in=-2), lot("Milch", expires_in=2)],
            Expiring(1, "Milch", "in_two_days", "best_before"),
            id="old-overdue-never-takes-first",
        ),
        pytest.param(
            [
                lot("Joghurt", expires_in=-1, kind="best_before"),
                lot("Hähnchen", expires_in=2, kind="use_by"),
                lot("Hack", expires_in=0, kind="use_by"),
            ],
            Expiring(3, "Hack", "today", "use_by"),
            id="use-by-first-then-earlier-date",
        ),
        pytest.param(
            [lot("Joghurt", expires_in=-1), lot("Hähnchen", expires_in=2, kind="use_by")],
            Expiring(2, "Hähnchen", "in_two_days", "use_by"),
            id="use-by-in-two-days-beats-best-before-yesterday",
        ),
        pytest.param(
            [lot("Hack", expires_in=-2, kind="use_by"), lot("Joghurt", expires_in=0)],
            Expiring(1, "Joghurt", "today", "best_before"),
            id="old-overdue-use-by-is-silent-too",
        ),
        pytest.param(
            [lot("Joghurt", expires_in=0), lot("Hack", expires_in=-1, kind="use_by")],
            Expiring(2, "Hack", "yesterday", "use_by"),
            id="use-by-yesterday-comes-first-and-keeps-its-kind",
        ),
    ],
)
def test_a_lot_is_named_two_days_before_on_and_the_day_after_its_date(
    lots: list[DigestLot], expected: Digest | None
) -> None:
    assert digest(lots, TODAY, None) == expected


def test_a_lot_is_named_on_exactly_three_days() -> None:
    bread = lot("Brot", expires_in=0)
    named = [
        offset
        for offset in range(-10, 11)
        if digest([bread], TODAY + timedelta(days=offset), None) is not None
    ]

    # Offsets of today from the date: two days before it, the date, the day after.
    assert named == [-2, 0, 1]


def test_an_old_overdue_lot_leaves_room_for_the_fridge_check() -> None:
    assert isinstance(digest([*unsure_lots(3), lot("Alt", expires_in=-2)], TODAY, None), Check)


def test_a_due_fridge_check_rides_along_with_expiring_lots() -> None:
    assert digest([*unsure_lots(4), lot("Milch", expires_in=2)], TODAY, None) == Expiring(
        1, "Milch", "in_two_days", "best_before", also="Old 0"
    )


def test_the_fridge_check_that_rides_along_names_a_lot_the_warning_does_not() -> None:
    salt = lot("Salz", expires_in=0, seen_days_ago=40)

    assert digest([salt, *unsure_lots(2)], TODAY, None) == Expiring(
        1, "Salz", "today", "best_before", also="Old 0"
    )
    assert digest([salt, lot("Brot", expires_in=0, seen_days_ago=30)], TODAY, None) == Expiring(
        2, "Salz", "today", "best_before"
    )


@pytest.mark.parametrize(
    ("unsure", "nudged_days_ago", "checked_days_ago"),
    [
        pytest.param(2, None, None, id="fewer-than-three-unsure"),
        pytest.param(4, 6, None, id="nudged-this-week"),
        pytest.param(4, None, 1, id="someone-checked-yesterday"),
    ],
)
def test_a_fridge_check_that_is_not_due_does_not_ride_along(
    unsure: int, nudged_days_ago: int | None, checked_days_ago: int | None
) -> None:
    nudged = None if nudged_days_ago is None else TODAY - timedelta(days=nudged_days_ago)
    checked = None if checked_days_ago is None else TODAY - timedelta(days=checked_days_ago)
    lots = [*unsure_lots(unsure), lot("Milch", expires_in=0)]

    assert digest(lots, TODAY, nudged, checked) == Expiring(1, "Milch", "today", "best_before")


def test_digest_respects_include_expiry_and_include_check_independently() -> None:
    both = [*unsure_lots(3), lot("Milch", expires_in=2)]

    assert digest(both, TODAY, None, include_expiry=False, include_check=True) == Check(
        count=3, first="Old 0"
    )
    assert digest(both, TODAY, None, include_expiry=True, include_check=False) == Expiring(
        1, "Milch", "in_two_days", "best_before"
    )
    assert digest(unsure_lots(3), TODAY, None, include_expiry=True, include_check=False) is None
    assert digest(both, TODAY, None, include_expiry=False, include_check=False) is None


def test_three_unsure_lots_send_a_check_naming_highest_drift() -> None:
    lots = [
        lot("Old 0", seen_days_ago=22),
        lot("Milk", seen_days_ago=8, opened_days_ago=8, opened_days=4),
        lot("Old 1", seen_days_ago=25),
        lot("Mustard", seen_days_ago=22, predicted_days=365),
        lot("Fresh"),
    ]
    assert digest(lots, TODAY, None) == Check(count=3, first="Milk")


def test_a_lot_below_drift_threshold_is_not_unsure() -> None:
    lots = [*unsure_lots(2), lot("Edge", seen_days_ago=20)]

    assert digest(lots, TODAY, None) is None


def test_fewer_than_three_unsure_lots_send_nothing() -> None:
    assert digest(unsure_lots(2), TODAY, None) is None


@pytest.mark.parametrize(("nudged_days_ago", "sends"), [(6, False), (7, True)])
def test_unsure_nudges_wait_a_week(nudged_days_ago: int, sends: bool) -> None:
    nudged_on = TODAY - timedelta(days=nudged_days_ago)

    assert (digest(unsure_lots(3), TODAY, nudged_on) is not None) is sends


@pytest.mark.parametrize(
    ("checked_days_ago", "sends"), [(-1, True), (0, False), (1, False), (2, True)]
)
def test_household_check_cooldown_waits_two_days(checked_days_ago: int, sends: bool) -> None:
    checked_on = TODAY - timedelta(days=checked_days_ago)

    assert (digest(unsure_lots(3), TODAY, None, checked_on) is not None) is sends


@pytest.mark.parametrize(
    ("lots", "expected"),
    [
        pytest.param([lot("Brot", frozen_days_ago=90)], None, id="three-months-are-fine"),
        pytest.param(
            [lot("Brot", frozen_days_ago=91)],
            FrozenLong(1, "Brot", 3, "chest"),
            id="a-day-over-three-months",
        ),
        pytest.param(
            [
                lot("Hack", frozen_days_ago=100),
                lot("Brot", frozen_days_ago=200),
                lot("Hack", frozen_days_ago=95),
                lot("Erbsen", frozen_days_ago=30),
                lot("Senf", seen_days_ago=10),
            ],
            FrozenLong(2, "Brot", 6, "chest"),
            id="names-the-longest-frozen-and-counts-each-food-once",
        ),
    ],
)
def test_food_frozen_for_over_three_months_is_worth_a_reminder(
    lots: list[DigestLot], expected: Digest | None
) -> None:
    assert digest(lots, TODAY, None) == expected


@pytest.mark.parametrize(
    ("days", "sends"),
    [
        pytest.param({"frozen_nudged_on": 29}, False, id="named-under-a-month-ago"),
        pytest.param({"frozen_nudged_on": 30}, True, id="named-a-month-ago"),
        pytest.param({"unsure_nudged_on": 6}, False, id="fridge-check-under-a-week-ago"),
        pytest.param({"unsure_nudged_on": 7}, True, id="fridge-check-a-week-ago"),
        pytest.param({"household_checked_on": 1}, False, id="someone-checked-yesterday"),
    ],
)
def test_the_freezer_reminder_comes_at_most_monthly_and_never_in_a_week_with_a_check(
    days: dict[str, int], sends: bool
) -> None:
    said = {name: TODAY - timedelta(days=ago) for name, ago in days.items()}
    message = digest(
        [lot("Brot", frozen_days_ago=200)],
        TODAY,
        said.get("unsure_nudged_on"),
        said.get("household_checked_on"),
        frozen_nudged_on=said.get("frozen_nudged_on"),
    )

    assert (message is not None) is sends


@pytest.mark.parametrize(("nudged_days_ago", "sends"), [(6, False), (7, True)])
def test_a_freezer_reminder_holds_the_fridge_check_for_a_week(
    nudged_days_ago: int, sends: bool
) -> None:
    nudged_on = TODAY - timedelta(days=nudged_days_ago)

    message = digest(unsure_lots(3), TODAY, None, frozen_nudged_on=nudged_on)

    assert isinstance(message, Check) is sends


def test_a_freezer_reminder_this_week_keeps_the_fridge_check_from_riding_along() -> None:
    lots = [*unsure_lots(4), lot("Milch", expires_in=0)]
    asked = TODAY - timedelta(days=3)

    assert digest(lots, TODAY, None, frozen_nudged_on=asked) == Expiring(
        1, "Milch", "today", "best_before"
    )
    assert digest(lots, TODAY, None) == Expiring(1, "Milch", "today", "best_before", also="Old 0")


def test_expiring_food_and_the_fridge_check_come_before_the_freezer() -> None:
    frozen = lot("Brot", frozen_days_ago=200)

    assert isinstance(digest([frozen, lot("Milch", expires_in=0)], TODAY, None), Expiring)
    assert isinstance(digest([frozen, *unsure_lots(3)], TODAY, None), Check)
    assert digest([frozen], TODAY, None, include_check=False) is None


def test_a_day_with_nothing_to_say_sends_nothing() -> None:
    assert digest([lot(expires_in=5)], TODAY, None) is None
    assert digest([], TODAY, None) is None


def at(day: date, hour: int, minute: int = 0, second: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute, second), tzinfo=BERLIN)


@pytest.mark.parametrize(
    ("now", "slot"),
    [
        (at(TODAY, 7, 59, 59), None),
        (at(TODAY, 8), TODAY),
        (at(TODAY, 10, 59, 59), TODAY),
        (at(TODAY, 11), None),
    ],
)
def test_a_reminder_is_due_for_three_hours_after_its_time(now: datetime, slot: date | None) -> None:
    assert due_slots(now, [time(8)], None) == ([datetime.combine(slot, time(8))] if slot else [])


def test_a_late_reminder_is_still_due_after_midnight() -> None:
    tomorrow = TODAY + timedelta(days=1)

    late = datetime.combine(TODAY, time(23))
    early = datetime.combine(tomorrow, time(0))
    times = [time(0), time(23)]
    assert due_slots(at(tomorrow, 0, 30), times, None) == [late, early]
    assert due_slots(at(tomorrow, 0, 30), times, late) == [early]
    assert due_slots(at(tomorrow, 2), times, None) == [early]


def test_both_languages_have_the_same_texts() -> None:
    assert TEXTS["de"].keys() == TEXTS["en"].keys()


@pytest.mark.parametrize(
    ("message", "locale", "words"),
    [
        (
            Expiring(1, "Milk", "in_two_days", "best_before"),
            "en",
            ("Eat soon", "Milk expires in 2 days."),
        ),
        (Expiring(1, "Milk", "today", "best_before"), "en", ("Eat soon", "Milk expires today.")),
        (
            Expiring(1, "Bread", "yesterday", "best_before"),
            "en",
            ("Eat soon", "Bread passed its date yesterday. Still good or toss it?"),
        ),
        (
            Expiring(2, "Joghurt", "today", "best_before"),
            "en",
            ("Eat soon", "Joghurt expires today. Plus 1 more."),
        ),
        (
            Expiring(3, "Bread", "yesterday", "best_before"),
            "en",
            ("Eat soon", "Bread passed its date yesterday. Still good or toss it? Plus 2 more."),
        ),
        (
            Expiring(1, "Milch", "in_two_days", "best_before"),
            "de",
            ("Bald essen", "Milch läuft übermorgen ab."),
        ),
        (
            Expiring(1, "Milch", "today", "best_before"),
            "de",
            ("Bald essen", "Milch läuft heute ab."),
        ),
        (
            Expiring(1, "Brot", "yesterday", "best_before"),
            "de",
            ("Bald essen", "Brot ist seit gestern drüber. Noch gut oder weg?"),
        ),
        (
            Expiring(2, "Joghurt", "in_two_days", "best_before"),
            "de",
            ("Bald essen", "Joghurt läuft übermorgen ab. Dazu noch 1 Sache."),
        ),
        (
            Expiring(3, "Brot", "yesterday", "best_before"),
            "de",
            ("Bald essen", "Brot ist seit gestern drüber. Noch gut oder weg? Dazu noch 2 Sachen."),
        ),
        (
            Expiring(1, "Mince", "yesterday", "use_by"),
            "en",
            (
                "Past its date",
                "Mince passed its use-by date yesterday. Please do not eat it anymore.",
            ),
        ),
        (
            Expiring(2, "Mince", "yesterday", "use_by"),
            "en",
            (
                "Past its date",
                "Mince passed its use-by date yesterday. Please do not eat it anymore."
                " Plus 1 more.",
            ),
        ),
        (Expiring(1, "Mince", "today", "use_by"), "en", ("Eat soon", "Mince expires today.")),
        (
            Expiring(1, "Hack", "yesterday", "use_by"),
            "de",
            (
                "Abgelaufen",
                "Hack ist seit gestern über dem Verbrauchsdatum. Bitte nicht mehr essen.",
            ),
        ),
        (
            Expiring(3, "Hack", "yesterday", "use_by"),
            "de",
            (
                "Abgelaufen",
                "Hack ist seit gestern über dem Verbrauchsdatum. Bitte nicht mehr essen."
                " Dazu noch 2 Sachen.",
            ),
        ),
        (
            Expiring(1, "Hack", "in_two_days", "use_by"),
            "de",
            ("Bald essen", "Hack läuft übermorgen ab."),
        ),
        (
            ReceiptArrived(1, "REWE", 3, automatic=True, replaced=FoodName("Milch", "Milk")),
            "de",
            ("Speis", "REWE · 3 Artikel automatisch hinzugefügt. Noch Milch von vorher da?"),
        ),
        (
            ReceiptArrived(1, "REWE", 3, automatic=True, replaced=FoodName("Milch", "Milk")),
            "en",
            ("Speis", "REWE · 3 items added automatically. Still have the Milk from before?"),
        ),
        (
            ReceiptArrived(count=1, store=None, items=1),
            "en",
            ("New receipt", "A receipt is here, 1 item. Review it?"),
        ),
        (
            ReceiptArrived(count=1, store=None, items=4),
            "en",
            ("New receipt", "A receipt is here, 4 items. Review it?"),
        ),
        (
            ReceiptArrived(count=1, store=None, items=1),
            "de",
            ("Neuer Kassenbon", "Ein Kassenbon ist da, 1 Artikel. Jetzt durchgehen?"),
        ),
        (
            ReceiptArrived(count=1, store=None, items=4),
            "de",
            ("Neuer Kassenbon", "Ein Kassenbon ist da, 4 Artikel. Jetzt durchgehen?"),
        ),
        (
            Check(count=4, first="Milk"),
            "en",
            ("Fridge check", "Is Milk still there? 4 items to check."),
        ),
        (
            Check(count=1, first="Milk"),
            "en",
            ("Fridge check", "Is Milk still there? 1 item to check."),
        ),
        (
            Check(count=4, first="Milch"),
            "de",
            ("Kühlschrank-Check", "Ist Milch noch da? 4 Sachen kurz prüfen."),
        ),
        (
            Check(count=1, first="Milch"),
            "de",
            ("Kühlschrank-Check", "Ist Milch noch da? 1 Sache kurz prüfen."),
        ),
        (
            Expiring(2, "Joghurt", "today", "best_before", also="Milk"),
            "en",
            ("Eat soon", "Joghurt expires today. Plus 1 more. Also: is Milk still there?"),
        ),
        (
            CheckRequested(Check(count=4, first="Milk")),
            "en",
            ("Fridge check", "Is Milk still there? 4 items to check."),
        ),
        (
            # The check they asked for is the one named, not the weekly one that was due too.
            CheckRequested(
                Check(count=2, first="Butter"),
                Expiring(1, "Joghurt", "today", "best_before", also="Milk"),
            ),
            "en",
            ("Eat soon", "Joghurt expires today. Also: is Butter still there?"),
        ),
        (
            CheckRequested(
                Check(count=4, first="Milk"), Expiring(2, "Joghurt", "today", "best_before")
            ),
            "en",
            ("Eat soon", "Joghurt expires today. Plus 1 more. Also: is Milk still there?"),
        ),
        (
            CheckRequested(
                Check(count=1, first="Milch"), Expiring(1, "Brot", "today", "best_before")
            ),
            "de",
            ("Bald essen", "Brot läuft heute ab. Und: Ist Milch noch da?"),
        ),
        (
            FrozenLong(1, "Bread", 4, "chest"),
            "en",
            ("From the freezer", "Bread has been frozen for 4 months. Eat it this week?"),
        ),
        (
            FrozenLong(3, "Bread", 4, "chest"),
            "en",
            ("From the freezer", "Bread has been frozen for 4 months. Plus 2 more."),
        ),
        (
            FrozenLong(1, "Brot", 4, "chest"),
            "de",
            ("Aus dem Gefrierfach", "Brot ist seit 4 Monaten eingefroren. Diese Woche essen?"),
        ),
        (
            FrozenLong(2, "Brot", 6, "chest"),
            "de",
            ("Aus dem Gefrierfach", "Brot ist seit 6 Monaten eingefroren. Dazu noch 1 Sache."),
        ),
    ],
)
def test_renders_the_message_in_the_recipients_language(
    message: Message, locale: Locale, words: tuple[str, str]
) -> None:
    assert render(message, locale) == words


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        (Expiring(3, "Joghurt", "today", "best_before"), 3),
        (ReceiptArrived(count=2, store="REWE", items=5), 2),
        (Check(count=4, first="Milk"), None),
        (FrozenLong(2, "Brot", 6, "chest"), None),
        (ForwardingRequested(service="Gmail"), None),
        (TripStarted(shopper="Anna"), None),
        (CheckRequested(Check(count=4, first="Milk")), None),
        (
            CheckRequested(
                Check(count=4, first="Milk"), Expiring(2, "Joghurt", "today", "best_before")
            ),
            2,
        ),
    ],
)
def test_message_badge_counts_only_urgent_messages(message: Message, expected: int | None) -> None:
    assert message_badge(message) == expected


def test_push_serializes_badge_in_json() -> None:
    push = message_push(Expiring(2, "Milch", "today", "best_before"), "/h/1", "digest:1")("de")
    encoded = msgspec.json.decode(msgspec.json.encode(push))
    assert encoded["badge"] == 2

    quiet = message_push(TripStarted(shopper="Anna"), "/h/1/shopping", "trip:1")("de")
    assert msgspec.json.decode(msgspec.json.encode(quiet))["badge"] is None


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
    # Ben has the same freezer and turned the reminders about old stock off.
    ben = await subscribed(await Home.of(await make_user("Ben", locale="en")), "https://x.test/b")
    await ben.send(ben.add(MILK, expires_on="2027-06-01", **{**frozen, "location_id": ben.freezer}))
    await ben.client.patch(f"/api/households/{ben.id}/membership", json={"notify_check": False})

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
