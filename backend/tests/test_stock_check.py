import asyncio
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command


@pytest.fixture
async def home(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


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


async def test_skip_preserves_manual_row_and_undo_reverses_the_whole_check(home: Home) -> None:
    await home.send(
        home.add(unit_price_cents=159), command("shopping_add", food_id=MILK, quantity=5)
    )
    before = await home.stock()
    skip = check(home, "skip")
    skip["minimum"] = {"previous": 1, "quantity": 2}
    first, replay = await home.send(skip, skip)
    assert first["saving"] == {"value_cents": 159, "currency": "EUR", "exact": True}
    assert replay["status"] == "duplicate"
    assert await minimum(home) == 2
    assert await home.shopping() == before["shopping"]
    report = await impact(home)
    child = report["biggest_saves"][0]["id"]
    [result] = await home.send(command("undo", event_id=child))
    assert result["reason"] == "cannot_undo"
    undo = command("undo", event_id=skip["id"])
    applied, retried = await home.send(undo, undo)
    assert (applied["status"], retried["status"]) == ("applied", "duplicate")
    assert await minimum(home) == 1
    assert await home.stock() == before
    assert (await impact(home))["rescued_cents"] == 0


async def test_requested_pack_survives_another_add(home: Home) -> None:
    await home.send(home.add(), home.add(), check(home, "buy", gone=1))
    assert (await home.lots())[0]["units"] == 1
    assert (await home.shopping())[0]["quantity"] == 1
    assert (await impact(home))["tally"]["eaten"] == 0


@pytest.mark.parametrize("kind", ["check_stock", "set_min_quantity"])
@pytest.mark.parametrize("newer", ["minimum", "list"])
async def test_undo_rejects_newer_changes_to_the_minimum_or_entry(
    home: Home, kind: str, newer: str
) -> None:
    change = command("set_min_quantity", food_id=MILK, min_quantity=2)
    if kind == "check_stock":
        change = check(home, "buy")
        change["minimum"] = {"previous": 1, "quantity": 2}
    next_change = (
        command("set_min_quantity", food_id=MILK, min_quantity=5)
        if newer == "minimum"
        else command("shopping_add", food_id=MILK, quantity=3)
    )
    await home.send(home.add(), change, next_change)
    [result] = await home.send(command("undo", event_id=change["id"]))
    assert result["reason"] == "stock_changed"
    assert await minimum(home) == (5 if newer == "minimum" else 2)
    assert (await home.shopping())[0]["quantity"] == 4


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
    home: Home, settings: Settings
) -> None:
    change = command("set_min_quantity", food_id=MILK, min_quantity=4)
    await home.send(change)
    await stored_in_old_shape(settings, change["id"], previous=1)

    [result] = await home.send(command("undo", event_id=change["id"]))

    assert result["status"] == "applied"
    assert await minimum(home) == 1


async def test_a_minimum_stored_before_habit_snapshots_is_not_undone_over_a_newer_one(
    home: Home, settings: Settings
) -> None:
    older = command("set_min_quantity", food_id=MILK, min_quantity=4)
    await home.send(older)
    await stored_in_old_shape(settings, older["id"], previous=1)
    await home.send(command("set_min_quantity", food_id=MILK, min_quantity=5))

    [result] = await home.send(command("undo", event_id=older["id"]))

    assert result["reason"] == "stock_changed"
    assert await minimum(home) == 5


async def test_large_merged_lot_split_and_undo(home: Home) -> None:
    await home.send(home.add(units=999), home.add(units=3))
    before = await home.stock()
    change = check(home, "buy", eaten=1000, discarded=2)
    await home.send(change)
    assert await home.lots() == []
    assert (await home.shopping())[0]["quantity"] == 1
    assert (await impact(home))["tally"] == {"eaten": 1000, "thrown_away": 2, "frozen": 0}
    assert (await home.client.get(f"/api/households/{home.id}/events")).status_code == 200
    await home.send(command("undo", event_id=change["id"]))
    assert await home.stock() == before
    assert (await impact(home))["tally"] == {"eaten": 0, "thrown_away": 0, "frozen": 0}


