from datetime import datetime, timedelta
from typing import Any

import pytest

from tests.conftest import MakeUser
from tests.stock_helpers import CREAM, MILK, Home, command


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def at(when: datetime, cmd: dict[str, Any]) -> dict[str, Any]:
    return cmd | {"occurred_at": when.isoformat()}


async def test_waste_counts_the_month_and_leaves_out_gone_and_undone(anna: Home) -> None:
    now = datetime.now().astimezone()
    await anna.send(
        at(now, anna.add(units=4)),
        at(now, anna.add(food_id=CREAM, units=2, date_kind="use_by")),
    )
    undone = at(now, command("discard", lot=anna.key()))
    await anna.send(
        at(now, command("use_up", lot=anna.key())),
        at(now, command("discard", lot=anna.key())),
        at(now, command("gone", lot=anna.key())),
        undone,
        at(now, command("undo", event_id=undone["id"])),
        at(now, command("discard", lot=anna.key(food_id=CREAM), units=2)),
    )

    log = (await anna.client.get(f"/api/households/{anna.id}/waste")).json()

    assert log["month"] == str(now.date().replace(day=1))
    assert len(log["months"]) == 6
    assert log["months"][-1]["tally"] == {"eaten": 1, "frozen": 0, "thrown_away": 3}
    assert [(e["food_id"], e["units"]) for e in log["entries"]] == [(CREAM, 2), (MILK, 1)]
    assert {food["food_id"]: food["times"] for food in log["top"]} == {CREAM: 1, MILK: 1}


async def test_waste_tips_say_opened_or_how_old_it_was(anna: Home) -> None:
    now = datetime.now().astimezone()
    bought = now - timedelta(days=5)
    await anna.send(
        at(bought, anna.add(units=2)),
        at(bought, anna.add(food_id=CREAM, units=1)),
    )
    await anna.send(
        at(now, command("discard", lot=anna.key())),
        at(now, command("discard", lot=anna.key())),
        at(bought, command("open", lot=anna.key(food_id=CREAM))),
        at(now, command("discard", lot=anna.key(food_id=CREAM))),
    )

    log = (await anna.client.get(f"/api/households/{anna.id}/waste")).json()

    assert log["top"] == [
        {"food_id": MILK, "times": 2, "tip": "days", "days": 5},
        {"food_id": CREAM, "times": 1, "tip": "opened", "days": 5},
    ]


async def test_waste_for_an_earlier_month_shows_only_that_month(anna: Home) -> None:
    now = datetime.now().astimezone()
    month = now.date().replace(day=1)
    earlier = datetime.combine(month - timedelta(days=3), now.timetz())
    await anna.send(at(earlier, anna.add(units=2)))
    await anna.send(at(earlier, command("discard", lot=anna.key())))
    await anna.send(at(now, command("discard", lot=anna.key())))

    previous = str((month - timedelta(days=3)).replace(day=1))
    log = (
        await anna.client.get(f"/api/households/{anna.id}/waste", params={"month": previous})
    ).json()

    assert log["month"] == previous
    assert log["months"][-1]["tally"]["thrown_away"] == 1
    assert len(log["entries"]) == 1


async def test_discarding_an_absent_lot_is_not_a_waste_entry(anna: Home) -> None:
    await anna.send(at(datetime.now().astimezone(), command("discard", lot=anna.key())))
    log = (await anna.client.get(f"/api/households/{anna.id}/waste")).json()
    assert log["entries"] == []
    assert log["top"] == []
