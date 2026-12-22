"""Regression evidence from the strict pack-model review."""

import pytest

from tests.conftest import MakeUser
from tests.stock_helpers import Home, command
from tests.test_pack_sizes import WATER, food


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def test_default_resize_does_not_reinterpret_variant_pack_counts(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6))
    await anna.send(anna.add(WATER, units=12, pack_size=6, variant="Still"))
    await anna.send(anna.add(WATER, units=12, pack_size=12, variant="Sprudel"))
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=None))
    before = {lot["variant"]: lot["units"] for lot in await anna.lots()}
    assert before == {"Still": 2, "Sprudel": 1}

    await anna.send(command("set_pack_size", food_id=WATER, pack_size=4, keep_mode=True))

    assert (await food(anna, WATER))["variant_pack_sizes"] == {"Still": 6, "Sprudel": 12}
    assert {lot["variant"]: lot["units"] for lot in await anna.lots()} == before


async def test_batch_edit_rolls_back_quantity_and_date_when_pack_change_is_invalid(
    anna: Home,
) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6, keep_mode=True))
    await anna.send(anna.add(WATER, units=3))
    before = await anna.lots()
    result = await anna.send(
        command(
            "check_stock",
            food_id=WATER,
            edits=[{"lot": anna.key(WATER), "eaten": 1}],
            expiry=command(
                "set_expiry", lot=anna.key(WATER), expires_on="2027-01-01", date_kind="best_before"
            ),
            pack=command("set_pack_size", food_id=WATER, pack_size=None, keep_mode=True),
        )
    )
    assert result[0]["status"] == "rejected"
    assert await anna.lots() == before


async def test_batch_edit_is_one_undoable_change(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6, keep_mode=True))
    await anna.send(anna.add(WATER, units=3))
    before = await anna.lots()
    edit = command(
        "check_stock",
        food_id=WATER,
        edits=[{"lot": anna.key(WATER), "eaten": 1}],
        expiry=command(
            "set_expiry", lot=anna.key(WATER), expires_on="2027-01-01", date_kind="best_before"
        ),
        pack=command("set_pack_size", food_id=WATER, pack_size=4, keep_mode=True),
    )
    result = await anna.send(edit)
    assert result[0]["status"] == "applied"
    [lot] = await anna.lots()
    assert (lot["units"], lot["expires_on"]) == (3, "2027-01-01")
    await anna.send(command("undo", event_id=edit["id"]))
    assert await anna.lots() == before
    assert (await food(anna, WATER))["default_pack_size"] == 6


async def test_variant_merge_resolves_full_pack_capacity_before_merging(anna: Home) -> None:
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=6, variant="Still"))
    await anna.send(command("set_pack_size", food_id=WATER, pack_size=12, variant="Sprudel"))
    await anna.send(anna.add(WATER, units=1, variant="Still"))
    await anna.send(anna.add(WATER, units=1, variant="Sprudel"))
    await anna.send(
        command("use_up", lot=anna.key(WATER, variant="Still"), units=3, bottle_pack_size=6)
    )
    await anna.send(command("set_variant", lot=anna.key(WATER, variant="Still"), variant="Sprudel"))
    [lot] = await anna.lots()
    assert (lot["units"], lot["bottle_pack_size"], lot["missing_bottles"]) == (2, 12, 9)
