"""Foods counted by the piece, such as eggs: a pack adds its pieces, and the shopping list and
the barcode remember packs."""

from typing import Any

import pytest

from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command

EGGS = str(built_in_food_id("eggs"))
WATER = str(built_in_food_id("water"))
CODE = "4006381333931"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def food(home: Home, food_id: str) -> dict[str, Any]:
    body = (await home.client.get(f"/api/households/{home.id}/foods")).json()
    return next(f for f in body["foods"] if f["id"] == food_id)


async def test_eggs_count_by_the_piece_and_milk_does_not(anna: Home) -> None:
    eggs = await food(anna, EGGS)
    milk = await food(anna, MILK)
    orange_juice = await food(anna, str(built_in_food_id("orange_juice")))
    water = await food(anna, WATER)

    assert (eggs["pack_size"], eggs["default_pack_size"], eggs["variant_pack_sizes"]) == (
        10,
        10,
        {},
    )
    assert (milk["pack_size"], milk["default_pack_size"], milk["variant_pack_sizes"]) == (
        None,
        None,
        {},
    )
    assert (
        orange_juice["pack_size"],
        orange_juice["default_pack_size"],
        orange_juice["variant_pack_sizes"],
    ) == (None, None, {})
    assert (water["pack_size"], water["default_pack_size"], water["variant_pack_sizes"]) == (
        None,
        None,
        {},
    )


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


async def test_built_in_food_can_switch_between_single_bottles_and_whole_packs(
    anna: Home, make_user: MakeUser
) -> None:
    bob = await Home.of(await make_user("Bob"))
    assert (await food(anna, WATER))["pack_size"] is None

    # Anna switches water to single bottles (6-pack)
    results = await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    assert results[0]["status"] == "applied"
    assert (await food(anna, WATER))["pack_size"] == 6
    # Bob's household still keeps the catalog default
    assert (await food(bob, WATER))["pack_size"] is None

    # Anna switches to 12-crate
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=12))
    assert (await food(anna, WATER))["pack_size"] == 12

    # Anna switches back to tracking whole packs
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    assert (await food(anna, WATER))["pack_size"] is None

    # Built-in piece-counted food (eggs) can also switch to whole packs per household
    assert (await food(anna, EGGS))["pack_size"] == 10
    await anna.send(command("set_pack_size", food_id=EGGS, pack_size=None))
    assert (await food(anna, EGGS))["pack_size"] is None
    assert (await food(bob, EGGS))["pack_size"] == 10


async def test_water_bulk_pack_removal_and_restock_in_bottle_mode(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    await anna.send(command("set_min_quantity", food_id=WATER, min_quantity=12))

    # Add three 6-packs (18 bottles)
    add_cmd = anna.add(WATER, units=18, pack_size=6)
    await anna.send(add_cmd)
    [lot] = await anna.lots()
    assert lot["units"] == 18

    key = {
        "food_id": WATER,
        "location_id": lot["location_id"],
        "expires_on": lot["expires_on"],
        "variant": lot["variant"],
    }

    # Remove a whole 6-pack in one action: 12 bottles left, still at minimum
    await anna.send(command("use_up", lot=key, units=6))
    [lot] = await anna.lots()
    assert lot["units"] == 12
    assert await anna.shopping() == []

    # Remove a whole 12-pack (crate) in one action: 0 left -> restocks 2 packs of 6
    await anna.send(command("use_up", lot=key, units=12))
    assert await anna.lots() == []
    assert [entry["quantity"] for entry in await anna.shopping()] == [2]


async def test_water_whole_pack_mode_tracks_crates_directly(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    await anna.send(command("set_min_quantity", food_id=WATER, min_quantity=2))

    # Add 2 whole packs/crates
    await anna.send(anna.add(WATER, units=2))
    [lot] = await anna.lots()
    assert lot["units"] == 2

    key = {
        "food_id": WATER,
        "location_id": lot["location_id"],
        "expires_on": lot["expires_on"],
        "variant": lot["variant"],
    }

    # Remove 1 whole crate -> 1 left, restocks 1 pack
    await anna.send(command("use_up", lot=key, units=1))
    [lot] = await anna.lots()
    assert lot["units"] == 1
    assert [entry["quantity"] for entry in await anna.shopping()] == [1]


async def test_switching_between_pack_and_bottle_mode_converts_existing_lots(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    await anna.send(command("set_min_quantity", food_id=WATER, min_quantity=12))
    await anna.send(anna.add(WATER, units=24, pack_size=6, variant="Still"))
    await anna.send(anna.add(WATER, units=7, pack_size=6, variant="Medium"))

    # Switching to whole-pack mode divides existing bottles and minimum by 6 (rounding up partials)
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    by_variant = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert by_variant == {"Still": 4, "Medium": 2}
    assert (await food(anna, WATER))["min_quantity"] == 2

    # Switching back to single bottles (pack_size=6) multiplies existing packs and minimum by 6
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    by_variant = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert by_variant == {"Still": 24, "Medium": 7}
    assert (await food(anna, WATER))["min_quantity"] == 12

    # Changing pack size while staying in bottle mode (6 -> 12) keeps bottle counts unchanged
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=12))
    by_variant = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert by_variant == {"Still": 24, "Medium": 7}
    assert (await food(anna, WATER))["min_quantity"] == 12


async def test_variants_remember_separate_pack_sizes_and_convert_independently(
    anna: Home,
) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    await anna.send(anna.add(WATER, units=24, pack_size=6, variant="Still"))
    await anna.send(anna.add(WATER, units=12, pack_size=12, variant="Sprudel"))

    water = await food(anna, WATER)
    assert water["variant_pack_sizes"] == {"Still": 6, "Sprudel": 12}

    # Switching to whole packs divides Still by 6 (24 -> 4) and Sprudel by 12 (12 -> 1)
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    by_variant = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert by_variant == {"Still": 4, "Sprudel": 1}

    # Switching back to single bottles multiplies Still by 6 (4 -> 24) and Sprudel by 12 (1 -> 12)
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    by_variant = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert by_variant == {"Still": 24, "Sprudel": 12}

    # Correcting one variant's pack size in bottle mode keeps bottle count unchanged
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=12, variant="Still"))
    assert (await food(anna, WATER))["variant_pack_sizes"] == {"Still": 12, "Sprudel": 12}
    assert {lot["variant"]: lot["units"] for lot in await anna.lots()} == {
        "Still": 24,
        "Sprudel": 12,
    }

    # In whole-pack mode, changing 1x12 to 4-packs preserves 12 bottles (3 packs)
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    assert {lot["variant"]: lot["units"] for lot in await anna.lots()} == {
        "Still": 2,
        "Sprudel": 1,
    }
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=4, variant="Sprudel"))
    assert {lot["variant"]: lot["units"] for lot in await anna.lots()} == {
        "Still": 2,
        "Sprudel": 3,
    }


