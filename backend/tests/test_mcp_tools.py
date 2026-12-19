"""Tests for household-scoped MCP tools (stock, shopping, inventory, and atomicity)."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from litestar.testing import AsyncTestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import EventRow
from tests.conftest import MakeUser
from tests.mcp_helpers import OATS, create_mcp_token, mcp_rpc
from tests.stock_helpers import MILK, SALT, Home, command


async def test_mcp_tools_end_to_end(
    make_user: MakeUser, client: AsyncTestClient, settings: Settings
):
    today = datetime.now(UTC).date()
    overdue_day = (today - timedelta(days=2)).isoformat()
    soon_day = (today + timedelta(days=3)).isoformat()
    later_day = (today + timedelta(days=20)).isoformat()

    alice = await make_user("Alice")
    home = await Home.of(alice)
    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=overdue_day,
            date_kind="use_by",
            units=1,
        ),
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=soon_day,
            date_kind="best_before",
            units=2,
        ),
        command(
            "add",
            food_id=SALT,
            location_id=home.pantry,
            expires_on=later_day,
            date_kind="best_before",
            units=1,
        ),
    )
    token = (await create_mcp_token(alice, home.id))["token"]

    # 1. list_expiring_soon (with and without overdue)
    exp_all = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "list_expiring_soon", "arguments": {"days": 7}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert exp_all["count"] == 2
    assert [i["expires_on"] for i in exp_all["items"]] == [overdue_day, soon_day]
    assert exp_all["items"][0]["overdue"] is True
    assert exp_all["items"][1]["overdue"] is False

    exp_no_overdue = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "list_expiring_soon",
                    "arguments": {"days": 7, "include_overdue": False},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert [i["expires_on"] for i in exp_no_overdue["items"]] == [soon_day]

    # 2. search_stock (English & German)
    milk_search = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "milk"}},
            },
        )
    ).json()["result"]["structuredContent"]
    top_milk = milk_search["matches"][0]
    assert top_milk["food_id"] == MILK
    assert top_milk["status"] == "yes"
    assert top_milk["total_units"] == 3

    oats_search = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "Haferflocken"}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert oats_search["matches"][0]["food_id"] == OATS
    assert oats_search["matches"][0]["status"] == "no"

    # 3. add_to_shopping_list (catalog match + free text)
    add_oats = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "add_to_shopping_list",
                    "arguments": {"item": "Haferflocken", "quantity": 2},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert add_oats["status"] == "applied"
    assert add_oats["food_id"] == OATS
    assert add_oats["quantity_added"] == 2

    add_free = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "add_to_shopping_list",
                    "arguments": {"item": "Parchment paper"},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert add_free["food_id"] is None
    assert add_free["text"] == "Parchment paper"

    # 4. list_shopping_list
    shopping_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {"name": "list_shopping_list", "arguments": {}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert shopping_res["count"] == 2
    assert {i["food_id"] or i["text"] for i in shopping_res["items"]} == {
        OATS,
        "Parchment paper",
    }

    # 5. consume_item (consumes earliest-expiring Milk lot first via event log)
    consume_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {"name": "consume_item", "arguments": {"query": "milk", "units": 1}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert consume_res["status"] == "applied"
    assert consume_res["food_id"] == MILK
    assert consume_res["expires_on"] == overdue_day
    assert consume_res["consumed_units"] == 1
    assert consume_res["remaining_units"] == 0

    milk_lots = [lot for lot in await home.lots() if lot["food_id"] == MILK]
    assert len(milk_lots) == 1
    assert milk_lots[0]["expires_on"] == soon_day
    assert milk_lots[0]["units"] == 2

    # Consuming all remaining salt (min_quantity=1) auto-restocks it on the shopping list.
    consume_salt = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {"name": "consume_item", "arguments": {"food_id": SALT, "units": 1}},
            },
        )
    ).json()["result"]["structuredContent"]
    assert consume_salt["on_shopping_list"] is True

    # Invalid arguments return tool-level isError=True rather than crashing.
    bad_args = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "list_expiring_soon", "arguments": {"days": -1}},
            },
        )
    ).json()["result"]
    assert bad_args["isError"] is True

    # Events written by MCP are tagged with source="mcp" in the event log.
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            sources = list(
                await conn.scalars(
                    select(EventRow.source).where(
                        EventRow.household_id == UUID(home.id),
                        EventRow.id.in_(
                            [
                                UUID(add_oats["event_id"]),
                                UUID(consume_res["event_id"]),
                            ]
                        ),
                    )
                )
            )
        assert sources == ["mcp", "mcp"]
    finally:
        await engine.dispose()


async def test_mcp_add_to_inventory_and_teaches_intelligence(
    make_user: MakeUser, client: AsyncTestClient
):
    today = datetime.now(UTC).date()
    printed_expiry = (today + timedelta(days=9)).isoformat()

    alice = await make_user("Alice")
    home = await Home.of(alice)
    await home.send(command("shopping_add", food_id=MILK, quantity=2))
    token = (await create_mcp_token(alice, home.id, "Claude Vision"))["token"]

    res = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {
                            "food_id": MILK,
                            "units": 2,
                            "variant": "3,5 %",
                            "expires_on": printed_expiry,
                            "unit_price_cents": 119,
                            "barcode": "4388844022911",
                            "receipt_text": "JA! H-VOLLMILCH 3,5%",
                            "store": "rewe",
                        },
                        {"query": "Haferflocken", "units": 1},
                        {"query": "xyz_unknown_thing_999", "units": 1},
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    body = res.json()["result"]
    assert body["isError"] is False
    sc = body["structuredContent"]
    assert sc["added_count"] == 2
    assert sc["total_requested"] == 3

    milk_out, oats_out, unknown_out = sc["results"]
    assert milk_out["status"] == "applied"
    assert milk_out["food_id"] == MILK
    assert milk_out["expires_on"] == printed_expiry
    assert milk_out["estimated"] is False
    assert milk_out["learned_barcode"] is True
    assert milk_out["learned_receipt_line"] is True
    assert milk_out["learned_price"] is True

    assert oats_out["status"] == "applied"
    assert oats_out["food_id"] == OATS
    assert oats_out["estimated"] is True
    assert oats_out["expires_on"] is not None

    assert unknown_out["status"] == "needs_match"
    assert isinstance(unknown_out["suggestions"], list)

    lots = await home.lots()
    assert {lot["food_id"] for lot in lots} == {MILK, OATS}
    assert await home.shopping() == []

    barcodes = (await alice.get(f"/api/households/{home.id}/barcodes")).json()
    assert any(b["barcode"] == "4388844022911" and b["food_id"] == MILK for b in barcodes)

    receipt_links = (await alice.get(f"/api/households/{home.id}/receipts/links")).json()
    assert any(
        link["food_id"] == MILK and link["store"] == "rewe" and link["picked"] is True
        for link in receipt_links
    )


async def test_mcp_create_custom_food_and_category_and_batch_limit(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Gemini Vision"))["token"]

    res = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {
                            "query": "Gochujang Paste",
                            "units": 1,
                            "location_kind": "fridge",
                            "create_if_missing": True,
                            "category": "Korean Pantry",
                            "receipt_text": "GOCHUJANG PASTE 500G",
                            "store": "rewe",
                        },
                        {
                            "query": "Doenjang Paste",
                            "units": 1,
                            "location_kind": "fridge",
                            "create_if_missing": True,
                            "category": "Korean Pantry",
                        },
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    sc = res.json()["result"]["structuredContent"]
    assert sc["added_count"] == 2
    first, second = sc["results"]
    assert first["created_food"] is True
    assert first["created_category"] is True
    assert first["learned_receipt_line"] is True
    assert second["created_food"] is True
    assert second["created_category"] is False

    # Dedicated create_food resolves built-in categories by German/English name too.
    cf = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "create_food",
                    "arguments": {
                        "name": "Burrata di Bufala",
                        "category": "Käse",
                        "location_kind": "fridge",
                        "date_kind": "use_by",
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert cf["status"] == "applied"
    assert cf["category"] == "cheese"
    assert cf["created_category"] is False

    catalog = await home.foods()
    assert any(c["name"]["de"] == "Korean Pantry" for c in catalog["categories"])
    assert any(f["id"] == cf["food_id"] and f["custom"] is True for f in catalog["foods"])

    # Up to 300 items accepted on one receipt; 301 rejected cleanly.
    too_many = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": MILK, "units": 1}] * 301},
                },
            },
        )
    ).json()["result"]
    assert too_many["isError"] is True

    tools = (
        await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": 4, "method": "tools/list"})
    ).json()["result"]["tools"]
    add_tool = next(t for t in tools if t["name"] == "add_to_inventory")
    assert add_tool["inputSchema"]["properties"]["items"]["maxItems"] == 300


async def test_mcp_receipt_checks_and_removes_from_shopping_list(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]

    for idx, args in enumerate(
        [
            {"food_id": MILK, "quantity": 2},
            {"item": "Parchment paper", "quantity": 1},
            {"item": "Dish soap", "quantity": 3},
        ],
        start=1,
    ):
        res = await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": idx,
                "method": "tools/call",
                "params": {"name": "add_to_shopping_list", "arguments": args},
            },
        )
        assert res.json()["result"]["isError"] is False

    unpack = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {"items": [{"food_id": MILK, "units": 2}]},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert unpack["added_count"] == 1
    assert len(unpack["shopping_list_removed"]) == 1
    removed_milk = unpack["shopping_list_removed"][0]
    assert removed_milk["food_id"] == MILK
    assert removed_milk["previous_quantity"] == 2
    assert removed_milk["remaining_quantity"] == 0
    assert removed_milk["removed"] is True

    remaining_by_text = {e["text"]: e for e in unpack["remaining_shopping_list"]}
    assert set(remaining_by_text) == {"Parchment paper", "Dish soap"}

    paper_id = remaining_by_text["Parchment paper"]["id"]
    rm = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "remove_from_shopping_list",
                    "arguments": {
                        "items": [
                            {"id": paper_id},
                            {"item": "dish soap", "quantity": 1},
                            {"item": "Not on list"},
                        ]
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert rm["removed_count"] == 1
    assert rm["updated_count"] == 1
    assert [r["status"] for r in rm["results"]] == ["removed", "reduced", "not_found"]
    assert rm["results"][1]["previous_quantity"] == 3
    assert rm["results"][1]["remaining_quantity"] == 2
    assert len(rm["remaining_shopping_list"]) == 1
    assert rm["remaining_shopping_list"][0]["text"] == "Dish soap"
    assert rm["remaining_shopping_list"][0]["quantity"] == 2


async def test_mcp_add_to_inventory_mid_batch_validation_rolls_back_atomically(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id))["token"]

    # First item is valid; second item fails validation -> 0 items committed.
    res = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {"food_id": MILK, "units": 2},
                        {"food_id": SALT, "units": -1},
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    assert res.json()["result"]["isError"] is True
    assert await home.lots() == []

    # Missing both food_id and query on second item also commits nothing.
    res2 = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {"food_id": MILK, "units": 1},
                        {"units": 1},
                    ]
                },
            },
        },
    )
    assert res2.status_code == 200
    assert res2.json()["result"]["isError"] is True
    assert await home.lots() == []


async def test_mcp_create_if_missing_with_invalid_location_does_not_orphan_food(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id))["token"]

    res = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "add_to_inventory",
                "arguments": {
                    "items": [
                        {
                            "query": "Orphaned Miso",
                            "units": 1,
                            "location_id": str(uuid4()),
                            "create_if_missing": True,
                            "category": "Orphan Category",
                        }
                    ]
                },
            },
        },
    )
    assert res.status_code == 200
    sc = res.json()["result"]["structuredContent"]
    assert sc["added_count"] == 0
    assert sc["results"][0]["error"] == "location_not_found"

    catalog = await home.foods()
    assert not any(f["name"]["de"] == "Orphaned Miso" for f in catalog["foods"])
    assert not any(c["name"]["de"] == "Orphan Category" for c in catalog["categories"])


async def test_mcp_nul_bytes_in_string_args_return_is_error_not_500(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id))["token"]

    for tool_name, arguments in [
        ("search_stock", {"query": "milk\x00drop"}),
        ("add_to_shopping_list", {"item": "bread\x00evil"}),
        (
            "add_to_inventory",
            {"items": [{"food_id": MILK, "variant": "3,5%\x00", "units": 1}]},
        ),
    ]:
        res = await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": arguments},
            },
        )
        assert res.status_code == 200, f"Expected 200 for {tool_name}, got {res.status_code}"
        assert res.json()["result"]["isError"] is True
        assert res.json()["result"]["structuredContent"]["error"] == "invalid_arguments"


async def test_mcp_reduce_inventory_and_set_min_quantity(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]

    # Stock 2 packs of Milk, 1 pack of Oats, and 1 pack of Salt.
    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=None,
            date_kind="best_before",
            units=2,
        ),
        command(
            "add",
            food_id=OATS,
            location_id=home.pantry,
            expires_on=None,
            date_kind="best_before",
            units=1,
        ),
        command(
            "add",
            food_id=SALT,
            location_id=home.pantry,
            expires_on=None,
            date_kind="best_before",
            units=1,
        ),
    )

    # 1. Book out a cooked recipe in one batch:
    #    - Milk: remove 1 carton and mark the remaining carton "low" (triggers auto-restock!)
    #    - Oats: directly remove the whole pack (units=1 -> removed=True, triggers auto-restock!)
    #    - Salt: reduce remaining level to "half" without removing it
    reduce_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "reduce_inventory",
                    "arguments": {
                        "items": [
                            {"food_id": MILK, "units": 1, "level": "low"},
                            {"food_id": OATS, "units": 1},
                            {"food_id": SALT, "level": "half"},
                        ]
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert reduce_res["updated_count"] == 3
    by_food = {r["food_id"]: r for r in reduce_res["results"]}
    assert by_food[MILK]["status"] == "reduced"
    assert by_food[MILK]["consumed_units"] == 1
    assert by_food[MILK]["remaining_units"] == 1
    assert by_food[MILK]["level"] == "low"
    assert by_food[MILK]["removed"] is False

    assert by_food[OATS]["status"] == "removed"
    assert by_food[OATS]["remaining_units"] == 0
    assert by_food[OATS]["removed"] is True

    assert by_food[SALT]["status"] == "reduced"
    assert by_food[SALT]["consumed_units"] == 0
    assert by_food[SALT]["remaining_units"] == 1
    assert by_food[SALT]["level"] == "half"
    assert by_food[SALT]["removed"] is False

    # Milk (marked low -> 0 counted units < min 1) and Oats (0 units < min 1) were auto-restocked;
    # Salt (half -> 1 counted unit >= min 1) was not.
    added_ids = {e["food_id"] for e in reduce_res["shopping_list_added"]}
    assert added_ids == {MILK, OATS}

    # 2. Raise minimum quantity of Salt to 3 -> immediately auto-adds 2 packs to shopping list!
    min_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "set_min_quantity",
                    "arguments": {"food_id": SALT, "min_quantity": 3},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert min_res["status"] == "applied"
    assert min_res["previous_min_quantity"] == 1
    assert min_res["min_quantity"] == 3
    assert min_res["in_stock_units"] == 1
    assert min_res["auto_added_to_shopping_list"] is True
    assert min_res["shopping_list_quantity"] == 2

    # search_stock exposes the updated min_quantity.
    search = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "Salt"}},
            },
        )
    ).json()["result"]["structuredContent"]
    salt_match = next(m for m in search["matches"] if m["food_id"] == SALT)
    assert salt_match["min_quantity"] == 3
    assert salt_match["on_shopping_list"] is True
    assert salt_match["lots"][0]["level"] == "half"

    # 3. Setting min_quantity to 0 disables auto-restock cleanly.
    disable_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "set_min_quantity",
                    "arguments": {"query": "Salt", "min_quantity": 0},
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert disable_res["previous_min_quantity"] == 3
    assert disable_res["min_quantity"] == 0
    assert disable_res["auto_added_to_shopping_list"] is False


async def test_mcp_missing_items_and_fill_status_on_add(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id, "Claude"))["token"]

    await home.send(
        command(
            "add",
            food_id=MILK,
            location_id=home.fridge,
            expires_on=None,
            date_kind="best_before",
            units=1,
        )
    )

    # Reduce Milk (in stock) alongside Onions (not in stock by query) and Oats (not in stock by id).
    reduce_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "reduce_inventory",
                    "arguments": {
                        "items": [
                            {"food_id": MILK, "units": 1},
                            {"query": "Onions", "level": "half"},
                            {"food_id": OATS, "units": 1},
                        ]
                    },
                },
            },
        )
    ).json()["result"]
    assert reduce_res["isError"] is False
    body = reduce_res["structuredContent"]
    assert body["updated_count"] == 1
    assert len(body["missing_from_inventory"]) == 2

    missing_onions = next(m for m in body["missing_from_inventory"] if m.get("query") == "Onions")
    assert missing_onions["error"] == "not_in_stock"
    assert missing_onions["counted_by"] == "pack"
    assert missing_onions["food_id"] is not None
    assert "how full" in missing_onions["message"].lower()

    missing_oats = next(m for m in body["missing_from_inventory"] if m.get("food_id") == OATS)
    assert missing_oats["error"] == "lot_not_found"
    assert missing_oats["counted_by"] == "pack"

    # User says yes to adding Onions as half full -> add_to_inventory sets initial fill level.
    add_res = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "add_to_inventory",
                    "arguments": {
                        "items": [
                            {"food_id": missing_onions["food_id"], "units": 1, "level": "half"}
                        ]
                    },
                },
            },
        )
    ).json()["result"]["structuredContent"]
    assert add_res["added_count"] == 1
    assert add_res["results"][0]["level"] == "half"

    # search_stock exposes counted_by='pack' + persisted level='half' for Onions,
    # and counted_by='piece' for piece-counted foods like Eggs.
    onions_search = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "Onions"}},
            },
        )
    ).json()["result"]["structuredContent"]
    onion_match = next(
        m for m in onions_search["matches"] if m["food_id"] == missing_onions["food_id"]
    )
    assert onion_match["counted_by"] == "pack"
    assert onion_match["pack_size"] is None
    assert onion_match["lots"][0]["level"] == "half"

    eggs_search = (
        await mcp_rpc(
            client,
            token,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "search_stock", "arguments": {"query": "Eggs"}},
            },
        )
    ).json()["result"]["structuredContent"]
    eggs_match = next(m for m in eggs_search["matches"] if m["name_en"] == "Eggs")
    assert eggs_match["counted_by"] == "piece"
    assert eggs_match["pack_size"] is not None
