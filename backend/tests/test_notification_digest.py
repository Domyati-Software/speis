from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import msgspec
import pytest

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
from speis.notifications.push import message_badge, message_push
from speis.notifications.text import (
    TEXTS,
    ForwardingRequested,
    Message,
    ReceiptArrived,
    TripStarted,
    render,
)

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
            [lot("Brot", expires_in=1)],
            Expiring(1, "Brot", "tomorrow", "best_before"),
            id="day-before",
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
        pytest.param([lot("Brot", expires_in=2)], None, id="two-days-ahead-is-silent"),
        pytest.param([lot("Brot")], None, id="undated"),
        pytest.param(
            [
                lot("Alt", expires_in=-5),
                lot("Gestern", expires_in=-1),
                lot("Heute", expires_in=0),
                lot("Morgen", expires_in=1),
                lot("Später", expires_in=2),
            ],
            Expiring(3, "Gestern", "yesterday", "best_before"),
            id="overdue-and-due-count-only-the-window",
        ),
        pytest.param(
            [lot("Alt", expires_in=-2), lot("Milch", expires_in=1)],
            Expiring(1, "Milch", "tomorrow", "best_before"),
            id="old-overdue-never-takes-first",
        ),
        pytest.param(
            [
                lot("Joghurt", expires_in=-1, kind="best_before"),
                lot("Hähnchen", expires_in=1, kind="use_by"),
                lot("Hack", expires_in=0, kind="use_by"),
            ],
            Expiring(3, "Hack", "today", "use_by"),
            id="use-by-first-then-earlier-date",
        ),
        pytest.param(
            [lot("Joghurt", expires_in=-1), lot("Hähnchen", expires_in=1, kind="use_by")],
            Expiring(2, "Hähnchen", "tomorrow", "use_by"),
            id="use-by-tomorrow-beats-best-before-yesterday",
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
def test_a_lot_is_named_the_day_before_of_and_after_its_date(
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

    assert named == [-1, 0, 1]


def test_an_old_overdue_lot_leaves_room_for_the_fridge_check() -> None:
    assert isinstance(digest([*unsure_lots(3), lot("Alt", expires_in=-2)], TODAY, None), Check)


def test_expiring_beats_unsure() -> None:
    assert digest([*unsure_lots(4), lot("Milch", expires_in=1)], TODAY, None) == Expiring(
        1, "Milch", "tomorrow", "best_before"
    )


def test_digest_respects_include_expiry_and_include_check_independently() -> None:
    both = [*unsure_lots(3), lot("Milch", expires_in=1)]

    assert digest(both, TODAY, None, include_expiry=False, include_check=True) == Check(
        count=3, first="Old 0"
    )
    assert digest(both, TODAY, None, include_expiry=True, include_check=False) == Expiring(
        1, "Milch", "tomorrow", "best_before"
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


def test_expiring_food_and_the_fridge_check_come_before_the_freezer() -> None:
    frozen = lot("Brot", frozen_days_ago=200)

    assert isinstance(digest([frozen, lot("Milch", expires_in=0)], TODAY, None), Expiring)
    assert isinstance(digest([frozen, *unsure_lots(3)], TODAY, None), Check)
    assert isinstance(digest([frozen], TODAY, None, include_check=False), FrozenLong)
    assert digest([frozen], TODAY, None, include_freezer=False) is None
    assert (
        digest(
            [frozen],
            TODAY,
            TODAY - timedelta(days=6),
            include_check=False,
            include_freezer=True,
        )
        is None
    )


@pytest.mark.parametrize(
    ("months", "frozen_days_ago", "expected"),
    [
        pytest.param(1, 30, None, id="one-month-exact-is-silent"),
        pytest.param(1, 31, FrozenLong(1, "Brot", 1, "chest"), id="one-month-plus-a-day"),
        pytest.param(6, 180, None, id="six-months-exact-is-silent"),
        pytest.param(6, 181, FrozenLong(1, "Brot", 6, "chest"), id="six-months-plus-a-day"),
    ],
)
def test_freezer_reminder_respects_custom_age_threshold(
    months: int, frozen_days_ago: int, expected: Digest | None
) -> None:
    assert (
        digest(
            [lot("Brot", frozen_days_ago=frozen_days_ago)],
            TODAY,
            None,
            freezer_after_months=months,
        )
        == expected
    )


@pytest.mark.parametrize(
    ("every_days", "nudged_days_ago", "sends"),
    [(14, 13, False), (14, 14, True), (3, 2, False), (3, 3, True)],
)
def test_freezer_reminder_respects_custom_repeat_cadence(
    every_days: int, nudged_days_ago: int, sends: bool
) -> None:
    nudged_on = TODAY - timedelta(days=nudged_days_ago)
    message = digest(
        [lot("Brot", frozen_days_ago=200)],
        TODAY,
        None,
        freezer_every_days=every_days,
        frozen_nudged_on=nudged_on,
    )
    assert isinstance(message, FrozenLong) is sends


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
            Expiring(1, "Milk", "tomorrow", "best_before"),
            "en",
            ("Eat soon", "Milk expires tomorrow."),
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
            Expiring(1, "Milch", "tomorrow", "best_before"),
            "de",
            ("Bald essen", "Milch läuft morgen ab."),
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
            Expiring(2, "Joghurt", "tomorrow", "best_before"),
            "de",
            ("Bald essen", "Joghurt läuft morgen ab. Dazu noch 1 Sache."),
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
        (Expiring(1, "Hack", "tomorrow", "use_by"), "de", ("Bald essen", "Hack läuft morgen ab.")),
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
            FrozenLong(1, "Bread", 1, "chest"),
            "en",
            ("From the freezer", "Bread has been frozen for 1 month. Eat it this week?"),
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
            FrozenLong(1, "Brot", 1, "chest"),
            "de",
            ("Aus dem Gefrierfach", "Brot ist seit 1 Monat eingefroren. Diese Woche essen?"),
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
    message: Digest, locale: Locale, words: tuple[str, str]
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
