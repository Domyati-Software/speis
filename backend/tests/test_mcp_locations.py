"""Tests for MCP storage location management, list_stock filtering, and move_inventory."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import EventRow
from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.mcp_helpers import OATS, call_tool, create_mcp_token
from tests.stock_helpers import CINNAMON, MILK, SALT, Home, command


@pytest.fixture
async def chili_oil(anna: Home, client: AsyncTestClient, mcp_token: str) -> dict[str, Any]:
    """A custom food in a custom category, in the pantry beside salt and cinnamon. Milk is in
    the fridge."""
    later = (datetime.now(UTC).date() + timedelta(days=30)).isoformat()
    created = (
        await call_tool(
            client,
            mcp_token,
            "create_food",
            {"name": "Homemade Chili Oil", "category": "Hot Sauces", "location_kind": "pantry"},
        )
    )["structuredContent"]
    await anna.send(
        anna.add(MILK, expires_on=later, date_kind="use_by", units=2),
        anna.add(SALT, location_id=anna.pantry, expires_on=later, units=3),
        anna.add(CINNAMON, location_id=anna.pantry, expires_on=None, units=1),
        anna.add(created["food_id"], location_id=anna.pantry, expires_on=None, units=1),
    )
    return created


async def create_location(client: AsyncTestClient, token: str, name: str) -> str:
    created = await call_tool(client, token, "create_location", {"name": name})
    return created["structuredContent"]["location"]["id"]


async def locations(client: AsyncTestClient, token: str) -> dict[str, dict[str, Any]]:
    listed = (await call_tool(client, token, "list_locations"))["structuredContent"]
    assert listed["count"] == len(listed["locations"])
    return {loc["id"]: loc for loc in listed["locations"]}


@pytest.mark.usefixtures("chili_oil")
async def test_mcp_list_locations_counts_lots_and_units(
    anna: Home, client: AsyncTestClient, mcp_token: str
):
    listed = await locations(client, mcp_token)

    assert {
        location: (loc["lot_count"], loc["total_units"]) for location, loc in listed.items()
    } == {anna.fridge: (1, 2), anna.freezer: (0, 0), anna.pantry: (3, 5)}


async def test_mcp_create_location_defaults_to_a_pantry_and_never_repeats_a_name(
    client: AsyncTestClient, mcp_token: str
):
    rack = (await call_tool(client, mcp_token, "create_location", {"name": "Gewürzregal"}))[
        "structuredContent"
    ]
    assert rack["status"] == "created"
    assert rack["created"] is True
    assert rack["location"]["name"] == "Gewürzregal"
    assert rack["location"]["kind"] == "pantry"

    repeated = (
        await call_tool(
            client, mcp_token, "create_location", {"name": "  gewürzregal  ", "kind": "other"}
        )
    )["structuredContent"]
    assert repeated["status"] == "already_exists"
    assert repeated["created"] is False
    assert repeated["location"]["id"] == rack["location"]["id"]

    cellar = (
        await call_tool(client, mcp_token, "create_location", {"name": "Keller", "kind": "other"})
    )["structuredContent"]
    assert cellar["status"] == "created"
    assert cellar["location"]["kind"] == "other"

    blank = await call_tool(client, mcp_token, "create_location", {"name": "   "})
    assert blank["isError"] is True


async def test_mcp_list_stock_filters_by_category_and_place(
    anna: Home, client: AsyncTestClient, mcp_token: str, chili_oil: dict[str, Any]
):
    async def stock(**filters: str) -> dict[str, Any]:
        return (await call_tool(client, mcp_token, "list_stock", filters))["structuredContent"]

    everything = await stock()
    assert everything["count"] == 4
    assert everything["total_units"] == 7
    assert everything["category"] is None
    assert everything["location_id"] is None

    for category in ("spices", "Gewürze"):
        spices = await stock(category=category)
        assert spices["category"] == "spices"
        assert {item["food_id"] for item in spices["items"]} == {SALT, CINNAMON}
        assert all(item["category"] == "spices" for item in spices["items"])

    custom = await stock(category="hot sauces")
    assert custom["category"] == chili_oil["category"]
    assert [item["food_id"] for item in custom["items"]] == [chili_oil["food_id"]]

    fridge = await stock(location_id=anna.fridge)
    assert fridge["location_id"] == anna.fridge
    assert [item["food_id"] for item in fridge["items"]] == [MILK]

    pantry_name = (await locations(client, mcp_token))[anna.pantry]["name"]
    pantry = await stock(location_name=pantry_name.lower())
    assert pantry["location_id"] == anna.pantry
    assert pantry["count"] == 3


async def test_mcp_list_stock_refuses_an_unknown_or_conflicting_filter(
    anna: Home, client: AsyncTestClient, mcp_token: str
):
    await create_location(client, mcp_token, "Gewürzregal")

    bad_category = await call_tool(client, mcp_token, "list_stock", {"category": "NonExistentCat"})
    assert bad_category["isError"] is True
    assert bad_category["structuredContent"]["error"] == "category_not_found"
    assert len(bad_category["structuredContent"]["available_categories"]) > 0

    for place in (
        {"location_name": "Nowhere"},
        {"location_id": anna.fridge, "location_name": "Gewürzregal"},
    ):
        bad_place = await call_tool(client, mcp_token, "list_stock", place)
        assert bad_place["isError"] is True
        assert bad_place["structuredContent"]["error"] == "location_not_found"


async def test_mcp_move_inventory_moves_whole_and_partial_lots(
    anna: Home,
    client: AsyncTestClient,
    mcp_token: str,
    chili_oil: dict[str, Any],
    settings: Settings,
):
    rack_id = await create_location(client, mcp_token, "Gewürzregal")
    cellar_id = await create_location(client, mcp_token, "Keller")

    # Cinnamon whole and 2 of 3 units of salt to the rack, chili oil to a place of its own.
    moved = await call_tool(
        client,
        mcp_token,
        "move_inventory",
        {
            "to_location_name": "Gewürzregal",
            "items": [
                {"food_id": CINNAMON},
                {"food_id": SALT, "units": 2},
                {"food_id": chili_oil["food_id"], "to_location_id": cellar_id},
            ],
        },
    )
    assert moved["isError"] is False
    body = moved["structuredContent"]
    assert body["moved_count"] == 3
    assert body["already_in_location_count"] == 0
    cinnamon, salt, oil = body["results"]
    assert cinnamon["status"] == "moved"
    assert cinnamon["moved_units"] == 1
    assert cinnamon["remaining_in_source"] == 0
    assert cinnamon["to_location_id"] == rack_id
    assert salt["status"] == "moved"
    assert salt["moved_units"] == 2
    assert salt["remaining_in_source"] == 1
    assert oil["to_location_id"] == cellar_id

    # The stock and the places show the moves, and the shopping list stays empty.
    assert await anna.shopping() == []
    rack = (await call_tool(client, mcp_token, "list_stock", {"location_name": "Gewürzregal"}))[
        "structuredContent"
    ]
    assert rack["count"] == 2
    assert rack["total_units"] == 3
    assert {item["food_id"] for item in rack["items"]} == {CINNAMON, SALT}
    after = await locations(client, mcp_token)
    assert {
        location: (after[location]["lot_count"], after[location]["total_units"])
        for location in (rack_id, anna.pantry, cellar_id)
    } == {rack_id: (2, 3), anna.pantry: (1, 1), cellar_id: (1, 1)}

    # The event log says that an assistant made the moves.
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            rows = list(
                await conn.execute(
                    select(EventRow.kind, EventRow.source).where(
                        EventRow.household_id == UUID(anna.id),
                        EventRow.id.in_([UUID(item["event_id"]) for item in body["results"]]),
                    )
                )
            )
    finally:
        await engine.dispose()
    assert rows == [("move", "mcp"), ("move", "mcp"), ("move", "mcp")]


async def test_mcp_move_inventory_leaves_a_lot_that_is_already_there(
    anna: Home, client: AsyncTestClient, mcp_token: str
):
    rack_id = await create_location(client, mcp_token, "Gewürzregal")
    await anna.send(anna.add(CINNAMON, location_id=anna.pantry, expires_on=None))
    move = {"to_location_id": rack_id, "items": [{"food_id": CINNAMON}]}
    await call_tool(client, mcp_token, "move_inventory", move)

    repeated = await call_tool(client, mcp_token, "move_inventory", move)

    assert repeated["isError"] is False
    body = repeated["structuredContent"]
    assert body["moved_count"] == 0
    assert body["already_in_location_count"] == 1
    assert body["results"][0]["status"] == "already_in_location"
    assert body["results"][0]["moved_units"] == 0


@pytest.mark.usefixtures("chili_oil")
async def test_mcp_move_inventory_refuses_a_missing_place_or_lot(
    client: AsyncTestClient, mcp_token: str
):
    rack_id = await create_location(client, mcp_token, "Gewürzregal")

    unknown_place = await call_tool(
        client,
        mcp_token,
        "move_inventory",
        {"to_location_name": "Attic", "items": [{"food_id": CINNAMON}]},
    )
    assert unknown_place["isError"] is True
    assert unknown_place["structuredContent"]["error"] == "location_not_found"

    no_place = await call_tool(
        client, mcp_token, "move_inventory", {"items": [{"food_id": CINNAMON}]}
    )
    assert no_place["isError"] is True
    assert no_place["structuredContent"]["error"] == "invalid_arguments"

    no_lot = await call_tool(
        client,
        mcp_token,
        "move_inventory",
        {"to_location_id": rack_id, "items": [{"food_id": OATS}]},
    )
    assert no_lot["isError"] is True
    assert no_lot["structuredContent"]["results"][0]["error"] == "lot_not_found"


async def test_mcp_move_inventory_cannot_reach_another_households_place(
    client: AsyncTestClient, mcp_token: str, make_user: MakeUser
):
    rack_id = await create_location(client, mcp_token, "Gewürzregal")
    ben = await Home.of(await make_user("Ben"))
    ben_token = (await create_mcp_token(ben.client, ben.id))["token"]

    refused = await call_tool(
        client,
        ben_token,
        "move_inventory",
        {"to_location_id": rack_id, "items": [{"food_id": CINNAMON}]},
    )

    assert refused["isError"] is True
    assert refused["structuredContent"]["error"] == "location_not_found"


async def test_mcp_add_to_inventory_uses_inferred_category_default_location(
    anna: Home, client: AsyncTestClient, mcp_token: str
):
    paprika_powder = str(built_in_food_id("paprika_powder"))
    curry_powder = str(built_in_food_id("curry_powder"))

    rack_id = await create_location(client, mcp_token, "Gewürzregal")

    await anna.send(anna.add(CINNAMON, location_id=anna.pantry, expires_on=None, units=1))
    move_res = await call_tool(
        client,
        mcp_token,
        "move_inventory",
        {
            "to_location_id": rack_id,
            "items": [{"food_id": CINNAMON}],
        },
    )
    assert move_res["isError"] is False

    # New spice with no FoodHabit defaults to Gewürzregal via active lot in Gewürzregal.
    add_first = await call_tool(
        client, mcp_token, "add_to_inventory", {"items": [{"food_id": paprika_powder}]}
    )
    assert add_first["isError"] is False
    assert add_first["structuredContent"]["results"][0]["location_id"] == rack_id

    # Consume all active spice lots; FoodHabit still teaches Gewürzregal for another new spice.
    for lot in await anna.lots():
        await anna.send(
            command(
                "use_up",
                lot=anna.key(
                    lot["food_id"],
                    location_id=lot["location_id"],
                    expires_on=lot["expires_on"],
                    variant=lot["variant"],
                ),
                units=lot["units"],
            )
        )
    assert await anna.lots() == []

    add_second = await call_tool(
        client, mcp_token, "add_to_inventory", {"items": [{"food_id": curry_powder}]}
    )
    assert add_second["isError"] is False
    assert add_second["structuredContent"]["results"][0]["location_id"] == rack_id
