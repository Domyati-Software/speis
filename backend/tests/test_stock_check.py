import asyncio
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from tests.stock_helpers import MILK, Home, command


def check(home: Home, action: str, **counts: int) -> dict[str, Any]:
    return command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": home.key(), **counts}],
        purchase={"action": action, "packs": 1},
    )


async def minimum(home: Home) -> int:
    foods = (await home.client.get(f"/api/households/{home.id}/foods")).json()["foods"]
    return next(f["min_quantity"] for f in foods if f["id"] == MILK)


async def test_spoiled_needs_an_explicit_purchase(home: Home) -> None:
    await home.send(home.add(), command("discard", lot=home.key()))
    assert not await home.shopping()
    await home.send(home.add(), check(home, "buy", discarded=1))
    [entry] = await home.shopping()
    assert entry["quantity"] == 1
    assert not entry["auto"]


async def test_stop_restock_and_undo_preserve_consumption(home: Home) -> None:
    await home.send(home.add(), command("use_up", lot=home.key()))
    before = await home.shopping()
    assert before[0]["auto"]
    stop = command("set_min_quantity", food_id=MILK, min_quantity=0, remove_auto=True)
    await home.send(stop)
    assert await home.shopping() == []
    assert await minimum(home) == 0
    await home.send(command("undo", event_id=stop["id"]))
    assert await minimum(home) == 1
    assert await home.shopping() == before
    assert await home.lots() == []


async def test_stale_opt_out_preserves_manual_row_and_minimum(home: Home) -> None:
    await home.send(command("shopping_add", food_id=MILK))
    stop = command("set_min_quantity", food_id=MILK, min_quantity=0, remove_auto=True)
    [result] = await home.send(stop)
    assert result["reason"] == "stock_changed"
    assert await minimum(home) == 1
    assert len(await home.shopping()) == 1


async def impact(home: Home) -> dict[str, Any]:
    return (await home.client.get(f"/api/households/{home.id}/impact?month=2026-12-01")).json()


async def test_skip_preserves_manual_row_and_undo_reverses_the_whole_check(anna: Home) -> None:
    await anna.send(
        anna.add(unit_price_cents=159), command("shopping_add", food_id=MILK, quantity=5)
    )
    before = await anna.stock()
    skip = check(anna, "skip")
    skip["minimum"] = {"previous": 1, "quantity": 2}
    first, replay = await anna.send(skip, skip)
    assert first["saving"] == {"value_cents": 159, "currency": "EUR", "exact": True}
    assert replay["status"] == "duplicate"
    assert await minimum(anna) == 2
    assert await anna.shopping() == before["shopping"]
    report = await impact(anna)
    child = report["biggest_saves"][0]["id"]
    [result] = await anna.send(command("undo", event_id=child))
    assert result["reason"] == "cannot_undo"
    undo = command("undo", event_id=skip["id"])
    applied, retried = await anna.send(undo, undo)
    assert (applied["status"], retried["status"]) == ("applied", "duplicate")
    assert await minimum(anna) == 1
    assert await anna.stock() == before
    assert (await impact(anna))["rescued_cents"] == 0


async def test_requested_pack_survives_another_add(anna: Home) -> None:
    await anna.send(anna.add(), anna.add(), check(anna, "buy", gone=1))
    assert (await anna.lots())[0]["units"] == 1
    assert (await anna.shopping())[0]["quantity"] == 1
    assert (await impact(anna))["tally"]["eaten"] == 0


@pytest.mark.parametrize("kind", ["check_stock", "set_min_quantity"])
@pytest.mark.parametrize("newer", ["minimum", "list"])
async def test_undo_rejects_newer_changes_to_the_minimum_or_entry(
    anna: Home, kind: str, newer: str
) -> None:
    change = command("set_min_quantity", food_id=MILK, min_quantity=2)
    if kind == "check_stock":
        change = check(anna, "buy")
        change["minimum"] = {"previous": 1, "quantity": 2}
    next_change = (
        command("set_min_quantity", food_id=MILK, min_quantity=5)
        if newer == "minimum"
        else command("shopping_add", food_id=MILK, quantity=3)
    )
    await anna.send(anna.add(), change, next_change)
    [result] = await anna.send(command("undo", event_id=change["id"]))
    assert result["reason"] == "stock_changed"
    assert await minimum(anna) == (5 if newer == "minimum" else 2)
    assert (await anna.shopping())[0]["quantity"] == 4


async def stored_in_old_shape(settings: Settings, event_id: str, previous: int) -> None:
    """Rewrites a set_min_quantity event as events were stored before habit snapshots."""
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "update events set payload = (payload - 'habit') || jsonb_build_object("
                "'previous_min_quantity', cast(:previous as integer)) where id = :id"
            ),
            {"id": event_id, "previous": previous},
        )
    await engine.dispose()


async def test_a_minimum_stored_before_habit_snapshots_still_undoes(
    anna: Home, settings: Settings
) -> None:
    change = command("set_min_quantity", food_id=MILK, min_quantity=4)
    await anna.send(change)
    await stored_in_old_shape(settings, change["id"], previous=1)

    [result] = await anna.send(command("undo", event_id=change["id"]))

    assert result["status"] == "applied"
    assert await minimum(anna) == 1


async def test_a_minimum_stored_before_habit_snapshots_is_not_undone_over_a_newer_one(
    anna: Home, settings: Settings
) -> None:
    older = command("set_min_quantity", food_id=MILK, min_quantity=4)
    await anna.send(older)
    await stored_in_old_shape(settings, older["id"], previous=1)
    await anna.send(command("set_min_quantity", food_id=MILK, min_quantity=5))

    [result] = await anna.send(command("undo", event_id=older["id"]))

    assert result["reason"] == "stock_changed"
    assert await minimum(anna) == 5


