from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from speis.foods.predict import cadence_days, remember_add_days
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command

BERLIN = ZoneInfo("Europe/Berlin")


def test_remember_add_days_deduplicates_sorts_and_caps_at_nine() -> None:
    days = [f"2026-11-{day:02d}" for day in range(1, 13)]
    assert remember_add_days(days, ["2026-11-12", "2026-11-05", "not-a-date"]) == [
        "2026-11-04",
        "2026-11-05",
        "2026-11-06",
        "2026-11-07",
        "2026-11-08",
        "2026-11-09",
        "2026-11-10",
        "2026-11-11",
        "2026-11-12",
    ]


@pytest.mark.parametrize(
    ("days", "expected"),
    [
        ([], None),
        (["2026-12-01"], None),
        (["2026-12-01", "2026-12-06", "2026-12-11"], None),
        (["2026-12-01", "2026-12-01", "2026-12-06", "2026-12-11"], None),
        (["2026-12-01", "2026-12-06", "2026-12-11", "2026-12-16"], 5),
        (["2026-12-16", "2026-12-01", "2026-12-11", "2026-12-06"], 5),
        (["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-18"], 5),
        (["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"], 1),
    ],
)
def test_cadence_days_computes_median_gap_after_three_gaps(
    days: list[str], expected: int | None
) -> None:
    assert cadence_days(days) == expected


async def test_catalog_exposes_learned_cadence_days_and_handles_same_day_and_undo(
    make_user: MakeUser,
) -> None:
    home = await Home.of(await make_user("Anna"))
    base = datetime(2026, 11, 1, 10, 0, tzinfo=BERLIN)

    async def milk_cadence() -> int | None:
        response = await home.client.get(f"/api/households/{home.id}/foods")
        assert response.status_code == 200
        foods = {food["id"]: food for food in response.json()["foods"]}
        return foods[MILK]["cadence_days"]

    adds = [
        home.add(MILK, occurred_at=(base + timedelta(days=offset)).isoformat())
        for offset in (0, 0, 5, 10)
    ]
    await home.send(*adds)
    # Only 3 distinct days (2 gaps) -> still None
    assert await milk_cadence() is None

    fourth = home.add(MILK, occurred_at=(base + timedelta(days=15)).isoformat())
    await home.send(fourth)
    # 4 distinct days (gaps 5, 5, 5) -> cadence_days = 5
    assert await milk_cadence() == 5

    # Undoing the 4th add drops back below 3 gaps -> None
    [undone] = await home.send(command("undo", event_id=fourth["id"]))
    assert undone["status"] == "applied"
    assert await milk_cadence() is None
