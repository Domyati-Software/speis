"""Foods counted by the piece, such as eggs: a pack adds its pieces, and the shopping list and
the barcode remember packs."""

from typing import Any

import pytest

from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command

EGGS = str(built_in_food_id("eggs"))
CODE = "4006381333931"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def food(home: Home, food_id: str) -> dict[str, Any]:
    body = (await home.client.get(f"/api/households/{home.id}/foods")).json()
    return next(f for f in body["foods"] if f["id"] == food_id)


async def test_eggs_count_by_the_piece_and_milk_does_not(anna: Home) -> None:
    assert (await food(anna, EGGS))["pack_size"] == 10
    assert (await food(anna, MILK))["pack_size"] is None


async def test_the_household_remembers_the_pack_it_added(anna: Home) -> None:
    await anna.send(anna.add(EGGS, units=6, pack_size=6))

    assert (await food(anna, EGGS))["pack_size"] == 6
    assert [lot["units"] for lot in await anna.lots()] == [6]


async def test_a_pack_of_pieces_takes_one_off_the_shopping_list(anna: Home) -> None:
    await anna.send(command("shopping_add", food_id=EGGS, quantity=2))

    await anna.send(anna.add(EGGS, units=10, pack_size=10))

    assert [entry["quantity"] for entry in await anna.shopping()] == [1]


async def test_a_barcode_remembers_its_pack_size(anna: Home) -> None:
    await anna.send(command("link_barcode", barcode=CODE, food_id=EGGS, pack_size=6))

    response = await anna.client.get(f"/api/households/{anna.id}/barcodes/{CODE}/resolve")
    aliases = await anna.client.get(f"/api/households/{anna.id}/barcodes")

    assert response.json() == {"type": "known", "food_id": EGGS, "variant": None, "pack_size": 6}
    [alias] = aliases.json()
    assert (alias["barcode"], alias["food_id"], alias["pack_size"]) == (CODE, EGGS, 6)


async def test_a_custom_food_can_count_by_the_piece(anna: Home) -> None:
    created = command("create_food", name="Muffins", category="bread", location_kind="pantry")
    await anna.send(created)

    await anna.send(command("set_pack_size", food_id=created["id"], pack_size=4))
    assert (await food(anna, created["id"]))["pack_size"] == 4

    await anna.send(anna.add(created["id"], units=6, pack_size=6))
    await anna.send(command("set_pack_size", food_id=created["id"], pack_size=3))
    assert (await food(anna, created["id"]))["pack_size"] == 3

    await anna.send(command("set_pack_size", food_id=created["id"], pack_size=None))
    assert (await food(anna, created["id"]))["pack_size"] is None


async def test_built_in_foods_keep_the_catalog_choice(anna: Home) -> None:
    results = await anna.send(command("set_pack_size", food_id=MILK, pack_size=2))

    assert results[0]["status"] == "rejected"
    assert results[0]["reason"] == "food_not_found"
    assert (await food(anna, MILK))["pack_size"] is None
