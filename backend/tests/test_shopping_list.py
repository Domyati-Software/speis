from typing import Any

from speis.foods.catalog import built_in_food_id
from tests.stock_helpers import CREAM, MILK, Home, command

EGGS = str(built_in_food_id("eggs"))


def listed(entries: list[dict[str, Any]]) -> list[tuple[str, int, bool]]:
    return [(entry["food_id"], entry["quantity"], entry["auto"]) for entry in entries]


async def test_using_up_the_last_one_puts_it_on_the_list(anna: Home) -> None:
    await anna.send(anna.add(units=2), anna.add(expires_on="2026-12-20"))

    await anna.send(command("use_up", lot=anna.key(), units=2))
    assert await anna.shopping() == []
    await anna.send(command("use_up", lot=anna.key(expires_on="2026-12-20")))

    [entry] = await anna.shopping()
    assert (entry["food_id"], entry["quantity"], entry["auto"], entry["added_by"]) == (
        MILK,
        1,
        True,
        None,
    )


async def test_leftovers_never_restock(anna: Home) -> None:
    food_id = str(built_in_food_id("leftovers"))
    await anna.send(anna.add(food_id), command("use_up", lot=anna.key(food_id)))
    assert not await anna.shopping()
    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    assert next(f["min_quantity"] for f in foods if f["id"] == food_id) == 0


async def test_a_food_with_no_minimum_stays_off_the_list(anna: Home) -> None:
    await anna.send(command("set_min_quantity", food_id=MILK, min_quantity=0), anna.add())

    await anna.send(command("use_up", lot=anna.key()))

    assert await anna.shopping() == []


async def test_below_its_minimum_a_food_goes_on_the_list_for_the_difference(anna: Home) -> None:
    cream = anna.key(CREAM)
    await anna.send(
        command("set_min_quantity", food_id=CREAM, min_quantity=4),
        anna.add(CREAM, units=4),
    )
    assert await anna.shopping() == []

    await anna.send(command("use_up", lot=cream, units=2))
    assert listed(await anna.shopping()) == [(CREAM, 2, True)]

    await anna.send(command("discard", lot=cream))
    assert listed(await anna.shopping()) == [(CREAM, 2, True)]

    await anna.send(anna.add(CREAM, units=3))
    assert await anna.shopping() == []


async def test_raising_the_minimum_tops_up_the_list_at_once(anna: Home) -> None:
    await anna.send(anna.add(CREAM))

    await anna.send(command("set_min_quantity", food_id=CREAM, min_quantity=4))

    assert listed(await anna.shopping()) == [(CREAM, 3, True)]
    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    assert next(f for f in foods if f["id"] == CREAM)["min_quantity"] == 4


async def test_the_minimum_never_lowers_what_the_list_asks_for(anna: Home) -> None:
    await anna.send(
        command("set_min_quantity", food_id=CREAM, min_quantity=4),
        anna.add(CREAM, units=4),
        command("shopping_add", food_id=CREAM, quantity=5),
        command("shopping_check", food_id=CREAM),
    )

    await anna.send(command("use_up", lot=anna.key(CREAM), units=2))

    [entry] = await anna.shopping()
    assert (entry["quantity"], entry["auto"]) == (5, False)
    assert entry["checked_at"] is not None


async def test_undo_puts_back_what_the_list_asked_for_before(anna: Home) -> None:
    cream = anna.key(CREAM)
    await anna.send(
        command("set_min_quantity", food_id=CREAM, min_quantity=4),
        anna.add(CREAM, units=4),
        command("use_up", lot=cream),
    )
    assert listed(await anna.shopping()) == [(CREAM, 1, True)]

    await anna.send(use_up := command("use_up", lot=cream, units=2))
    assert listed(await anna.shopping()) == [(CREAM, 3, True)]
    await anna.send(command("undo", event_id=use_up["id"]))

    assert listed(await anna.shopping()) == [(CREAM, 1, True)]
    assert [lot["units"] for lot in await anna.lots()] == [3]


async def test_a_nearly_empty_last_one_does_not_restock_until_used(anna: Home) -> None:
    await anna.send(anna.add())

    await anna.send(low := command("set_level", lot=anna.key(), level="low"))
    assert await anna.shopping() == []
    await anna.send(command("undo", event_id=low["id"]))

    assert await anna.shopping() == []
    assert [lot["level"] for lot in await anna.lots()] == ["full"]


async def test_a_nearly_empty_one_with_a_sealed_one_at_home_stays_off_the_list(
    anna: Home,
) -> None:
    await anna.send(anna.add(), anna.add(expires_on="2026-12-20"))

    await anna.send(command("set_level", lot=anna.key(), level="low"))

    assert await anna.shopping() == []