async def test_eggs_pack_mode_preserves_default_pack_size_and_resizes_consistently(
    anna: Home,
) -> None:
    await anna.send(anna.add(EGGS, units=20, pack_size=10))
    await anna.send(command("set_pack_size", food_id=EGGS, pack_size=None))

    eggs = await food(anna, EGGS)
    assert eggs["pack_size"] is None
    assert eggs["default_pack_size"] == 10
    assert [lot["units"] for lot in await anna.lots()] == [2]

    # Resizing 10-packs to 5-packs in pack mode keeps 20 eggs (4 packs) and stays in pack mode
    await anna.send(command("set_pack_size", food_id=EGGS, pack_size=5, keep_mode=True))
    eggs = await food(anna, EGGS)
    assert eggs["pack_size"] is None
    assert eggs["default_pack_size"] == 5
    assert [lot["units"] for lot in await anna.lots()] == [4]

    # Switching back to single eggs multiplies 4 packs by 5 -> 20 eggs
    await anna.send(command("set_pack_size", food_id=EGGS, pack_size=5))
    assert [lot["units"] for lot in await anna.lots()] == [20]


@pytest.mark.parametrize("food_id", [WATER, EGGS])
@pytest.mark.parametrize("action", ["use_up", "discard"])
async def test_bottle_remainder_preserves_pack_mode_and_undo(
    anna: Home, food_id: str, action: str
) -> None:
    await anna.send(command("set_pack_size", food_id=food_id, pack_size=None))
    await anna.send(command("set_pack_size", food_id=food_id, pack_size=6, keep_mode=True))
    await anna.send(anna.add(food_id, units=3))
    key = anna.key(food_id)
    drank = command(action, lot=key, units=3, bottle_pack_size=6)
    await anna.send(drank)
    [lot] = await anna.lots()
    assert (lot["units"], lot["missing_bottles"]) == (3, 3)
    assert (await food(anna, food_id))["pack_size"] is None
    await anna.send(command("undo", event_id=drank["id"]))
    [lot] = await anna.lots()
    assert (lot["units"], lot["missing_bottles"]) == (3, 0)


async def test_partial_pack_resize_and_mode_round_trip(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6, keep_mode=True))
    await anna.send(anna.add(WATER, units=3))
    await anna.send(command("use_up", lot=anna.key(WATER), units=3, bottle_pack_size=6))
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=4, keep_mode=True))
    [lot] = await anna.lots()
    assert (lot["units"], lot["missing_bottles"]) == (4, 1)
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=4))
    assert [lot["units"] for lot in await anna.lots()] == [15]
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    [lot] = await anna.lots()
    assert (lot["units"], lot["missing_bottles"]) == (4, 1)
