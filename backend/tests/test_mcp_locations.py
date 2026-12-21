"""Tests for MCP storage location management, list_stock filtering, and move_inventory."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from litestar.testing import AsyncTestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import EventRow
from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.mcp_helpers import OATS, create_mcp_token, mcp_rpc
from tests.stock_helpers import CINNAMON, MILK, SALT, Home, command


async def test_mcp_locations_list_stock_and_move_inventory(
    make_user: MakeUser, client: AsyncTestClient, settings: Settings
):
    today = datetime.now(UTC).date()
    later = (today + timedelta(days=30)).isoformat()

    alice = await make_user("Alice")
    bob = await make_user("Bob")
    home = await Home.of(alice)
    bob_home = await Home.of(bob)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]
    bob_token = (await create_mcp_token(bob, bob_home.id, "Bob Claude"))["token"]

    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=later,
            date_kind="use_by",
            units=2,
        ),
        command(
            "add",
            food_id=SALT,
            location_id=home.pantry,
            expires_on=later,
            date_kind="best_before",
            units=3,
        ),
        command(
            "add",
            food_id=CINNAMON,
            location_id=home.pantry,
            expires_on=None,
            date_kind="best_before",
            units=1,
        ),
    )

    # Create a custom food in a custom category and stock it in the pantry.
    custom_food = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "create_food",
                    "arguments": {
                        "name": "Homemade Chili Oil",
                        "category": "Hot Sauces",
                        "location_kind": "pantry",
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    custom_food_id = custom_food["food_id"]
    custom_cat_key = custom_food["category"]
    await home.send(
        command(
            "add",
            food_id=custom_food_id,
            location_id=home.pantry,
            expires_on=None,
            date_kind="best_before",
            units=1,
        )
    )

    # 1. list_locations returns initial household locations with lot_count and total_units.
    locs_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": "list_locations", "arguments": {}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert locs_res["count"] == 3
    locs_by_id = {loc["id"]: loc for loc in locs_res["locations"]}
    assert locs_by_id[home.fridge]["lot_count"] == 1
    assert locs_by_id[home.fridge]["total_units"] == 2
    assert locs_by_id[home.freezer]["lot_count"] == 0
    assert locs_by_id[home.freezer]["total_units"] == 0
    assert locs_by_id[home.pantry]["lot_count"] == 3
    assert locs_by_id[home.pantry]["total_units"] == 5

    # 2. create_location creates Gewürzregal (default pantry) + Keller (explicit other),
    #    and is idempotent on repeat calls (case/diacritic-insensitive).
    created_rack = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "create_location",
                    "arguments": {"name": "Gewürzregal"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert created_rack["status"] == "created"
    assert created_rack["created"] is True
    rack_id = created_rack["location"]["id"]
    assert created_rack["location"]["name"] == "Gewürzregal"
    assert created_rack["location"]["kind"] == "pantry"

    repeat_rack = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "create_location",
                    "arguments": {"name": "  gewürzregal  ", "kind": "other"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert repeat_rack["status"] == "already_exists"
    assert repeat_rack["created"] is False
    assert repeat_rack["location"]["id"] == rack_id

    created_cellar = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "create_location",
                    "arguments": {"name": "Keller", "kind": "other"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert created_cellar["status"] == "created"
    assert created_cellar["location"]["kind"] == "other"
    cellar_id = created_cellar["location"]["id"]

    blank_loc = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {"name": "create_location", "arguments": {"name": "   "}},
            },
        )
    ).json()["result"]
    assert blank_loc["isError"] is True

    # 3. list_stock unfiltered, by built-in category (key & German), by custom category,
    #    by location_id & location_name, and error handling on unknown filters.
    all_stock = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert all_stock["count"] == 4
    assert all_stock["total_units"] == 7
    assert all_stock["category"] is None
    assert all_stock["location_id"] is None

    spices_en = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"category": "spices"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert spices_en["category"] == "spices"
    assert {item["food_id"] for item in spices_en["items"]} == {SALT, CINNAMON}
    assert all(item["category"] == "spices" for item in spices_en["items"])

    spices_de = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"category": "Gewürze"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert spices_de["category"] == "spices"
    assert {item["food_id"] for item in spices_de["items"]} == {SALT, CINNAMON}

    custom_cat_stock = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"category": "hot sauces"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert custom_cat_stock["category"] == custom_cat_key
    assert [item["food_id"] for item in custom_cat_stock["items"]] == [custom_food_id]

    fridge_stock = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"location_id": home.fridge}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert fridge_stock["location_id"] == home.fridge
    assert [item["food_id"] for item in fridge_stock["items"]] == [MILK]

    pantry_name = locs_by_id[home.pantry]["name"]
    pantry_by_name = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "list_stock",
                    "arguments": {"location_name": pantry_name.lower()},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert pantry_by_name["location_id"] == home.pantry
    assert pantry_by_name["count"] == 3

    bad_cat = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"category": "NonExistentCat"}},
            },
        )
    ).json()["result"]
    assert bad_cat["isError"] is True
    assert bad_cat["structuredContent"]["error"] == "category_not_found"
    assert len(bad_cat["structuredContent"]["available_categories"]) > 0

    bad_loc = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 14,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"location_name": "Nowhere"}},
            },
        )
    ).json()["result"]
    assert bad_loc["isError"] is True
    assert bad_loc["structuredContent"]["error"] == "location_not_found"

    conflict_loc = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": {
                    "name": "list_stock",
                    "arguments": {"location_id": home.fridge, "location_name": "Gewürzregal"},
                },
            },
        )
    ).json()["result"]
    assert conflict_loc["isError"] is True
    assert conflict_loc["structuredContent"]["error"] == "location_not_found"

    # 4. move_inventory: move whole Cinnamon lot + partial Salt (2 of 3 units) to Gewürzregal,
    #    and Chili Oil to Keller via per-item destination override.
    move_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 16,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_name": "Gewürzregal",
                        "items": [
                            {"food_id": CINNAMON},
                            {"food_id": SALT, "units": 2},
                            {"food_id": custom_food_id, "to_location_id": cellar_id},
                        ],
                    },
                },
            },
        )
    ).json()["result"]
    assert move_res["isError"] is False
    move_body = move_res["structuredContent"]
    assert move_body["moved_count"] == 3
    assert move_body["already_in_location_count"] == 0
    assert move_body["results"][0]["status"] == "moved"
    assert move_body["results"][0]["moved_units"] == 1
    assert move_body["results"][0]["remaining_in_source"] == 0
    assert move_body["results"][0]["to_location_id"] == rack_id
    assert move_body["results"][1]["status"] == "moved"
    assert move_body["results"][1]["moved_units"] == 2
    assert move_body["results"][1]["remaining_in_source"] == 1
    assert move_body["results"][2]["to_location_id"] == cellar_id

    # Verify list_stock and list_locations reflect the moves, with zero shopping-list side effects.
    assert await home.shopping() == []
    rack_stock = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 17,
                "method": "tools/call",
                "params": {"name": "list_stock", "arguments": {"location_name": "Gewürzregal"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert rack_stock["count"] == 2
    assert rack_stock["total_units"] == 3
    assert {item["food_id"] for item in rack_stock["items"]} == {CINNAMON, SALT}

    locs_after = {
        loc["id"]: loc
        for loc in (
            await mcp_rpc(
                client,
                token,
                {
                    "jsonrpc": "2.0",
                    "id": 18,
                    "method": "tools/call",
                    "params": {"name": "list_locations", "arguments": {}},
                },
            )
        ).json()["result"]["structuredContent"]["locations"]
    }
    assert locs_after[rack_id]["lot_count"] == 2
    assert locs_after[rack_id]["total_units"] == 3
    assert locs_after[home.pantry]["lot_count"] == 1
    assert locs_after[home.pantry]["total_units"] == 1
    assert locs_after[cellar_id]["lot_count"] == 1
    assert locs_after[cellar_id]["total_units"] == 1

    # Verify Move events were recorded in the event log with source="mcp".
    move_event_ids = [UUID(item["event_id"]) for item in move_body["results"]]
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            rows = list(
                await conn.execute(
                    select(EventRow.kind, EventRow.source).where(
                        EventRow.household_id == UUID(home.id),
                        EventRow.id.in_(move_event_ids),
                    )
                )
            )
    finally:
        await engine.dispose()
    assert rows == [("move", "mcp"), ("move", "mcp"), ("move", "mcp")]

    # 5. Idempotent re-run: moving Cinnamon to Gewürzregal again reports already_in_location.
    repeat_move = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 19,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_id": rack_id,
                        "items": [{"food_id": CINNAMON}],
                    },
                },
            },
        )
    ).json()["result"]
    assert repeat_move["isError"] is False
    repeat_body = repeat_move["structuredContent"]
    assert repeat_body["moved_count"] == 0
    assert repeat_body["already_in_location_count"] == 1
    assert repeat_body["results"][0]["status"] == "already_in_location"
    assert repeat_body["results"][0]["moved_units"] == 0

    # 6. Error handling & tenant isolation.
    unknown_dest = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_name": "Attic",
                        "items": [{"food_id": CINNAMON}],
                    },
                },
            },
        )
    ).json()["result"]
    assert unknown_dest["isError"] is True
    assert unknown_dest["structuredContent"]["error"] == "location_not_found"

    missing_dest = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {"items": [{"food_id": CINNAMON}]},
                },
            },
        )
    ).json()["result"]
    assert missing_dest["isError"] is True
    assert missing_dest["structuredContent"]["error"] == "invalid_arguments"

    missing_lot = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_id": rack_id,
                        "items": [{"food_id": OATS}],
                    },
                },
            },
        )
    ).json()["result"]
    assert missing_lot["isError"] is True
    assert missing_lot["structuredContent"]["results"][0]["error"] == "lot_not_found"

    bob_cross_tenant = (
        await mcp_rpc(
            client,
            bob_token,
            {
                "jsonrpc": "2.0",
                "id": 23,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_id": rack_id,
                        "items": [{"food_id": CINNAMON}],
                    },
                },
            },
        )
    ).json()["result"]
    assert bob_cross_tenant["isError"] is True
    assert bob_cross_tenant["structuredContent"]["error"] == "location_not_found"


async def test_mcp_add_to_inventory_uses_inferred_category_default_location(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]
    paprika_powder = str(built_in_food_id("paprika_powder"))
    curry_powder = str(built_in_food_id("curry_powder"))

    created_rack = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "create_location",
                    "arguments": {"name": "Gewürzregal"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    rack_id = created_rack["location"]["id"]

    await home.send(home.add(CINNAMON, location_id=home.pantry, expires_on=None, units=1))
    move_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "move_inventory",
                    "arguments": {
                        "to_location_id": rack_id,
                        "items": [{"food_id": CINNAMON}],
                    },
                },
            },
        )
    ).json()["result"]
    assert move_res["isError"] is False

    # New spice with no FoodHabit defaults to Gewürzregal via active lot in Gewürzregal.
    add_first = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": paprika_powder}]},
                },
            },
        )
    ).json()["result"]
    assert add_first["isError"] is False
    assert add_first["structuredContent"]["results"][0]["location_id"] == rack_id

    # Consume all active spice lots; FoodHabit still teaches Gewürzregal for another new spice.
    for lot in await home.lots():
        await home.send(
            command(
                "use_up",
                lot=home.key(
                    lot["food_id"],
                    location_id=lot["location_id"],
                    expires_on=lot["expires_on"],
                    variant=lot["variant"],
                ),
                units=lot["units"],
            )
        )
    assert await home.lots() == []

    add_second = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": curry_powder}]},
                },
            },
        )
    ).json()["result"]
    assert add_second["isError"] is False
    assert add_second["structuredContent"]["results"][0]["location_id"] == rack_id
