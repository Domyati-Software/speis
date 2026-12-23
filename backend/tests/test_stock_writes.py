import asyncio
from uuid import uuid4

from tests.stock_helpers import MILK, Home, command


async def test_simultaneous_first_adds_combine(anna: Home) -> None:
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, anna.stock()) for _ in range(4)))
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, anna.send(anna.add())) for _ in range(4)))
    assert [lot["units"] for lot in await anna.lots()] == [4]


async def test_simultaneous_list_adds_combine(anna: Home) -> None:
    await asyncio.gather(*(asyncio.to_thread(asyncio.run, anna.stock()) for _ in range(4)))
    await asyncio.gather(
        *(
            asyncio.to_thread(asyncio.run, anna.send(command("shopping_add", food_id=MILK)))
            for _ in range(4)
        )
    )
    assert [entry["quantity"] for entry in await anna.shopping()] == [4]


async def test_undo_of_missing_lot_does_not_erase_a_later_add(anna: Home) -> None:
    missing = command("use_up", lot=anna.key())
    await anna.send(missing, anna.add(), command("undo", event_id=missing["id"]))
    assert [lot["units"] for lot in await anna.lots()] == [1]


async def test_undo_of_missing_list_entry_preserves_a_later_add(anna: Home) -> None:
    missing = command("shopping_remove", food_id=MILK)
    add = command("shopping_add", food_id=MILK)
    await anna.send(missing, add, command("undo", event_id=missing["id"]))
    assert [entry["quantity"] for entry in await anna.shopping()] == [1]


async def test_undo_into_deleted_place_only_rejects_that_command(anna: Home) -> None:
    gone = command("gone", lot=anna.key())
    await anna.send(anna.add(), gone)
    response = await anna.client.delete(f"/api/households/{anna.id}/locations/{anna.fridge}")
    assert response.is_success
    undo, add = await anna.send(
        command("undo", event_id=gone["id"]), anna.add(location_id=anna.pantry)
    )
    assert undo["reason"] == "cannot_undo"
    assert add["status"] == "applied"


async def test_stale_custom_food_and_naive_time_do_not_block_other_writes(anna: Home) -> None:
    unknown = command("gone", lot=anna.key(food_id=str(uuid4())))
    naive = anna.add(occurred_at="2026-12-10T12:00:00")
    results = await anna.send(unknown, naive, anna.add())
    assert [r["reason"] for r in results] == ["food_not_found", "invalid_entry", None]
