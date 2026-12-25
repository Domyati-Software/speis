"""Tests for extended MCP API-parity tools (lots, shopping updates, foods, recipes, events)."""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from litestar.testing import AsyncTestClient

from tests.mcp_helpers import OATS, call_tool
from tests.stock_helpers import CINNAMON, MILK, SALT, Home, command

TODAY = datetime.now(UTC).date()
SOON = (TODAY + timedelta(days=2)).isoformat()
LATER = (TODAY + timedelta(days=14)).isoformat()

Call = Callable[..., Awaitable[dict[str, Any]]]


@pytest.fixture
def call(client: AsyncTestClient, mcp_token: str) -> Call:
    """The content that a tool answers when it did what it was asked."""

    async def call(tool: str, /, **arguments: Any) -> dict[str, Any]:
        result = await call_tool(client, mcp_token, tool, arguments)
        assert result["isError"] is False, result
        return result["structuredContent"]

    return call


@pytest.fixture
def refused(client: AsyncTestClient, mcp_token: str) -> Call:
    """The content that a tool answers when it refuses."""

    async def refused(tool: str, /, **arguments: Any) -> dict[str, Any]:
        result = await call_tool(client, mcp_token, tool, arguments)
        assert result["isError"] is True, result
        return result["structuredContent"]

    return refused


async def stock_milk_and_salt(anna: Home) -> None:
    await anna.send(
        anna.add(MILK, expires_on=SOON, date_kind="use_by", units=3),
        anna.add(SALT, location_id=anna.pantry, expires_on=LATER, units=2),
    )


async def test_mcp_a_location_is_created_renamed_moved_and_deleted_once_empty(
    anna: Home, call: Call, refused: Call
) -> None:
    created = await call("create_location", name="Balkon", kind="other")
    balcony = created["location"]["id"]

    updated = await call(
        "update_location", location_id=balcony, name="Vorratskeller", kind="pantry"
    )
    assert updated["location"]["name"] == "Vorratskeller"
    assert updated["location"]["kind"] == "pantry"

    order = [balcony, anna.fridge, anna.freezer, anna.pantry]
    reordered = await call("reorder_locations", location_ids=order)
    assert [loc["id"] for loc in reordered["locations"]] == order

    await anna.send(anna.add(MILK, location_id=balcony, expires_on=SOON))
    busy = await refused("delete_location", location_name="Vorratskeller")
    assert busy["error"] == "location_not_empty"

    await anna.send(command("gone", lot=anna.key(MILK, location_id=balcony, expires_on=SOON)))
    deleted = await call("delete_location", location_id=balcony)
    assert deleted["status"] == "deleted"


async def test_mcp_a_lot_is_frozen_updated_discarded_and_brought_back(
    anna: Home, call: Call
) -> None:
    await stock_milk_and_salt(anna)

    frozen = await call("freeze_item", food_id=MILK, units=1, frozen_expires_on=LATER)
    assert frozen["status"] == "applied"
    assert frozen["to_location_id"] == anna.freezer
    assert frozen["frozen_units"] == 1
    assert frozen["remaining_in_source"] == 2

    updated = await call(
        "update_lot",
        food_id=MILK,
        location_id=anna.fridge,
        open=True,
        confirm=True,
        level="half",
        new_variant="3,5 %",
    )
    assert updated["status"] == "applied"
    assert updated["variant"] == "3,5 %"
    assert set(updated["actions"]) == {"set_level", "confirm", "open", "set_variant"}

    discarded = await call(
        "discard_item", food_id=MILK, location_id=anna.fridge, units=1, reason="discard"
    )
    assert discarded["status"] == "applied"
    assert discarded["reason"] == "discard"
    assert discarded["removed_units"] == 1

    undone = await call("undo_event", event_id=discarded["event_id"])
    assert undone["status"] == "applied"
    assert undone["undone_event_id"] == discarded["event_id"]

    gone = await call(
        "discard_item", food_id=MILK, location_id=anna.fridge, all_units=True, reason="gone"
    )
    assert gone["removed"] is True


async def test_mcp_a_lot_given_another_food_answers_with_that_foods_names(
    anna: Home, call: Call
) -> None:
    await stock_milk_and_salt(anna)

    cinnamon = await call("update_lot", food_id=SALT, location_id=anna.pantry, new_food_id=CINNAMON)
    assert cinnamon["status"] == "applied"
    assert cinnamon["food_id"] == CINNAMON
    assert cinnamon["name_de"] == "Zimt"
    assert cinnamon["name_en"] == "Cinnamon"

    salt = await call("update_lot", food_id=CINNAMON, location_id=anna.pantry, new_food_id=SALT)
    assert salt["food_id"] == SALT
    assert salt["name_en"] == "Salt"


async def test_mcp_a_shopping_item_changes_quantity_variant_claim_and_check(call: Call) -> None:
    await call("add_to_shopping_list", food_id=OATS, quantity=1)

    updated = await call(
        "update_shopping_item",
        food_id=OATS,
        quantity=3,
        new_variant="Zart",
        claimed=True,
        checked=True,
    )
    assert updated["status"] == "applied"
    assert updated["variant"] == "Zart"
    assert updated["actions"] == ["set_variant", "set_quantity", "claim", "check"]

    listed = await call("list_shopping_list", include_checked=True)
    oats = next(item for item in listed["items"] if item["food_id"] == OATS)
    assert oats["quantity"] == 3
    assert oats["variant"] == "Zart"
    assert oats["checked"] is True