async def test_large_merged_lot_split_and_undo(anna: Home) -> None:
    await anna.send(anna.add(units=999), anna.add(units=3))
    before = await anna.stock()
    change = check(anna, "buy", eaten=1000, discarded=2)
    await anna.send(change)
    assert await anna.lots() == []
    assert (await anna.shopping())[0]["quantity"] == 1
    assert (await impact(anna))["tally"] == {"eaten": 1000, "thrown_away": 2, "frozen": 0}
    assert (await anna.client.get(f"/api/households/{anna.id}/events")).status_code == 200
    await anna.send(command("undo", event_id=change["id"]))
    assert await anna.stock() == before
    assert (await impact(anna))["tally"] == {"eaten": 0, "thrown_away": 0, "frozen": 0}


async def test_stale_edit_cancels_every_change(anna: Home) -> None:
    await anna.send(anna.add(), anna.add(location_id=anna.freezer))
    before = await anna.stock()
    change = check(anna, "buy", eaten=1)
    change["minimum"] = {"previous": 1, "quantity": 3}
    change["edits"].append({"lot": anna.key(location_id=anna.freezer), "discarded": 2})
    [result] = await anna.send(change)
    assert result["reason"] == "stock_changed"
    assert await anna.stock() == before
    assert await minimum(anna) == 1


async def test_skip_requires_remaining_matching_stock(anna: Home) -> None:
    await anna.send(
        anna.add(),
        check(anna, "skip", gone=1),
        command("avoid_duplicate", food_id=MILK),
        anna.add(variant="Bio"),
        command("avoid_duplicate", food_id=MILK, variant="Oat"),
    )
    assert (await impact(anna))["rescued_items"] == 0
    assert await anna.shopping() == []


async def test_variant_and_prior_generic_row_share_shortfall(anna: Home) -> None:
    await anna.send(anna.add(variant="Oat"), command("shopping_add", food_id=MILK))
    buy = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": anna.key(variant="Oat"), "gone": 1}],
        minimum={"previous": 1, "quantity": 3},
        purchase={"action": "buy", "variant": "Oat", "packs": 1},
    )
    await anna.send(buy)
    assert {e["variant"]: e["quantity"] for e in await anna.shopping()} == {None: 2, "Oat": 1}
    await anna.send(command("undo", event_id=buy["id"]))
    assert {e["variant"]: e["quantity"] for e in await anna.shopping()} == {None: 1}


async def test_two_first_purchases_are_serialized(anna: Home) -> None:
    await anna.send(anna.add())
    results = await asyncio.gather(anna.send(check(anna, "buy")), anna.send(check(anna, "buy")))
    assert [batch[0]["status"] for batch in results] == ["applied", "applied"]
    assert (await anna.shopping())[0]["quantity"] == 2


async def test_stale_minimum_and_same_value_overwrite_are_both_conflicts(anna: Home) -> None:
    change = check(anna, "buy")
    change["minimum"] = {"previous": 1, "quantity": 3}
    stale = check(anna, "buy", gone=1)
    stale["minimum"] = {"previous": 1, "quantity": 0}
    await anna.send(anna.add(), change)
    same = command("set_min_quantity", food_id=MILK, min_quantity=3)
    await anna.send(same)
    before = await anna.stock()
    rejected = await anna.send(stale, command("undo", event_id=change["id"]))
    assert [result["reason"] for result in rejected] == ["stock_changed", "stock_changed"]
    assert await minimum(anna) == 3
    assert await anna.stock() == before


async def test_undo_preserves_later_lot_and_does_not_reverse_the_saving(anna: Home) -> None:
    skip = check(anna, "skip")
    await anna.send(anna.add(unit_price_cents=159), skip, anna.add())
    [result] = await anna.send(command("undo", event_id=skip["id"]))
    assert result["reason"] == "stock_changed"
    assert (await anna.lots())[0]["units"] == 2
    assert (await impact(anna))["rescued_cents"] == 159


async def test_positive_correction_preserves_the_receipt_price(anna: Home) -> None:
    correction = command("check_stock", food_id=MILK, edits=[{"lot": anna.key(), "increase": 1}])
    await anna.send(anna.add(unit_price_cents=159), correction)
    [skip] = await anna.send(check(anna, "skip"))
    assert skip["saving"] == {"value_cents": 159, "currency": "EUR", "exact": True}
    [again] = await anna.send(check(anna, "skip"))
    assert "saving" not in again


async def test_counted_recount_with_stale_expected_units_rejects_without_partial_write(
    anna: Home,
) -> None:
    await anna.send(anna.add(units=10))
    # Another member moves 2 units before the stale recount (observed 10 -> confirm 4) arrives.
    await anna.send(
        command("move", lot=anna.key(), to_location_id=anna.pantry, units=2),
    )
    before = await anna.stock()
    stale_recount = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": anna.key(), "gone": 6, "expected_units": 10}],
    )
    [rejected] = await anna.send(stale_recount)
    assert rejected == {"id": stale_recount["id"], "status": "rejected", "reason": "stock_changed"}
    assert await anna.stock() == before

    # Re-confirming against the live 8 units succeeds.
    fresh_recount = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": anna.key(), "gone": 4, "expected_units": 8}],
    )
    [applied] = await anna.send(fresh_recount)
    assert applied["status"] == "applied"
    fridge_lot = next(lot for lot in await anna.lots() if lot["location_id"] == anna.fridge)
    assert fridge_lot["units"] == 4
