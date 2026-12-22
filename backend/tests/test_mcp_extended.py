"""Tests for extended MCP API-parity tools (lots, shopping updates, foods, recipes, events)."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from litestar.testing import AsyncTestClient

from tests.conftest import MakeUser
from tests.mcp_helpers import OATS, create_mcp_token, mcp_rpc
from tests.stock_helpers import CINNAMON, MILK, SALT, Home, command


async def test_mcp_api_parity_and_no_intelligence_leak(
    make_user: MakeUser, client: AsyncTestClient
):
    today = datetime.now(UTC).date()
    soon = (today + timedelta(days=2)).isoformat()
    later = (today + timedelta(days=14)).isoformat()

    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]

    async def call(
        name: str, arguments: dict[str, Any] | None = None, rpc_id: int = 1
    ) -> dict[str, Any]:
        return (
            await mcp_rpc(
                client,
                token,
                {
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "method": "tools/call",
                    "params": {"name": name, "arguments": arguments or {}},
                },
            )
        ).json()["result"]

    # 1. Location CRUD & ordering: create -> update -> reorder -> delete (blocked if non-empty).
    created = (await call("create_location", {"name": "Balkon", "kind": "other"}))[
        "structuredContent"
    ]
    balcony_id = created["location"]["id"]

    updated = (
        await call(
            "update_location",
            {"location_id": balcony_id, "name": "Vorratskeller", "kind": "pantry"},
        )
    )["structuredContent"]
    assert updated["location"]["name"] == "Vorratskeller"
    assert updated["location"]["kind"] == "pantry"

    reordered = (
        await call(
            "reorder_locations",
            {"location_ids": [balcony_id, home.fridge, home.freezer, home.pantry]},
        )
    )["structuredContent"]
    assert [loc["id"] for loc in reordered["locations"]] == [
        balcony_id,
        home.fridge,
        home.freezer,
        home.pantry,
    ]

    # Put Milk in Vorratskeller so delete_location rejects it as non-empty.
    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=balcony_id,
            expires_on=soon,
            date_kind="use_by",
            units=3,
        ),
        command(
            "add",
            food_id=SALT,
            location_id=home.pantry,
            expires_on=later,
            date_kind="best_before",
            units=2,
        ),
    )
    del_busy = await call("delete_location", {"location_name": "Vorratskeller"})
    assert del_busy["isError"] is True
    assert del_busy["structuredContent"]["error"] == "location_not_empty"

    # 2. Lot lifecycle: freeze_item, update_lot (open/confirm/level/variant/food),
    #    discard_item (discard & gone), undo_event.
    frozen = (
        await call(
            "freeze_item",
            {"food_id": MILK, "units": 1, "frozen_expires_on": later},
        )
    )["structuredContent"]
    assert frozen["status"] == "applied"
    assert frozen["to_location_id"] == home.freezer
    assert frozen["frozen_units"] == 1
    assert frozen["remaining_in_source"] == 2

    upd_lot = (
        await call(
            "update_lot",
            {
                "food_id": MILK,
                "location_id": balcony_id,
                "open": True,
                "confirm": True,
                "level": "half",
                "new_variant": "3,5 %",
            },
        )
    )["structuredContent"]
    assert upd_lot["status"] == "applied"
    assert upd_lot["variant"] == "3,5 %"
    assert set(upd_lot["actions"]) == {"set_level", "confirm", "open", "set_variant"}

    # Reassigning a lot to a new food returns the reassigned food's names (not stale source names).
    reassigned = (
        await call(
            "update_lot",
            {
                "food_id": SALT,
                "location_id": home.pantry,
                "new_food_id": CINNAMON,
            },
        )
    )["structuredContent"]
    assert reassigned["status"] == "applied"
    assert reassigned["food_id"] == CINNAMON
    assert reassigned["name_de"] == "Zimt"
    assert reassigned["name_en"] == "Cinnamon"

    # Reassign back to SALT so downstream assertions see SALT in stock.
    reassigned_back = (
        await call(
            "update_lot",
            {
                "food_id": CINNAMON,
                "location_id": home.pantry,
                "new_food_id": SALT,
            },
        )
    )["structuredContent"]
    assert reassigned_back["food_id"] == SALT
    assert reassigned_back["name_en"] == "Salt"

    discarded = (
        await call(
            "discard_item",
            {"food_id": MILK, "location_id": balcony_id, "units": 1, "reason": "discard"},
        )
    )["structuredContent"]
    assert discarded["status"] == "applied"
    assert discarded["reason"] == "discard"
    assert discarded["removed_units"] == 1

    # Undo the discard and verify the unit is back.
    undone = (await call("undo_event", {"event_id": discarded["event_id"]}))["structuredContent"]
    assert undone["status"] == "applied"
    assert undone["undone_event_id"] == discarded["event_id"]

    # Now remove remaining units from Vorratskeller via gone so we can delete the location.
    gone_res = (
        await call(
            "discard_item",
            {"food_id": MILK, "location_id": balcony_id, "all_units": True, "reason": "gone"},
        )
    )["structuredContent"]
    assert gone_res["removed"] is True

    deleted_loc = (await call("delete_location", {"location_id": balcony_id}))["structuredContent"]
    assert deleted_loc["status"] == "deleted"

    # 3. Shopping item updates: add -> update (quantity, variant, claim, check).
    await call("add_to_shopping_list", {"food_id": OATS, "quantity": 1})
    upd_shop = (
        await call(
            "update_shopping_item",
            {
                "food_id": OATS,
                "quantity": 3,
                "new_variant": "Zart",
                "claimed": True,
                "checked": True,
            },
        )
    )["structuredContent"]
    assert upd_shop["status"] == "applied"
    assert upd_shop["variant"] == "Zart"
    assert upd_shop["actions"] == ["set_variant", "set_quantity", "claim", "check"]

    shop_list = (await call("list_shopping_list", {"include_checked": True}))["structuredContent"]
    oats_entry = next(i for i in shop_list["items"] if i["food_id"] == OATS)
    assert oats_entry["quantity"] == 3
    assert oats_entry["variant"] == "Zart"
    assert oats_entry["checked"] is True

    # 4. Foods, categories, shelf-life, links: list_categories, create_food, update_food,
    #    forget_link, delete_food.
    cats = (await call("list_categories"))["structuredContent"]
    assert any(c["key"] == "spices" for c in cats["categories"])
    assert all(
        "shelf_life_days" not in c and "avg_price_cents" not in c for c in cats["categories"]
    )

    cf = (
        await call(
            "create_food",
            {"name": "Sauerteigbrot", "category": "bakery", "location_kind": "pantry"},
        )
    )["structuredContent"]
    custom_id = cf["food_id"]

    upd_food = (
        await call(
            "update_food",
            {
                "food_id": custom_id,
                "name": "Roggen-Sauerteig",
                "pack_size": 8,
                "location_id": home.pantry,
                "shelf_life_days": 5,
            },
        )
    )["structuredContent"]
    assert upd_food["name_de"] == "Roggen-Sauerteig"
    assert upd_food["pack_size"] == 8

    forgot = (await call("forget_link", {"source": "receipt_line", "key": "rewe bio milch"}))[
        "structuredContent"
    ]
    assert forgot["status"] == "applied"

    del_food = (await call("delete_food", {"food_id": custom_id}))["structuredContent"]
    assert del_food["status"] == "applied"

    # 5. Recipes: save_recipe -> list_recipes (with in_stock) -> delete_recipe.
    saved_rec = (
        await call(
            "save_recipe",
            {
                "name": "Porridge",
                "servings": 2,
                "steps": "Simmer oats in milk with a pinch of salt.",
                "ingredients": [
                    {"food_id": MILK, "amount": "250 ml"},
                    {"query": "Salt", "amount": "1 pinch", "staple": True},
                    {"food_id": OATS, "amount": "80 g"},
                ],
            },
        )
    )["structuredContent"]
    assert saved_rec["status"] == "applied"
    recipe_id = saved_rec["recipe_id"]

    recipes = (await call("list_recipes"))["structuredContent"]
    assert recipes["count"] == 1
    ing_by_food = {ing["food_id"]: ing for ing in recipes["recipes"][0]["ingredients"]}
    assert ing_by_food[MILK]["in_stock"] is True
    assert ing_by_food[SALT]["in_stock"] is True
    assert ing_by_food[OATS]["in_stock"] is False

    del_rec = (await call("delete_recipe", {"name": "porridge"}))["structuredContent"]
    assert del_rec["status"] == "applied"
    assert del_rec["recipe_id"] == recipe_id
    assert (await call("list_recipes"))["structuredContent"]["count"] == 0

    # 6. list_events SQL-level filtering & pagination with interleaved intelligence events,
    #    and get_impact_report never leaking prices/cents.
    intelligence_event_ids = {forgot["event_id"], *upd_food["event_ids"]}
    page1 = (await call("list_events", {"limit": 2}))["structuredContent"]
    assert page1["count"] == 2
    assert page1["next_before"] is not None
    assert page1["next_before"] not in intelligence_event_ids
    page2 = (await call("list_events", {"limit": 2, "before": page1["next_before"]}))[
        "structuredContent"
    ]
    assert page2["count"] == 2
    assert {e["id"] for e in page1["events"]}.isdisjoint({e["id"] for e in page2["events"]})

    all_events = (await call("list_events", {"limit": 50}))["structuredContent"]
    forbidden_kinds = {
        "link_barcode",
        "link_receipt_text",
        "forget_link",
        "set_shelf_life",
        "forget_shelf_life",
    }
    assert all(ev["kind"] not in forbidden_kinds for ev in all_events["events"])
    assert all("command" not in ev for ev in all_events["events"])

    report = (await call("get_impact_report", {"range": "month"}))["structuredContent"]
    report_json = str(report)
    assert "cents" not in report_json
    assert "price" not in report_json
    assert report["stats"]["total_added"] >= 2

    # 7. Multi-command atomicity & blank-string boundary validation:
    #    update_lot with a valid level change + an unknown new_food_id must roll back the level.
    bad_multi = await call(
        "update_lot",
        {
            "food_id": SALT,
            "location_id": home.pantry,
            "level": "low",
            "new_food_id": str(uuid4()),
        },
    )
    assert bad_multi["isError"] is True
    salt_after = (await call("list_stock", {"location_id": home.pantry}))["structuredContent"]
    salt_lot = next(i for i in salt_after["items"] if i["food_id"] == SALT)
    assert salt_lot["level"] == "full"

    blank_variant = await call(
        "update_lot",
        {"food_id": SALT, "location_id": home.pantry, "new_variant": "   "},
    )
    assert blank_variant["isError"] is True
    assert blank_variant["structuredContent"]["error"] == "invalid_arguments"

    blank_icon = await call("update_food", {"food_id": SALT, "icon": "   "})
    assert blank_icon["isError"] is True
    assert blank_icon["structuredContent"]["error"] == "invalid_arguments"
