import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from speis.domain import normalize_variant
from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.stock_helpers import (
    CREAM,
    MILK,
    PUDDING,
    Home,
    command,
    join,
    main_household,
    summary,
)

EGGS = str(built_in_food_id("eggs"))


def by_variant(lots: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(lots, key=lambda lot: lot["variant"] or "")


def variants(lots: list[dict[str, Any]]) -> list[tuple[str | None, int]]:
    return sorted(((lot["variant"], lot["units"]) for lot in lots), key=lambda v: v[0] or "")


async def test_an_add_shows_in_the_stock(anna: Home) -> None:
    anna_id = (await anna.client.get("/api/me")).json()["id"]

    results = await anna.send(add := anna.add(units=2))

    assert results == [{"id": add["id"], "status": "applied", "reason": None}]
    assert await anna.lots() == [
        {
            "food_id": MILK,
            "location_id": anna.fridge,
            "expires_on": "2026-12-10",
            "variant": None,
            "units": 2,
            "level": "full",
            "date_kind": "best_before",
            "opened_on": None,
            "needs_review": False,
            "estimated": False,
            "added_by": anna_id,
            "added_at": "2026-12-04T17:30:00Z",
            "last_confirmed_at": "2026-12-04T17:30:00Z",
            "last_confirmed_by": anna_id,
            "barcode": None,
            "receipt_text": None,
            "missing_bottles": 0,
            "bottle_pack_size": 1,
            "frozen_on": None,
        }
    ]


@pytest.mark.parametrize("way_in", ["add", "freeze", "move"])
async def test_food_that_goes_into_a_freezer_remembers_the_day(anna: Home, way_in: str) -> None:
    if way_in == "add":
        await anna.send(anna.add(location_id=anna.freezer))
    else:
        new_date = {"expires_on": "2027-03-01"} if way_in == "freeze" else {}
        await anna.send(anna.add())
        await anna.send(command(way_in, lot=anna.key(), to_location_id=anna.freezer, **new_date))

    [lot] = await anna.lots()

    assert (lot["location_id"], lot["frozen_on"]) == (anna.freezer, "2026-12-04")


async def test_food_taken_out_of_the_freezer_forgets_the_day(anna: Home) -> None:
    await anna.send(anna.add(location_id=anna.freezer))

    await anna.send(
        command("move", lot=anna.key(location_id=anna.freezer), to_location_id=anna.fridge)
    )

    [lot] = await anna.lots()
    assert (lot["location_id"], lot["frozen_on"]) == (anna.fridge, None)


Scenario = Callable[[Home], Awaitable[dict[str, Any]]]


async def _add_cmd(home: Home) -> dict[str, Any]:
    return home.add()


async def _lot_cmd(kind: str, home: Home, **fields: Any) -> dict[str, Any]:
    await home.send(home.add(units=3))
    return command(kind, lot=home.key(), **fields)


async def _use_up(home: Home) -> dict[str, Any]:
    return await _lot_cmd("use_up", home)


async def _discard(home: Home) -> dict[str, Any]:
    return await _lot_cmd("discard", home)


async def _gone(home: Home) -> dict[str, Any]:
    return await _lot_cmd("gone", home)


async def _set_level(home: Home) -> dict[str, Any]:
    return await _lot_cmd("set_level", home, level="low")


async def _open(home: Home) -> dict[str, Any]:
    return await _lot_cmd("open", home, opened_expires_on="2026-12-07")


async def _freeze(home: Home) -> dict[str, Any]:
    return await _lot_cmd("freeze", home, to_location_id=home.freezer, expires_on="2027-03-01")


async def _move(home: Home) -> dict[str, Any]:
    return await _lot_cmd("move", home, to_location_id=home.pantry, units=1)


async def _set_expiry(home: Home) -> dict[str, Any]:
    return await _lot_cmd("set_expiry", home, expires_on="2026-12-12", date_kind="use_by")


async def _set_variant(home: Home) -> dict[str, Any]:
    return await _lot_cmd("set_variant", home, variant="Bio")


async def _confirm(home: Home) -> dict[str, Any]:
    return await _lot_cmd("confirm", home) | {"occurred_at": "2026-12-05T08:00:00+01:00"}


async def _create_food(home: Home) -> dict[str, Any]:
    return command(
        "create_food", name="Hafermilch Barista", category="dairy", location_kind="pantry"
    )


async def _rename_food(home: Home) -> dict[str, Any]:
    await home.send(custom := await _create_food(home))
    return command("rename_food", food_id=custom["id"], name="Haferdrink Barista")


async def _set_food_icon(home: Home) -> dict[str, Any]:
    return command("set_food_icon", food_id=MILK, icon="jug")


async def _shopping_set_quantity(home: Home) -> dict[str, Any]:
    await home.send(command("shopping_add", text="Zwiebeln"))
    return command("shopping_set_quantity", text="zwiebeln", quantity=3)


async def _set_min_quantity(home: Home) -> dict[str, Any]:
    return command("set_min_quantity", food_id=MILK, min_quantity=0)


async def _shopping_add(home: Home) -> dict[str, Any]:
    return command("shopping_add", food_id=MILK, quantity=2)


async def _shopping_check(home: Home) -> dict[str, Any]:
    await home.send(command("shopping_add", text="Zwiebeln"))
    return command("shopping_check", text="zwiebeln")


async def _shopping_remove(home: Home) -> dict[str, Any]:
    await home.send(command("shopping_add", text="Zwiebeln"))
    return command("shopping_remove", text="Zwiebeln")


async def _link_barcode(home: Home) -> dict[str, Any]:
    return command("link_barcode", barcode="4006381333931", food_id=MILK)


async def _link_receipt_text(home: Home) -> dict[str, Any]:
    return command("link_receipt_text", text="H-MILCH", food_id=MILK)


async def _save_recipe(home: Home) -> dict[str, Any]:
    return command(
        "save_recipe",
        recipe_id=str(uuid.uuid4()),
        name="Pfannkuchen",
        servings=2,
        steps="Rühren, braten.",
        ingredients=[{"food_id": MILK, "amount": "500 ml"}],
    )


async def _undo(home: Home) -> dict[str, Any]:
    await home.send(add := home.add())
    return command("undo", event_id=add["id"])


SCENARIOS: dict[str, Scenario] = {
    "add": _add_cmd,
    "use_up": _use_up,
    "discard": _discard,
    "gone": _gone,
    "set_level": _set_level,
    "open": _open,
    "freeze": _freeze,
    "move": _move,
    "set_expiry": _set_expiry,
    "confirm": _confirm,
    "set_variant": _set_variant,
    "create_food": _create_food,
    "rename_food": _rename_food,
    "set_food_icon": _set_food_icon,
    "set_min_quantity": _set_min_quantity,
    "link_barcode": _link_barcode,
    "link_receipt_text": _link_receipt_text,
    "shopping_add": _shopping_add,
    "shopping_check": _shopping_check,
    "shopping_set_quantity": _shopping_set_quantity,
    "shopping_remove": _shopping_remove,
    "save_recipe": _save_recipe,
    "undo": _undo,
}


async def observe(home: Home) -> list[Any]:
    """Everything a command can change, as the API shows it."""
    paths = ("stock", "foods", "barcodes", "receipts/links", "recipes")
    return [await home.get_json(path) for path in paths]


@pytest.mark.parametrize("kind", SCENARIOS)
async def test_every_command_applies_once(anna: Home, kind: str) -> None:
    cmd = await SCENARIOS[kind](anna)
    before = await observe(anna)

    first = await anna.send(cmd)
    after = await observe(anna)
    replay = await anna.send(cmd)

    assert first == [{"id": cmd["id"], "status": "applied", "reason": None}]
    assert after != before
    assert replay == [{"id": cmd["id"], "status": "duplicate", "reason": None}]
    assert await observe(anna) == after


async def test_the_command_effects(anna: Home) -> None:
    await anna.send(anna.add(units=3))

    await anna.send(
        command("open", lot=anna.key(), opened_expires_on="2026-12-07"),
        command("freeze", lot=anna.key(), to_location_id=anna.freezer, expires_on="2027-03-01"),
    )

    assert summary(await anna.lots()) == sorted(
        [
            (MILK, anna.fridge, "2026-12-07", 1, "full", "2026-12-04", "best_before"),
            (MILK, anna.freezer, "2027-03-01", 2, "full", "", "best_before"),
        ]
    )


async def test_a_rejected_command_is_not_recorded(anna: Home) -> None:
    unknown_food = anna.add(food_id=str(uuid.uuid4()))
    unknown_location = anna.add(location_id=str(uuid.uuid4()))
    bad_entry = command("shopping_add", food_id=MILK, text="Milch")
    gone_event = command("undo", event_id=str(uuid.uuid4()))
    good = anna.add()

    results = await anna.send(unknown_food, unknown_location, bad_entry, gone_event, good)

    assert [(r["status"], r["reason"]) for r in results] == [
        ("rejected", "food_not_found"),
        ("rejected", "location_not_found"),
        ("rejected", "invalid_entry"),
        ("rejected", "event_not_found"),
        ("applied", None),
    ]
    assert (await anna.send(unknown_food))[0]["status"] == "rejected"
    assert len(await anna.lots()) == 1


async def test_another_households_food_and_location_are_rejected(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    custom = command("create_food", name="Bens Brot", category="bread", location_kind="pantry")
    await ben.send(custom)

    results = await anna.send(anna.add(food_id=custom["id"]), anna.add(location_id=ben.fridge))

    assert [r["reason"] for r in results] == ["food_not_found", "location_not_found"]


async def test_a_command_id_another_household_used_is_new_here(
    anna: Home, make_user: MakeUser
) -> None:
    """Only a food's id is global, as it is the id of the command that created it."""
    ben = await Home.of(await make_user("Ben"))
    bens = anna.add()
    food = command("create_food", name="Brot", category="bread", location_kind="pantry")
    listed = command("shopping_add", food_id=MILK)
    await ben.send({**bens, "location_id": ben.fridge}, food, listed)

    results = await anna.send(bens, food, listed)
    [again] = await anna.send(bens)

    assert [r["status"] for r in results] == ["applied", "rejected", "applied"]
    assert again["status"] == "duplicate"
    assert len(await anna.shopping()) == 1
    assert [lot["units"] for lot in await anna.lots()] == [1]
    assert [lot["units"] for lot in await ben.lots()] == [1]


async def test_create_food_adds_a_searchable_custom_food(anna: Home) -> None:
    custom = command(
        "create_food", name="Hafermilch Barista", category="dairy", location_kind="pantry"
    )
    await anna.send(custom, anna.add(food_id=custom["id"], location_id=anna.pantry))

    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    found = (
        await anna.client.get(
            f"/api/households/{anna.id}/foods/search", params={"q": "hafermilch bar"}
        )
    ).json()

    food = next(f for f in foods if f["id"] == custom["id"])
    assert (food["custom"], food["name"], food["short"]) == (
        True,
        {"de": "Hafermilch Barista", "en": "Hafermilch Barista"},
        {"de": "Ha", "en": "Ha"},
    )
    assert found[0]["id"] == custom["id"]
    assert (await anna.lots())[0]["food_id"] == custom["id"]


async def test_create_food_refuses_an_id_a_built_in_food_could_take(anna: Home) -> None:
    squat = {
        **command("create_food", name="Räuchertofu", category="pantry", location_kind="pantry"),
        "id": str(built_in_food_id("tofu_smoked")),
    }

    [result] = await anna.send(squat)

    assert (result["status"], result["reason"]) == ("rejected", "invalid_entry")


async def test_rename_food_renames_a_custom_food_for_search_too(anna: Home) -> None:
    custom = command("create_food", name="Hafermlich", category="dairy", location_kind="pantry")
    await anna.send(custom)

    results = await anna.send(
        command("rename_food", food_id=custom["id"], name=" Hafermilch "),
        command("rename_food", food_id=MILK, name="Kuhmilch"),
    )

    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    names = {f["id"]: f["name"]["de"] for f in foods}
    search = f"/api/households/{anna.id}/foods/search"
    found = (await anna.client.get(search, params={"q": "hafermilch"})).json()
    old = (await anna.client.get(search, params={"q": "hafermlich"})).json()
    assert [(r["status"], r["reason"]) for r in results] == [
        ("applied", None),
        ("rejected", "food_not_found"),
    ]
    assert (names[custom["id"]], names[MILK]) == ("Hafermilch", "Milch")
    assert custom["id"] in [f["id"] for f in found]
    assert "Hafermlich" not in [f["name"]["de"] for f in old]


async def test_the_quantity_of_a_list_entry_can_be_set_and_undone(anna: Home) -> None:
    await anna.send(command("shopping_add", food_id=MILK))
    change = command("shopping_set_quantity", food_id=MILK, quantity=4)

    await anna.send(change, command("shopping_set_quantity", text="Brot", quantity=2))
    after = await anna.shopping()
    await anna.send(command("undo", event_id=change["id"]))

    assert [(e["food_id"], e["quantity"]) for e in after] == [(MILK, 4)]
    assert [(e["food_id"], e["quantity"]) for e in await anna.shopping()] == [(MILK, 1)]


async def test_quantity_change_keeps_the_order_of_entries_added_together(anna: Home) -> None:
    await anna.send(command("shopping_add", text="Brot"), command("shopping_add", text="Käse"))
    first, second = await anna.shopping()
    assert first["added_at"] == second["added_at"]

    await anna.send(command("shopping_set_quantity", text=first["text"], quantity=2))

    assert [(e["text"], e["quantity"]) for e in await anna.shopping()] == [
        (first["text"], 2),
        (second["text"], 1),
    ]


async def test_gone_counts_neither_as_eaten_nor_as_thrown_away(anna: Home) -> None:
    now = datetime.now().astimezone()
    await anna.send(anna.add(occurred_at=now.isoformat()))

    await anna.send(command("gone", lot=anna.key(), occurred_at=now.isoformat()))

    stats = (await anna.client.get(f"/api/households/{anna.id}/stats")).json()
    assert await anna.lots() == []
    assert stats["this_month"] == {"eaten": 0, "frozen": 0, "thrown_away": 0}
    assert await anna.shopping() == []


async def test_the_stock_answers_304_while_unchanged(anna: Home) -> None:
    url = f"/api/households/{anna.id}/stock"
    first = await anna.client.get(url)

    unchanged = await anna.client.get(url, headers={"if-none-match": first.headers["etag"]})
    await anna.send(anna.add())
    changed = await anna.client.get(url, headers={"if-none-match": first.headers["etag"]})

    assert unchanged.status_code == 304
    assert unchanged.content == b""
    assert changed.status_code == 200
    assert changed.headers["etag"] != first.headers["etag"]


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


def listed(entries: list[dict[str, Any]]) -> list[tuple[str, int, bool]]:
    return [(entry["food_id"], entry["quantity"], entry["auto"]) for entry in entries]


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


async def test_undo_restores_the_lot_and_the_list(anna: Home) -> None:
    await anna.send(anna.add(units=1, expires_on="2026-12-05"))
    stock_before = await anna.stock()
    use_up = command("use_up", lot=anna.key(expires_on="2026-12-05"))
    await anna.send(use_up)
    assert len(await anna.shopping()) == 1

    results = await anna.send(undo := command("undo", event_id=use_up["id"]))
    again = await anna.send(command("undo", event_id=use_up["id"]))

    assert results[0]["status"] == "applied"
    assert again[0]["status"] == "applied"
    assert await anna.stock() == stock_before
    cannot = await anna.send(command("undo", event_id=undo["id"]))
    assert cannot[0]["reason"] == "cannot_undo"


async def test_two_variants_are_two_lots_and_the_same_variant_merges(anna: Home) -> None:
    await anna.send(
        anna.add(PUDDING, variant="Schoko"),
        anna.add(PUDDING, variant="Vanille"),
        anna.add(PUDDING, variant="Schoko", units=2),
    )

    assert variants(await anna.lots()) == [("Schoko", 3), ("Vanille", 1)]


async def test_a_variant_is_compared_after_spaces_are_tidied(anna: Home) -> None:
    await anna.send(
        anna.add(PUDDING, variant="Dark  Schoko"),
        anna.add(PUDDING, variant="  Dark Schoko "),
        anna.add(PUDDING, variant=""),
        anna.add(PUDDING, variant="  "),
    )

    assert variants(await anna.lots()) == [(None, 2), ("Dark Schoko", 2)]


async def test_set_variant_moves_the_lot_merges_it_and_undo_brings_it_back(anna: Home) -> None:
    await anna.send(
        anna.add(PUDDING, units=2, variant="Vanille"),
        anna.add(PUDDING, units=3, variant="Schoko"),
    )
    before = await anna.lots()

    await anna.send(
        rename := command("set_variant", lot=anna.key(PUDDING, variant="Vanille"), variant="Schoko")
    )
    merged = variants(await anna.lots())
    await anna.send(command("undo", event_id=rename["id"]))

    assert merged == [("Schoko", 5)]
    assert by_variant(await anna.lots()) == by_variant(before)


async def test_the_variant_of_a_thrown_away_lot_shows_in_the_waste_log(anna: Home) -> None:
    await anna.send(anna.add(PUDDING, variant="Schoko"))
    await anna.send(command("discard", lot=anna.key(PUDDING, variant="Schoko")))

    waste = (
        await anna.client.get(f"/api/households/{anna.id}/waste", params={"month": "2026-12-01"})
    ).json()

    assert [(e["food_id"], e["variant"]) for e in waste["entries"]] == [(PUDDING, "Schoko")]


@pytest.mark.parametrize(
    ("text", "variant"),
    [
        ("Schoko", "Schoko"),
        ("  Schoko  ", "Schoko"),
        ("Dark \t Schoko", "Dark Schoko"),
        ("", None),
        ("   ", None),
        (None, None),
    ],
)
def test_normalize_variant(text: str | None, variant: str | None) -> None:
    assert normalize_variant(text) == variant


async def test_the_history_of_a_food_pages_backwards(anna: Home) -> None:
    adds = [anna.add(expires_on=f"2026-12-1{i}") for i in range(5)]
    await anna.send(*adds, anna.add(food_id=CREAM, date_kind="use_by"))
    await anna.send(command("undo", event_id=adds[0]["id"]))
    url = f"/api/households/{anna.id}/events"

    first = (await anna.client.get(url, params={"food_id": MILK, "limit": 3})).json()
    second = (
        await anna.client.get(
            url, params={"food_id": MILK, "limit": 3, "before": first["next_before"]}
        )
    ).json()

    ids = [event["id"] for event in first["events"] + second["events"]]
    assert ids[1:] == [add["id"] for add in reversed(adds)]
    assert first["events"][0]["kind"] == "undo"
    third = (
        await anna.client.get(
            url, params={"food_id": MILK, "limit": 3, "before": second["next_before"]}
        )
    ).json()
    assert third == {"events": [], "next_before": None}
    oldest = second["events"][-1]
    assert (oldest["undone"], oldest["units"], oldest["command"]["expires_on"]) == (
        True,
        1,
        "2026-12-10",
    )


async def test_stats_count_rescued_eaten_frozen_and_thrown_away(anna: Home) -> None:
    now = datetime.now().astimezone()
    today = now.date()

    def at(cmd: dict[str, Any]) -> dict[str, Any]:
        return cmd | {"occurred_at": now.isoformat()}

    soon, later = str(today + timedelta(days=2)), str(today + timedelta(days=20))
    await anna.send(
        at(anna.add(units=3, expires_on=soon)),
        at(anna.add(food_id=CREAM, units=2, expires_on=later, date_kind="use_by")),
    )
    await anna.send(
        at(command("use_up", lot=anna.key(expires_on=soon), units=2)),
        at(command("use_up", lot=anna.key(food_id=CREAM, expires_on=later))),
        at(command("discard", lot=anna.key(expires_on=soon))),
        at(
            command(
                "freeze",
                lot=anna.key(food_id=CREAM, expires_on=later),
                to_location_id=anna.freezer,
                expires_on=str(today + timedelta(days=90)),
            )
        ),
    )

    stats = (await anna.client.get(f"/api/households/{anna.id}/stats")).json()

    assert stats["rescued_this_week"] == 2
    assert stats["this_month"] == {"eaten": 3, "frozen": 1, "thrown_away": 1}
    assert stats["last_month"] == {"eaten": 0, "frozen": 0, "thrown_away": 0}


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


@pytest.fixture
async def two_homes(make_user: MakeUser) -> tuple[tuple[Home, Home], tuple[Home, Home]]:
    """Two households that Anna and Ben share, so one scenario can run in two orders."""
    anna_client, ben_client = await make_user("Anna"), await make_user("Ben")
    first = await main_household(anna_client)
    second = (await anna_client.post("/api/households", json={"name": "Zweitwohnung"})).json()["id"]
    for household_id in (first, second):
        code = (await anna_client.post(f"/api/households/{household_id}/invites")).json()["code"]
        await ben_client.post(f"/api/invites/{code}/accept")
    return (
        (await Home.of(anna_client, first), await Home.of(ben_client, first)),
        (await Home.of(anna_client, second), await Home.of(ben_client, second)),
    )


def by_kind(home: Home, lots: list[dict[str, Any]]) -> list[tuple[Any, ...]]:
    kinds = {home.fridge: "fridge", home.freezer: "freezer", home.pantry: "pantry"}
    return summary([lot | {"location_id": kinds[lot["location_id"]]} for lot in lots])


Phone = Callable[[Home], dict[str, Any]]

CONVERGENCE: dict[str, tuple[Phone, Phone]] = {
    "both phones use up the last milk": (
        lambda h: command("use_up", lot=h.key()),
        lambda h: command("use_up", lot=h.key()),
    ),
    "one phone adds while the other uses up": (
        lambda h: h.add(units=2),
        lambda h: command("use_up", lot=h.key()),
    ),
    "a move merges into a lot the other phone adds": (
        lambda h: command("move", lot=h.key(), to_location_id=h.pantry),
        lambda h: h.add(location_id=h.pantry),
    ),
    "a new date merges into a lot the other phone adds": (
        lambda h: command(
            "set_expiry", lot=h.key(), expires_on="2026-12-14", date_kind="best_before"
        ),
        lambda h: h.add(expires_on="2026-12-14"),
    ),
    "a new variant merges into a lot the other phone adds": (
        lambda h: command("set_variant", lot=h.key(), variant="Bio"),
        lambda h: h.add(variant="Bio"),
    ),
    "both phones add the same food": (
        lambda h: h.add(),
        lambda h: h.add(units=3),
    ),
}


@pytest.mark.parametrize("scenario", CONVERGENCE)
async def test_two_phones_converge_in_either_order(
    two_homes: tuple[tuple[Home, Home], tuple[Home, Home]], scenario: str
) -> None:
    anna_phone, ben_phone = CONVERGENCE[scenario]
    (anna1, ben1), (anna2, ben2) = two_homes
    await anna1.send(anna1.add())
    await anna2.send(anna2.add())

    await anna1.send(anna_phone(anna1))
    await ben1.send(ben_phone(ben1))
    await ben2.send(ben_phone(ben2))
    await anna2.send(anna_phone(anna2))

    assert by_kind(anna1, await anna1.lots()) == by_kind(anna2, await anna2.lots())


async def test_the_second_use_up_of_the_last_milk_records_that_it_removed_nothing(
    two_homes: tuple[tuple[Home, Home], tuple[Home, Home]],
) -> None:
    (anna, ben), _ = two_homes
    await anna.send(anna.add())
    await anna.send(first := command("use_up", lot=anna.key()))
    await ben.send(second := command("use_up", lot=ben.key()))

    events = (await anna.client.get(f"/api/households/{anna.id}/events")).json()["events"]

    units = {event["id"]: event["units"] for event in events}
    assert (units[first["id"]], units[second["id"]]) == (1, 0)


async def milk_kind(home: Home) -> str:
    return next(f for f in (await home.foods())["foods"] if f["id"] == MILK)["date_kind"]


async def test_confirming_an_estimated_label_teaches_only_this_household(
    two_homes: tuple[tuple[Home, Home], tuple[Home, Home]],
) -> None:
    (anna, _), (other, _) = two_homes

    def correction() -> dict[str, Any]:
        return command(
            "set_expiry",
            lot=anna.key(),
            expires_on="2026-12-10",
            date_kind="use_by",
            estimated=True,
            confirm_date_kind=True,
        )

    await anna.send(correction())
    assert await milk_kind(anna) == "best_before"
    await anna.send(anna.add(estimated=True))
    await anna.send(correction())
    assert await milk_kind(anna) == "use_by"
    assert await milk_kind(other) == "best_before"


async def test_explicit_set_expiry_teaches_date_kind(anna: Home) -> None:
    await anna.send(anna.add(estimated=True))
    await anna.send(
        command(
            "set_expiry",
            lot=anna.key(),
            expires_on="2026-12-12",
            date_kind="use_by",
            estimated=False,
        )
    )

    assert await milk_kind(anna) == "use_by"


async def test_last_explicit_label_survives_estimates_and_undated_adds(anna: Home) -> None:
    await anna.send(anna.add(date_kind="use_by"))
    await anna.send(anna.add(expires_on=None), anna.add(expires_on="2026-12-11", estimated=True))
    assert await milk_kind(anna) == "use_by"

    await anna.send(
        command("set_expiry", lot=anna.key(), expires_on="2026-12-10", date_kind="best_before")
    )
    await anna.send(anna.add(date_kind="use_by", estimated=True, expires_on="2026-12-12"))
    assert await milk_kind(anna) == "best_before"


async def test_undo_restores_the_minimum_and_its_automatic_shopping_entry(anna: Home) -> None:
    await anna.send(anna.add(CREAM), command("set_min_quantity", food_id=CREAM, min_quantity=0))
    change = command("set_min_quantity", food_id=CREAM, min_quantity=3)
    await anna.send(change)
    assert listed(await anna.shopping()) == [(CREAM, 2, True)]

    await anna.send(command("undo", event_id=change["id"]))
    assert await anna.shopping() == []
    foods = (await anna.client.get(f"/api/households/{anna.id}/foods")).json()["foods"]
    assert next(f for f in foods if f["id"] == CREAM)["min_quantity"] == 0


async def test_avoided_purchase_requires_a_known_food_and_replays_once(anna: Home) -> None:
    skip = command("avoid_duplicate", food_id=MILK)
    results = await anna.send(command("avoid_duplicate", food_id=str(uuid.uuid4())), skip, skip)
    assert results[0]["reason"] == "food_not_found"
    assert [r["status"] for r in results] == ["rejected", "applied", "duplicate"]


async def test_stale_undo_cannot_erase_another_members_units(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await join(anna, await make_user("Ben"))
    first, second = anna.add(units=1), ben.add(units=2)
    await anna.send(first)
    await ben.send(second)
    [result] = await anna.send(command("undo", event_id=first["id"]))
    assert result["reason"] == "stock_changed"
    assert [lot["units"] for lot in await anna.lots()] == [3]
    await ben.send(command("undo", event_id=second["id"]))
    assert [lot["units"] for lot in await anna.lots()] == [1]
    await anna.send(command("undo", event_id=first["id"]))
    assert not await anna.lots()


async def test_undo_respects_later_shopping_edits_in_a_batch(anna: Home) -> None:
    first = command("shopping_add", text="Soap")
    results = await anna.send(
        first, command("shopping_add", text="soap"), command("undo", event_id=first["id"])
    )
    assert results[-1]["reason"] == "stock_changed"
    assert [item["quantity"] for item in await anna.shopping()] == [2]


async def test_after_undo_blocks_replacement_when_undo_is_rejected_by_new_stock(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await join(anna, await make_user("Ben"))
    lot = {"food_id": MILK, "location_id": anna.fridge, "expires_on": "2026-12-10"}
    await anna.send(anna.add(MILK, expires_on="2026-12-10", units=1))
    eaten = command("use_up", lot=lot, units=1)
    await anna.send(eaten)
    assert not await anna.lots()

    # Another member restocks the exact same lot key before Anna reclassifies.
    await ben.send(ben.add(MILK, expires_on="2026-12-10", units=1))
    assert [row["units"] for row in await anna.lots()] == [1]

    undo_cmd = command("undo", event_id=eaten["id"])
    reclassify = command("discard", lot=lot, units=1, after_undo=undo_cmd["id"])
    results = await anna.send(undo_cmd, reclassify)
    assert [r["status"] for r in results] == ["rejected", "rejected"]
    assert [r["reason"] for r in results] == ["stock_changed", "stock_changed"]
    # Ben's newly added unit survives untouched.
    assert [row["units"] for row in await anna.lots()] == [1]

    # When no conflicting writer exists, the conditional reclassification succeeds atomically.
    eaten_ben = command("use_up", lot=lot, units=1)
    await anna.send(eaten_ben)
    undo_ok = command("undo", event_id=eaten_ben["id"])
    discard_ok = command("discard", lot=lot, units=1, after_undo=undo_ok["id"])
    ok_results = await anna.send(undo_ok, discard_ok)
    assert [r["status"] for r in ok_results] == ["applied", "applied"]
    assert not await anna.lots()