async def test_a_nearly_empty_one_does_not_count_toward_the_minimum(anna: Home) -> None:
    await anna.send(
        command("set_min_quantity", food_id=CREAM, min_quantity=3),
        anna.add(CREAM, units=2),
        anna.add(CREAM, expires_on="2026-12-06"),
    )
    assert await anna.shopping() == []

    await anna.send(command("set_level", lot=anna.key(CREAM, expires_on="2026-12-06"), level="low"))

    assert await anna.shopping() == []
    await anna.send(command("use_up", lot=anna.key(CREAM)))
    assert listed(await anna.shopping()) == [(CREAM, 2, True)]


async def test_nearly_empty_never_lowers_what_the_list_asks_for(anna: Home) -> None:
    await anna.send(anna.add(), command("shopping_add", food_id=MILK, quantity=5))

    await anna.send(command("set_level", lot=anna.key(), level="low"))

    assert listed(await anna.shopping()) == [(MILK, 5, False)]


async def test_the_minimum_leaves_an_entry_in_the_basket_alone(anna: Home) -> None:
    await anna.send(
        command("set_min_quantity", food_id=CREAM, min_quantity=3),
        anna.add(CREAM, units=3),
        command("shopping_add", food_id=CREAM),
        command("shopping_check", food_id=CREAM),
    )

    await anna.send(command("use_up", lot=anna.key(CREAM), units=2))

    [entry] = await anna.shopping()
    assert (entry["quantity"], entry["auto"]) == (1, False)
    assert entry["checked_at"] is not None


async def test_a_removed_entry_comes_back_only_with_the_next_use(
    anna: Home,
) -> None:
    await anna.send(anna.add(), command("shopping_add", food_id=MILK))
    await anna.send(command("shopping_remove", food_id=MILK))

    await anna.send(
        command("confirm", lot=anna.key()),
        command("move", lot=anna.key(), to_location_id=anna.pantry),
    )
    assert await anna.shopping() == []
    await anna.send(command("set_level", lot=anna.key(location_id=anna.pantry), level="low"))

    assert await anna.shopping() == []
    await anna.send(command("use_up", lot=anna.key(location_id=anna.pantry)))
    assert listed(await anna.shopping()) == [(MILK, 1, True)]


async def test_a_food_counted_by_the_piece_counts_its_minimum_in_pieces(anna: Home) -> None:
    eggs = anna.key(EGGS)
    await anna.send(
        anna.add(EGGS, units=13, pack_size=10),
        command("set_min_quantity", food_id=EGGS, min_quantity=10),
    )
    assert await anna.shopping() == []

    await anna.send(command("use_up", lot=eggs, units=7))

    assert listed(await anna.shopping()) == [(EGGS, 1, True)]


async def test_pieces_stay_off_the_list_by_default_while_any_are_left(anna: Home) -> None:
    eggs = anna.key(EGGS)
    await anna.send(anna.add(EGGS, units=4, pack_size=10))

    await anna.send(command("use_up", lot=eggs, units=3))
    assert await anna.shopping() == []
    await anna.send(command("use_up", lot=eggs))

    assert listed(await anna.shopping()) == [(EGGS, 1, True)]


async def test_unpacking_a_listed_food_takes_it_off_the_list(anna: Home) -> None:
    await anna.send(
        command("shopping_add", food_id=MILK, quantity=2),
        command("shopping_add", food_id=CREAM),
        command("shopping_check", food_id=CREAM),
    )

    await anna.send(anna.add(), anna.add(food_id=CREAM, date_kind="use_by"))

    [entry] = await anna.shopping()
    assert (entry["food_id"], entry["quantity"], entry["checked_at"]) == (MILK, 1, None)


async def test_the_shopping_list_merges_and_checks_entries(anna: Home) -> None:
    anna_id = (await anna.client.get("/api/me")).json()["id"]
    await anna.send(
        command("shopping_add", text="Zwiebeln"),
        command("shopping_add", text=" zwiebeln "),
        command("shopping_check", text="ZWIEBELN"),
    )

    [entry] = await anna.shopping()

    assert (entry["text"], entry["quantity"], entry["checked_by"], entry["auto"]) == (
        "Zwiebeln",
        2,
        anna_id,
        False,
    )
    assert await anna.lots() == []
    await anna.send(command("shopping_check", text="Zwiebeln", checked=False))
    assert (await anna.shopping())[0]["checked_at"] is None


async def test_undo_restores_the_minimum_and_its_automatic_shopping_entry(anna: Home) -> None:
    await anna.send(anna.add(CREAM), command("set_min_quantity", food_id=CREAM, min_quantity=0))
    change = command("set_min_quantity", food_id=CREAM, min_quantity=3)
    await anna.send(change)
    assert listed(await anna.shopping()) == [(CREAM, 2, True)]

    await anna.send(command("undo", event_id=change["id"]))
    assert await anna.shopping() == []
    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    assert next(f for f in foods if f["id"] == CREAM)["min_quantity"] == 0