async def test_stale_edit_cancels_every_change(home: Home) -> None:
    await home.send(home.add(), home.add(location_id=home.freezer))
    before = await home.stock()
    change = check(home, "buy", eaten=1)
    change["minimum"] = {"previous": 1, "quantity": 3}
    change["edits"].append({"lot": home.key(location_id=home.freezer), "discarded": 2})
    [result] = await home.send(change)
    assert result["reason"] == "stock_changed"
    assert await home.stock() == before
    assert await minimum(home) == 1


async def test_skip_requires_remaining_matching_stock(home: Home) -> None:
    await home.send(
        home.add(),
        check(home, "skip", gone=1),
        command("avoid_duplicate", food_id=MILK),
        home.add(variant="Bio"),
        command("avoid_duplicate", food_id=MILK, variant="Oat"),
    )
    assert (await impact(home))["rescued_items"] == 0
    assert await home.shopping() == []


async def test_variant_and_prior_generic_row_share_shortfall(home: Home) -> None:
    await home.send(home.add(variant="Oat"), command("shopping_add", food_id=MILK))
    buy = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": home.key(variant="Oat"), "gone": 1}],
        minimum={"previous": 1, "quantity": 3},
        purchase={"action": "buy", "variant": "Oat", "packs": 1},
    )
    await home.send(buy)
    assert {e["variant"]: e["quantity"] for e in await home.shopping()} == {None: 2, "Oat": 1}
    await home.send(command("undo", event_id=buy["id"]))
    assert {e["variant"]: e["quantity"] for e in await home.shopping()} == {None: 1}


async def test_two_first_purchases_are_serialized(home: Home) -> None:
    await home.send(home.add())
    results = await asyncio.gather(home.send(check(home, "buy")), home.send(check(home, "buy")))
    assert [batch[0]["status"] for batch in results] == ["applied", "applied"]
    assert (await home.shopping())[0]["quantity"] == 2


async def test_stale_minimum_and_same_value_overwrite_are_both_conflicts(home: Home) -> None:
    change = check(home, "buy")
    change["minimum"] = {"previous": 1, "quantity": 3}
    stale = check(home, "buy", gone=1)
    stale["minimum"] = {"previous": 1, "quantity": 0}
    await home.send(home.add(), change)
    same = command("set_min_quantity", food_id=MILK, min_quantity=3)
    await home.send(same)
    before = await home.stock()
    rejected = await home.send(stale, command("undo", event_id=change["id"]))
    assert [result["reason"] for result in rejected] == ["stock_changed", "stock_changed"]
    assert await minimum(home) == 3
    assert await home.stock() == before


async def test_undo_preserves_later_lot_and_does_not_reverse_the_saving(home: Home) -> None:
    skip = check(home, "skip")
    await home.send(home.add(unit_price_cents=159), skip, home.add())
    [result] = await home.send(command("undo", event_id=skip["id"]))
    assert result["reason"] == "stock_changed"
    assert (await home.lots())[0]["units"] == 2
    assert (await impact(home))["rescued_cents"] == 159


async def test_positive_correction_preserves_the_receipt_price(home: Home) -> None:
    correction = command("check_stock", food_id=MILK, edits=[{"lot": home.key(), "increase": 1}])
    await home.send(home.add(unit_price_cents=159), correction)
    [skip] = await home.send(check(home, "skip"))
    assert skip["saving"] == {"value_cents": 159, "currency": "EUR", "exact": True}
    [again] = await home.send(check(home, "skip"))
    assert "saving" not in again


async def test_counted_recount_with_stale_expected_units_rejects_without_partial_write(
    home: Home,
) -> None:
    await home.send(home.add(units=10))
    # Another member moves 2 units before the stale recount (observed 10 -> confirm 4) arrives.
    await home.send(
        command("move", lot=home.key(), to_location_id=home.pantry, units=2),
    )
    before = await home.stock()
    stale_recount = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": home.key(), "gone": 6, "expected_units": 10}],
    )
    [rejected] = await home.send(stale_recount)
    assert rejected == {"id": stale_recount["id"], "status": "rejected", "reason": "stock_changed"}
    assert await home.stock() == before

    # Re-confirming against the live 8 units succeeds.
    fresh_recount = command(
        "check_stock",
        food_id=MILK,
        edits=[{"lot": home.key(), "gone": 4, "expected_units": 8}],
    )
    [applied] = await home.send(fresh_recount)
    assert applied["status"] == "applied"
    fridge_lot = next(lot for lot in await home.lots() if lot["location_id"] == home.fridge)
    assert fridge_lot["units"] == 4
