from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from speis.stock.streak import week_streak
from tests.stock_helpers import CREAM, Home, command

THIS_WEEK = date(2026, 12, 21)


def weeks(*ago: int) -> set[date]:
    """The Mondays this many weeks before the running one."""
    return {THIS_WEEK - timedelta(weeks=n) for n in ago}


@pytest.mark.parametrize(
    ("active", "streak"),
    [
        pytest.param(weeks(), 0, id="nothing yet"),
        pytest.param(weeks(0), 1, id="the first week counts at once"),
        pytest.param(weeks(0, 1, 2), 3, id="three weeks in a row"),
        pytest.param(weeks(1, 2), 2, id="the running week is still open"),
        pytest.param(weeks(0, 2, 3), 3, id="one quiet week is forgiven"),
        pytest.param(weeks(2, 3), 2, id="a quiet week, and the running one is still open"),
        pytest.param(weeks(0, 2, 4, 6), 4, id="a shop every two weeks keeps it"),
        pytest.param(weeks(0, 3, 4), 1, id="two quiet weeks end it"),
        pytest.param(weeks(3, 4), 0, id="two quiet weeks and nothing since"),
        pytest.param(weeks(0, 1, 4, 5, 6), 2, id="an older streak stays ended"),
    ],
)
def test_week_streak(active: set[date], streak: int) -> None:
    assert week_streak(active, THIS_WEEK) == streak


async def test_stats_count_the_weeks_the_kitchen_was_kept_up_to_date(anna: Home) -> None:
    now = datetime.now().astimezone()

    def weeks_ago(weeks: int, cmd: dict[str, Any]) -> dict[str, Any]:
        return cmd | {"occurred_at": (now - timedelta(weeks=weeks)).isoformat()}

    async def streak() -> tuple[int, bool]:
        stats = await anna.get_json("stats")
        return stats["week_streak"], stats["week_kept"]

    assert await streak() == (0, False)

    # Unpacked three weeks ago, nothing the week after, a look into the fridge last week.
    taken_back = weeks_ago(0, anna.add(food_id=CREAM))
    await anna.send(
        weeks_ago(3, anna.add(units=2)),
        weeks_ago(1, command("confirm", lot=anna.key())),
        # Neither of these says anything about the kitchen this week.
        weeks_ago(0, command("shopping_add", food_id=CREAM)),
        taken_back,
        weeks_ago(0, command("undo", event_id=taken_back["id"])),
    )
    assert await streak() == (2, False)

    await anna.send(weeks_ago(0, command("use_up", lot=anna.key())))
    assert await streak() == (3, True)


async def test_a_week_of_the_streak_starts_on_monday_in_the_household_s_time_zone(
    anna: Home,
) -> None:
    berlin = ZoneInfo("Europe/Berlin")
    today = datetime.now(berlin).date()
    monday = today - timedelta(days=today.weekday())
    # Half past midnight on the Monday two weeks ago is still Sunday in UTC. Counted as that
    # Sunday it would lie three weeks back, behind two quiet weeks.
    early = datetime.combine(monday - timedelta(weeks=2), time(0, 30), berlin)
    await anna.send(anna.add() | {"occurred_at": early.isoformat()})

    assert (await anna.get_json("stats"))["week_streak"] == 1
