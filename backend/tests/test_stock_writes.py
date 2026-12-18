import asyncio
from uuid import uuid4

import pytest

from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command


@pytest.fixture
async def home(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def test_simultaneous_first_adds_combine(home: Home) -> None:
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, home.stock()) for _ in range(4)))
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, home.send(home.add())) for _ in range(4)))
    assert [lot["units"] for lot in await home.lots()] == [4]


async def test_simultaneous_list_adds_combine(home: Home) -> None:
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, home.stock()) for _ in range(4)))
    await asyncio.gather(
        *(
            asyncio.to_thread(asyncio.run, home.send(command("shopping_add", food_id=MILK)))
            for _ in range(4)
        )
    )
    assert [entry["quantity"] for entry in await home.shopping()] == [4]


async def test_undo_of_missing_lot_does_not_erase_a_later_add(home: Home) -> None:
    missing = command("use_up", lot=home.key())
    await home.send(missing, home.add(), command("undo", event_id=missing["id"]))
    assert [lot["units"] for lot in await home.lots()] == [1]


async def test_undo_of_missing_list_entry_preserves_a_later_add(home: Home) -> None:
    missing = command("shopping_remove", food_id=MILK)
    add = command("shopping_add", food_id=MILK)
    await home.send(missing, add, command("undo", event_id=missing["id"]))
    assert [entry["quantity"] for entry in await home.shopping()] == [1]


async def test_undo_into_deleted_place_only_rejects_that_command(home: Home) -> None:
    gone = command("gone", lot=home.key())
    await home.send(home.add(), gone)
    response = await home.client.delete(f"/api/households/{home.id}/locations/{home.fridge}")
    assert response.is_success
    undo, add = await home.send(
        command("undo", event_id=gone["id"]), home.add(location_id=home.pantry)
    )
    assert undo["reason"] == "cannot_undo"
    assert add["status"] == "applied"


async def test_stale_custom_food_and_naive_time_do_not_block_other_writes(home: Home) -> None:
    unknown = command("gone", lot=home.key(food_id=str(uuid4())))
    naive = home.add(occurred_at="2026-12-10T12:00:00")
    results = await home.send(unknown, naive, home.add())
    assert [r["reason"] for r in results] == ["food_not_found", "invalid_entry", None]


async def test_reused_command_ids_across_households(home: Home, make_user: MakeUser) -> None:
    other = await Home.of(await make_user("Ben"))
    custom = command("create_food", name="Brot", category="bread", location_kind="pantry")
    listed = command("shopping_add", food_id=MILK)
    await home.send(custom, listed)
    results = await other.send(custom, listed)
    assert [r["status"] for r in results] == ["rejected", "applied"]
    assert len(await other.shopping()) == 1