async def test_mcp_categories_show_no_shelf_life_or_price(call: Call) -> None:
    categories = (await call("list_categories"))["categories"]

    assert any(category["key"] == "spices" for category in categories)
    assert all(
        "shelf_life_days" not in category and "avg_price_cents" not in category
        for category in categories
    )


async def test_mcp_a_custom_food_is_created_updated_and_deleted(anna: Home, call: Call) -> None:
    created = await call(
        "create_food", name="Sauerteigbrot", category="bakery", location_kind="pantry"
    )
    updated = await call(
        "update_food",
        food_id=created["food_id"],
        name="Roggen-Sauerteig",
        pack_size=8,
        location_id=anna.pantry,
        shelf_life_days=5,
    )
    assert updated["name_de"] == "Roggen-Sauerteig"
    assert updated["pack_size"] == 8

    forgotten = await call("forget_link", source="receipt_line", key="rewe bio milch")
    assert forgotten["status"] == "applied"

    deleted = await call("delete_food", food_id=created["food_id"])
    assert deleted["status"] == "applied"


async def test_mcp_a_recipe_is_saved_listed_with_its_stock_and_deleted(
    anna: Home, call: Call
) -> None:
    await stock_milk_and_salt(anna)

    saved = await call(
        "save_recipe",
        name="Porridge",
        servings=2,
        steps="Simmer oats in milk with a pinch of salt.",
        ingredients=[
            {"food_id": MILK, "amount": "250 ml"},
            {"query": "Salt", "amount": "1 pinch", "staple": True},
            {"food_id": OATS, "amount": "80 g"},
        ],
    )
    assert saved["status"] == "applied"

    recipes = await call("list_recipes")
    assert recipes["count"] == 1
    ingredients = {item["food_id"]: item for item in recipes["recipes"][0]["ingredients"]}
    assert ingredients[MILK]["in_stock"] is True
    assert ingredients[SALT]["in_stock"] is True
    assert ingredients[OATS]["in_stock"] is False

    deleted = await call("delete_recipe", name="porridge")
    assert deleted["status"] == "applied"
    assert deleted["recipe_id"] == saved["recipe_id"]
    assert (await call("list_recipes"))["count"] == 0


async def test_mcp_event_pages_skip_what_speis_learned(anna: Home, call: Call) -> None:
    await stock_milk_and_salt(anna)
    food = await call(
        "create_food", name="Sauerteigbrot", category="bakery", location_kind="pantry"
    )
    updated = await call(
        "update_food",
        food_id=food["food_id"],
        name="Roggen-Sauerteig",
        pack_size=8,
        location_id=anna.pantry,
        shelf_life_days=5,
    )
    forgotten = await call("forget_link", source="receipt_line", key="rewe bio milch")
    # The second page has to reach past the learned events to fill up.
    await call("delete_food", food_id=food["food_id"])
    await call("save_recipe", name="Porridge", servings=2, ingredients=[{"food_id": MILK}])
    await call("delete_recipe", name="porridge")

    first = await call("list_events", limit=2)
    assert first["count"] == 2
    assert first["next_before"] is not None
    assert first["next_before"] not in {forgotten["event_id"], *updated["event_ids"]}
    second = await call("list_events", limit=2, before=first["next_before"])
    assert second["count"] == 2
    assert {e["id"] for e in first["events"]}.isdisjoint({e["id"] for e in second["events"]})

    events = (await call("list_events", limit=50))["events"]
    learned = {
        "link_barcode",
        "link_receipt_text",
        "forget_link",
        "set_shelf_life",
        "forget_shelf_life",
    }
    assert all(event["kind"] not in learned for event in events)
    assert all("command" not in event for event in events)


async def test_mcp_the_impact_report_shows_no_prices(anna: Home, call: Call) -> None:
    await stock_milk_and_salt(anna)

    report = await call("get_impact_report", range="month")

    assert "cents" not in str(report)
    assert "price" not in str(report)
    assert report["stats"]["total_added"] >= 2


async def test_mcp_the_impact_report_counts_skipped_purchases_apart(anna: Home, call: Call) -> None:
    now = datetime.now().astimezone()
    lot = {"food_id": MILK, "expires_on": (now + timedelta(days=1)).date().isoformat()}
    await anna.send(
        anna.add(**lot, units=4) | {"occurred_at": now.isoformat()},
        command("use_up", lot=anna.key(**lot), units=3, occurred_at=now.isoformat()),
        command("avoid_duplicate", food_id=MILK, units=2, occurred_at=now.isoformat()),
    )

    report = await call("get_impact_report", range="month")

    assert (report["rescued_items"], report["avoided_items"]) == (3, 2)


async def test_mcp_update_lot_changes_all_or_nothing(anna: Home, call: Call, refused: Call) -> None:
    await stock_milk_and_salt(anna)

    await refused(
        "update_lot",
        food_id=SALT,
        location_id=anna.pantry,
        level="low",
        new_food_id=str(uuid4()),
    )

    stock = await call("list_stock", location_id=anna.pantry)
    salt = next(item for item in stock["items"] if item["food_id"] == SALT)
    assert salt["level"] == "full"


async def test_mcp_a_blank_variant_or_icon_is_invalid(anna: Home, refused: Call) -> None:
    await stock_milk_and_salt(anna)

    variant = await refused("update_lot", food_id=SALT, location_id=anna.pantry, new_variant="   ")
    icon = await refused("update_food", food_id=SALT, icon="   ")

    assert variant["error"] == "invalid_arguments"
    assert icon["error"] == "invalid_arguments"
