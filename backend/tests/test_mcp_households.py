"""One MCP connection that reaches several households of its member."""

import asyncio
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from httpx import Response
from litestar.exceptions import NotFoundException
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from speis.mcp.oauth import forget_old_oauth
from speis.mcp.tokens import lock_chosen_households
from speis.mcp.tools import TOOLS
from tests.conftest import MakeUser
from tests.mcp_helpers import OATS, call_tool, mcp_rpc, pkce_challenge
from tests.stock_helpers import MILK, SALT, Home, command, join

REDIRECT_URI = "https://assistant.example/callback"
VERIFIER = "speis-pkce-verifier-with-sufficient-entropy-0123456789"
SOON = (datetime.now(UTC).date() + timedelta(days=2)).isoformat()


async def another_home(client: AsyncTestClient, name: str) -> Home:
    created = await client.post("/api/households", json={"name": name})
    assert created.status_code == 201, created.text
    return await Home.of(client, created.json()["id"])


async def named_home(client: AsyncTestClient, name: str) -> Home:
    """The member's main household, renamed."""
    home = await Home.of(client)
    renamed = await client.patch(f"/api/households/{home.id}", json={"name": name})
    assert renamed.status_code == 200, renamed.text
    return home


async def connect(home: Home, *others: Home, name: str = "Claude") -> dict[str, Any]:
    """A key made by hand in the settings of `home`, for it and the other households."""
    response = await home.client.post(
        f"/api/households/{home.id}/mcp-tokens",
        json={"name": name, "household_ids": [h.id for h in (home, *others)]},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def listed(home: Home, client: AsyncTestClient | None = None) -> list[dict[str, Any]]:
    response = await (client or home.client).get(f"/api/households/{home.id}/mcp-tokens")
    assert response.status_code == 200, response.text
    return response.json()["tokens"]


async def reached(client: AsyncTestClient, token: str) -> list[str]:
    result = await call_tool(client, token, "list_households")
    return [h["name"] for h in result["structuredContent"]["households"]]


async def ping(client: AsyncTestClient, token: str) -> int:
    response = await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": 1, "method": "ping"})
    return response.status_code


async def registered(client: AsyncTestClient) -> str:
    response = await client.post(
        "/api/oauth/register", json={"client_name": "Claude", "redirect_uris": [REDIRECT_URI]}
    )
    return response.json()["client_id"]


async def approve(member: AsyncTestClient, client_id: str, **choice: Any) -> Any:
    return await member.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_challenge": pkce_challenge(VERIFIER),
            **choice,
        },
    )


async def exchange(client: AsyncTestClient, client_id: str, approved: Any) -> Any:
    assert approved.status_code == 200, approved.text
    code = parse_qs(urlsplit(approved.json()["redirect_to"]).query)["code"][0]
    return await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
        },
    )


async def test_consent_connects_exactly_the_chosen_households(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    await another_home(mara, "Secret cellar")
    stranger = await Home.of(await make_user("Stranger"))
    client_id = await registered(client)

    foreign = await approve(mara, client_id, household_ids=[city.id, stranger.id])
    assert foreign.status_code == 404
    assert (await approve(mara, client_id, household_ids=[])).status_code == 400
    assert (await approve(mara, client_id)).status_code == 400

    approved = await approve(mara, client_id, household_ids=[city.id, lake.id])
    token = (await exchange(client, client_id, approved)).json()["access_token"]
    answer = (await call_tool(client, token, "list_households"))["structuredContent"]
    assert answer == {
        "count": 2,
        "households": [
            {"id": city.id, "name": "City flat", "member_count": 1},
            {"id": lake.id, "name": "Lake house", "member_count": 1},
        ],
    }

    refused = await call_tool(client, token, "list_stock", {"household": "Secret cellar"})
    assert refused["isError"] is True
    assert refused["structuredContent"]["error"] == "household_not_connected"
    offered = refused["structuredContent"]["connected_households"]
    assert [h["name"] for h in offered] == ["City flat", "Lake house"]

    # A consent page from before the update sends one household.
    old_page = await approve(mara, client_id, household_id=lake.id)
    token = (await exchange(client, client_id, old_page)).json()["access_token"]
    assert await reached(client, token) == ["Lake house"]


async def test_exchange_leaves_out_a_household_left_since_the_consent(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await Home.of(ben)
    await join(bens, mara)
    client_id = await registered(client)
    approved = await approve(mara, client_id, household_ids=[city.id, bens.id])
    mara_id = (await mara.get("/api/me")).json()["id"]
    left = await ben.delete(f"/api/households/{bens.id}/members/{mara_id}")
    assert left.status_code == 204

    token = (await exchange(client, client_id, approved)).json()["access_token"]
    assert await reached(client, token) == ["City flat"]


async def test_reads_answer_for_every_connected_household(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    cellar = await another_home(mara, "Secret cellar")
    await city.send(city.add(MILK, expires_on=SOON))
    await lake.send(lake.add(SALT, expires_on=SOON))
    await cellar.send(cellar.add(OATS, expires_on=SOON))
    token = (await connect(city, lake))["token"]

    expiring = await call_tool(client, token, "list_expiring_soon", {"days": 7})
    groups = expiring["structuredContent"]["households"]
    assert [(g["household"], g["household_id"]) for g in groups] == [
        ("City flat", city.id),
        ("Lake house", lake.id),
    ]
    assert [[item["food_id"] for item in g["items"]] for g in groups] == [[MILK], [SALT]]

    # Naming one, by id or by name, gives the plain answer of a single household.
    for named in (lake.id, "Lake house", " Lake house "):
        one = await call_tool(client, token, "list_stock", {"household": named})
        assert one["structuredContent"]["household"] == "Lake house"
        assert [i["food_id"] for i in one["structuredContent"]["items"]] == [SALT]

    # A filter only one household knows still answers for that one.
    await lake.client.post(
        f"/api/households/{lake.id}/locations", json={"name": "Boathouse", "kind": "other"}
    )
    boathouse = await call_tool(client, token, "list_stock", {"location_name": "Boathouse"})
    assert boathouse["isError"] is False
    first, second = boathouse["structuredContent"]["households"]
    assert first["error"] == "location_not_found"
    assert second["count"] == 0


async def test_every_read_tool_answers_for_all_and_names_the_households(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    token = (await connect(city, lake))["token"]
    reads = [
        t["name"]
        for t in TOOLS
        if t["annotations"]["readOnlyHint"] and t["name"] != "list_households"
    ]
    assert len(reads) == 9
    for name in reads:
        arguments = {"query": "milk"} if name == "search_stock" else {}
        result = await call_tool(client, token, name, arguments)
        assert result["isError"] is False, name
        groups = result["structuredContent"]["households"]
        assert [g["household"] for g in groups] == ["City flat", "Lake house"], name


async def test_a_long_list_in_a_combined_read_is_cut_and_says_so(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    await city.send(*(command("shopping_add", text=f"Thing {i:03}") for i in range(120)))
    await lake.send(command("shopping_add", text="Candles"))
    token = (await connect(city, lake))["token"]

    combined = (await call_tool(client, token, "list_shopping_list"))["structuredContent"]
    long, short = combined["households"]
    assert (long["count"], long["shown"], long["truncated"]) == (120, 100, True)
    assert len(long["items"]) == 100
    assert "truncated" not in short
    assert [i["text"] for i in short["items"]] == ["Candles"]
    assert "household" in combined["message"]
    full = await call_tool(client, token, "list_shopping_list", {"household": city.id})
    assert len(full["structuredContent"]["items"]) == 120


async def test_a_combined_event_page_continues_in_its_household(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    await city.send(*(command("shopping_add", text=f"Thing {i:03}") for i in range(120)))
    token = (await connect(city, lake))["token"]

    events = (await call_tool(client, token, "list_events", {"limit": 200}))["structuredContent"]
    page = events["households"][0]
    assert len(page["events"]) == 100
    unnamed = await call_tool(client, token, "list_events", {"before": page["next_before"]})
    assert unnamed["structuredContent"]["error"] == "household_required"
    rest = await call_tool(
        client,
        token,
        "list_events",
        {"before": page["next_before"], "household": city.id, "limit": 200},
    )
    assert len(rest["structuredContent"]["events"]) == 20


async def test_writes_need_a_household_and_change_nothing_without_one(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    homes = (city, lake)
    for home in homes:
        await home.send(home.add(MILK, units=5), command("shopping_add", text="Candles"))
    token = (await connect(city, lake))["token"]

    async def state() -> list[Any]:
        return [
            (
                await home.stock(),
                (await mara.get(f"/api/households/{home.id}")).json()["locations"],
                (await mara.get(f"/api/households/{home.id}/recipes")).json(),
                (await mara.get(f"/api/households/{home.id}/events")).json(),
            )
            for home in homes
        ]

    before = await state()
    valid: dict[str, dict[str, Any]] = {
        "add_to_inventory": {"items": [{"food_id": OATS}]},
        "consume_item": {"food_id": MILK},
        "discard_item": {"food_id": MILK},
        "reduce_inventory": {"items": [{"food_id": MILK}]},
        "add_to_shopping_list": {"item": "Matches"},
        "remove_from_shopping_list": {"items": [{"item": "Candles"}]},
        "create_location": {"name": "Attic"},
        "create_food": {"name": "Pickled plums"},
        "save_recipe": {"name": "Porridge", "ingredients": [{"food_id": OATS}]},
        "set_min_quantity": {"food_id": MILK, "min_quantity": 5},
    }
    place = {"location_id": city.fridge}
    refused = valid | {
        "freeze_item": {"food_id": MILK},
        "update_lot": {"food_id": MILK, "level": "half"},
        "undo_event": {"event_id": str(uuid4())},
        "update_location": {**place, "name": "Larder"},
        "delete_location": place,
        "reorder_locations": {"location_ids": [city.fridge]},
        "move_inventory": {"items": [{"food_id": MILK}], "to_location_id": city.pantry},
        "update_shopping_item": {"item": "Candles", "checked": True},
        "update_food": {"food_id": MILK, "shelf_life_days": 3},
        "delete_food": {"food_id": MILK},
        "forget_link": {"source": "barcode", "key": "4000000000001"},
        "delete_recipe": {"name": "Porridge"},
    }
    writes = [t["name"] for t in TOOLS if not t["annotations"]["readOnlyHint"]]
    assert set(refused) == set(writes)
    for name in writes:
        for household in ({}, {"household": None}, {"household": "Elsewhere"}):
            result = await call_tool(client, token, name, {**refused[name], **household})
            assert result["isError"] is True, name
            payload = result["structuredContent"]
            assert payload["error"] == (
                "household_not_connected" if household.get("household") else "household_required"
            )
            assert [h["id"] for h in payload["connected_households"]] == [city.id, lake.id]
    assert await state() == before

    # The same calls work once they name the household, and touch only that one.
    for name, arguments in valid.items():
        result = await call_tool(client, token, name, {**arguments, "household": "Lake house"})
        assert result["isError"] is False, (name, result)
        assert result["structuredContent"]["household"] == "Lake house"
        assert result["structuredContent"]["household_id"] == lake.id
    after = await state()
    assert after[0] == before[0]
    assert after[1] != before[1]


async def test_names_must_be_exact_and_unique(make_user: MakeUser, client: AsyncTestClient) -> None:
    mara = await make_user("Mara")
    first = await named_home(mara, "Home")
    second = await another_home(mara, "Home")
    token = (await connect(first, second))["token"]

    twice = await call_tool(
        client, token, "create_location", {"name": "Attic", "household": "Home"}
    )
    assert twice["structuredContent"]["error"] == "household_ambiguous"
    for wrong in ("home", "Hom", "", str(uuid4())):
        refused = await call_tool(client, token, "list_stock", {"household": wrong})
        assert refused["structuredContent"]["error"] == "household_not_connected", wrong
    by_id = {"name": "Attic", "household": second.id.upper()}
    made = await call_tool(client, token, "create_location", by_id)
    assert made["structuredContent"]["household_id"] == second.id
    # A household called like the id of another one does not silently lose to it.
    renamed = await mara.patch(f"/api/households/{first.id}", json={"name": second.id})
    assert renamed.status_code == 200
    unclear = await call_tool(client, token, "create_location", by_id | {"household": second.id})
    assert unclear["structuredContent"]["error"] == "household_ambiguous"
    not_text = await call_tool(client, token, "list_stock", {"household": 7})
    assert not_text["structuredContent"]["error"] == "invalid_arguments"


async def test_ids_of_one_household_do_not_work_in_another(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    token = (await connect(city, lake))["token"]

    async def in_city(tool: str, **arguments: Any) -> dict[str, Any]:
        result = await call_tool(client, token, tool, {**arguments, "household": city.id})
        assert result["isError"] is False, result
        return result["structuredContent"]

    food = (await in_city("create_food", name="Pickled plums"))["food_id"]
    added = await in_city("add_to_inventory", items=[{"food_id": food}, {"food_id": MILK}])
    event = added["results"][1]["event_id"]
    recipe = (await in_city("save_recipe", name="Porridge", ingredients=[{"food_id": OATS}]))[
        "recipe_id"
    ]
    await in_city("add_to_shopping_list", item="Candles")
    entry = (await in_city("list_shopping_list"))["items"][0]["id"]
    # The lake house has milk as well, so a wrong place or event is all that can refuse.
    await lake.send(lake.add(MILK, units=3), command("shopping_add", text="Matches"))

    async def state() -> list[Any]:
        return [
            (
                await home.stock(),
                (await mara.get(f"/api/households/{home.id}")).json()["locations"],
                (await mara.get(f"/api/households/{home.id}/recipes")).json(),
                await home.foods(),
            )
            for home in (city, lake)
        ]

    before = await state()
    milk = {"food_id": MILK}
    cases: list[tuple[str, dict[str, Any]]] = [
        ("add_to_inventory", {"items": [{"food_id": food}]}),
        ("add_to_inventory", {"items": [{**milk, "location_id": city.fridge}]}),
        ("consume_item", {"food_id": food}),
        ("consume_item", {**milk, "location_id": city.fridge}),
        ("reduce_inventory", {"items": [{"food_id": food}]}),
        ("reduce_inventory", {"items": [{**milk, "location_id": city.fridge}]}),
        ("discard_item", {"food_id": food}),
        ("discard_item", {**milk, "location_id": city.fridge}),
        ("freeze_item", {"food_id": food}),
        ("freeze_item", {**milk, "to_location_id": city.freezer}),
        ("update_lot", {"food_id": food, "confirm": True}),
        ("update_lot", {**milk, "new_food_id": food}),
        ("move_inventory", {"items": [milk], "to_location_id": city.pantry}),
        ("move_inventory", {"items": [{**milk, "to_location_id": city.pantry}]}),
        ("undo_event", {"event_id": event}),
        ("list_events", {"before": event}),
        ("list_stock", {"location_id": city.fridge}),
        ("update_location", {"location_id": city.fridge, "name": "Taken over"}),
        ("delete_location", {"location_id": city.pantry}),
        ("reorder_locations", {"location_ids": [city.pantry, city.fridge, city.freezer]}),
        ("add_to_shopping_list", {"food_id": food}),
        ("update_shopping_item", {"id": entry, "checked": True}),
        ("set_min_quantity", {"food_id": food, "min_quantity": 4}),
        ("update_food", {"food_id": food, "name": "Taken over"}),
        ("update_food", {**milk, "location_id": city.fridge, "shelf_life_days": 3}),
        ("delete_food", {"food_id": food}),
        ("save_recipe", {"name": "Copied", "ingredients": [{"food_id": food}]}),
        ("save_recipe", {"recipe_id": recipe, "name": "Copied", "ingredients": []}),
        ("delete_recipe", {"recipe_id": recipe}),
    ]
    for name, arguments in cases:
        result = await call_tool(client, token, name, {**arguments, "household": lake.id})
        assert result["isError"] is True, (name, arguments, result["structuredContent"])
        assert result["structuredContent"]["household_id"] == lake.id
    removed = await call_tool(
        client,
        token,
        "remove_from_shopping_list",
        {"items": [{"id": entry}], "household": lake.id},
    )
    assert removed["structuredContent"]["results"][0]["status"] == "not_found"
    assert await state() == before


async def test_one_connected_household_works_without_the_argument(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    await another_home(mara, "Lake house")
    created = await mara.post(f"/api/households/{city.id}/mcp-tokens", json={"name": "Claude"})
    token = created.json()["token"]
    assert await reached(client, token) == ["City flat"]

    added = await call_tool(client, token, "add_to_inventory", {"items": [{"food_id": MILK}]})
    assert added["structuredContent"]["household"] == "City flat"
    assert [lot["food_id"] for lot in await city.lots()] == [MILK]
    stock = await call_tool(client, token, "list_stock")
    assert stock["structuredContent"]["count"] == 1
    assert "households" not in stock["structuredContent"]
    # A household that is not connected is refused, never swapped for the connected one.
    other = await call_tool(
        client, token, "consume_item", {"food_id": MILK, "household": "Lake house"}
    )
    assert other["structuredContent"]["error"] == "household_not_connected"
    assert len(await city.lots()) == 1


async def test_tool_schemas_offer_an_optional_household() -> None:
    for tool in TOOLS:
        schema = tool["inputSchema"]
        assert ("household" in schema["properties"]) is (tool["name"] != "list_households")
        assert "household" not in schema.get("required", [])
        assert len(tool["description"]) <= 1024, "clients cut longer descriptions"


async def test_losing_one_household_keeps_the_others_connected(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await named_home(ben, "Ben's place")
    await join(bens, mara)
    marys_view = await Home.of(mara, bens.id)
    # Made in Ben's household, so that is the one the older app version knows.
    both = (await connect(marys_view, city))["token"]
    only_bens = (await connect(marys_view, name="ChatGPT"))["token"]
    assert await reached(client, both) == ["Ben's place", "City flat"]

    mara_id = (await mara.get("/api/me")).json()["id"]
    removed = await ben.delete(f"/api/households/{bens.id}/members/{mara_id}")
    assert removed.status_code == 204

    assert await reached(client, both) == ["City flat"]
    refused = await call_tool(client, both, "list_stock", {"household": bens.id})
    assert refused["structuredContent"]["error"] == "household_not_connected"
    assert await listed(bens) == []
    assert [t["name"] for t in await listed(city)] == ["Claude"]
    # A connection without any household left is dead, and joining again does not revive it.
    assert await ping(client, only_bens) == 401
    await join(bens, mara)
    assert await ping(client, only_bens) == 401
    assert await reached(client, both) == ["City flat"]

    async with sessions() as db, db.begin():
        await forget_old_oauth(db)
        assert list(await db.scalars(text("select name from mcp_tokens"))) == ["Claude"]
    assert await ping(client, both) == 200


async def test_settings_name_only_households_the_viewer_is_in(make_user: MakeUser) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await named_home(ben, "Ben's place")
    await join(bens, mara)
    marys_view = await Home.of(mara, bens.id)
    await connect(city, marys_view)

    # Mara sees both households. Ben is not told that there is another one.
    [marys] = await listed(marys_view)
    assert [h["name"] for h in marys["households"]] == ["Ben's place", "City flat"]
    bens_answer = await ben.get(f"/api/households/{bens.id}/mcp-tokens")
    [seen] = bens_answer.json()["tokens"]
    assert [h["name"] for h in seen["households"]] == ["Ben's place"]
    assert "City flat" not in bens_answer.text
    assert city.id not in bens_answer.text


async def test_who_removes_a_connection_from_a_household_and_who_ends_it(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await named_home(ben, "Ben's place")
    marys_view = await join(bens, mara)
    created = await connect(city, marys_view)

    # Ben cannot touch the other household, only take the shared one off the connection.
    path = f"/api/households/{bens.id}/mcp-tokens/{created['id']}"
    assert (await ben.delete(f"{path}/households")).status_code == 403
    assert (
        await ben.put(f"{path}/households", json={"household_ids": [bens.id]})
    ).status_code == 403
    assert await reached(client, created["token"]) == ["Ben's place", "City flat"]
    assert (await ben.delete(path)).status_code == 204
    assert await reached(client, created["token"]) == ["City flat"]
    assert await listed(bens) == []
    assert (await ben.delete(path)).status_code == 404

    # Mara ends all of it at once.
    second = await connect(city, marys_view, name="ChatGPT")
    ended = await mara.delete(f"/api/households/{city.id}/mcp-tokens/{second['id']}/households")
    assert ended.status_code == 204
    assert await ping(client, second["token"]) == 401
    assert await listed(bens) == []

    # Taking off the last household ends the connection as well.
    last = await mara.delete(f"/api/households/{city.id}/mcp-tokens/{created['id']}")
    assert last.status_code == 204
    assert await ping(client, created["token"]) == 401


async def test_a_member_changes_the_households_of_their_connection(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    stranger = await Home.of(await make_user("Stranger"))
    created = await connect(city)

    async def change(home: Home, *ids: str) -> int:
        response = await mara.put(
            f"/api/households/{home.id}/mcp-tokens/{created['id']}/households",
            json={"household_ids": list(ids)},
        )
        return response.status_code

    assert await change(city, city.id, lake.id) == 204
    assert await reached(client, created["token"]) == ["City flat", "Lake house"]
    assert await change(city, city.id, stranger.id) == 404
    assert await change(city) == 400
    assert await reached(client, created["token"]) == ["City flat", "Lake house"]
    assert await change(lake, lake.id) == 204
    assert await reached(client, created["token"]) == ["Lake house"]
    # The connection is no longer one of the city flat's.
    assert await change(city, city.id) == 404


async def test_the_limit_counts_connections_in_each_household(
    make_user: MakeUser, client: AsyncTestClient
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    both = await connect(city, lake)
    for i in range(19):
        await connect(lake, name=f"Assistant {i}")
    client_id = await registered(client)

    refused = await mara.post(
        f"/api/households/{city.id}/mcp-tokens",
        json={"name": "One more", "household_ids": [city.id, lake.id]},
    )
    assert (refused.status_code, refused.json()["detail"]) == (400, "too_many_mcp_tokens")
    consent = await approve(mara, client_id, household_ids=[city.id, lake.id])
    assert (consent.status_code, consent.json()["detail"]) == (400, "too_many_mcp_tokens")
    assert [t["name"] for t in await listed(city)] == ["Claude"]

    # The full household does not stop the other one, nor a change that needs no new place.
    other = await connect(city, name="One more")
    path = f"/api/households/{city.id}/mcp-tokens"
    body = {"household_ids": [city.id, lake.id]}
    assert (await mara.put(f"{path}/{both['id']}/households", json=body)).status_code == 204
    full = await mara.put(f"{path}/{other['id']}/households", json=body)
    assert (full.status_code, full.json()["detail"]) == (400, "too_many_mcp_tokens")
    # Taking the household off a connection frees its place.
    freed = await mara.delete(f"/api/households/{lake.id}/mcp-tokens/{both['id']}")
    assert freed.status_code == 204
    assert (await mara.put(f"{path}/{other['id']}/households", json=body)).status_code == 204


async def test_deleting_the_account_ends_its_connections(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await named_home(ben, "Ben's place")
    await join(bens, mara)
    token = (await connect(await Home.of(mara, bens.id), city))["token"]
    bens_token = (await connect(bens))["token"]

    assert (await mara.delete("/api/me")).status_code == 204
    assert await ping(client, token) == 401
    assert await reached(client, bens_token) == ["Ben's place"]
    async with sessions() as db:
        assert await db.scalar(text("select count(*) from mcp_tokens")) == 1
        assert await db.scalar(text("select count(*) from mcp_token_households")) == 1


async def overtaken(
    sessions: async_sessionmaker[AsyncSession],
    request: Callable[[], Coroutine[Any, Any, Response]],
    *statements: str,
    **ids: Any,
) -> Response:
    """The answer to `request` when another transaction runs `statements` first. The request
    starts after the first one, which takes a lock, and waits for it until the commit."""
    first, *rest = statements
    waiting = text(
        "select count(*) from pg_stat_activity"
        " where datname = current_database() and wait_event_type = 'Lock'"
    )
    async with sessions() as other, sessions() as watching:
        await other.execute(text(first), ids)
        # The test client blocks its thread, so the request gets one of its own.
        answer = asyncio.create_task(asyncio.to_thread(lambda: asyncio.run(request())))
        async with asyncio.timeout(10):
            while not await watching.scalar(waiting):
                await watching.rollback()
                await asyncio.sleep(0.02)
        # A request that holds what the rest needs would end in a deadlock here.
        for statement in rest:
            await other.execute(text(statement), ids)
        await other.commit()
        return await answer


HOLD_HOUSEHOLD = "select 1 from households where id = :household for update"
LEAVE = "delete from memberships where household_id = :household and user_id = :user"


@pytest.mark.parametrize(
    "removal",
    [
        (HOLD_HOUSEHOLD, LEAVE),
        (
            HOLD_HOUSEHOLD,
            "delete from mcp_token_households"
            " where token_id = :token and household_id = :household",
        ),
        (
            "select 1 from mcp_tokens where id = :token for update",
            "delete from mcp_token_households"
            " where token_id = :token and household_id = :household",
        ),
        ("update mcp_tokens set revoked_at = now() where id = :token",),
    ],
    ids=[
        "left the household",
        "household removed",
        "connection changed",
        "disconnected everywhere",
    ],
)
@pytest.mark.parametrize("tool", ["create_location", "add_to_inventory"])
async def test_a_write_that_a_removal_overtakes_changes_nothing(
    make_user: MakeUser,
    client: AsyncTestClient,
    sessions: async_sessionmaker[AsyncSession],
    removal: tuple[str, ...],
    tool: str,
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    bens = await named_home(ben, "Ben's place")
    created = await connect(await join(bens, mara), await named_home(mara, "City flat"))
    # Its first call notes when the connection was last used, which would wait as well.
    await reached(client, created["token"])
    arguments = {
        "create_location": {"name": "Attic"},
        "add_to_inventory": {"items": [{"food_id": MILK}]},
    }[tool]
    message = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": {**arguments, "household": bens.id}},
    }

    answer = await overtaken(
        sessions,
        lambda: mcp_rpc(client, created["token"], message),
        *removal,
        household=UUID(bens.id),
        user=UUID(created["created_by"]),
        token=UUID(created["id"]),
    )
    refused = answer.json()["result"]
    assert refused["isError"] is True
    assert refused["structuredContent"]["error"] == "household_not_connected"
    offered = refused["structuredContent"]["connected_households"]
    assert [h["name"] for h in offered] == ["City flat"]
    locations = (await ben.get(f"/api/households/{bens.id}")).json()["locations"]
    assert "Attic" not in [location["name"] for location in locations]
    assert await bens.lots() == []


async def test_choosing_a_household_of_others_does_not_wait_for_it(
    make_user: MakeUser, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city, bens = await Home.of(mara), await Home.of(ben)
    mara_id = UUID((await mara.get("/api/me")).json()["id"])
    async with sessions() as other, sessions() as db:
        await other.execute(text(HOLD_HOUSEHOLD), {"household": UUID(bens.id)})
        await db.execute(text("set local lock_timeout = '1s'"))
        with pytest.raises(NotFoundException, match="household_not_found"):
            await lock_chosen_households(db, [UUID(city.id), UUID(bens.id)], mara_id)


async def test_a_removed_member_no_longer_takes_connections_off(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    bens = await named_home(ben, "Ben's place")
    await join(bens, mara)
    created = await connect(bens)
    answer = await overtaken(
        sessions,
        lambda: mara.delete(f"/api/households/{bens.id}/mcp-tokens/{created['id']}"),
        HOLD_HOUSEHOLD,
        LEAVE,
        household=UUID(bens.id),
        user=UUID((await mara.get("/api/me")).json()["id"]),
    )
    assert answer.status_code == 404
    assert await reached(client, created["token"]) == ["Ben's place"]


async def test_changing_households_does_not_revive_a_connection_that_just_ended(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara = await make_user("Mara")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    created = await connect(city)
    path = f"/api/households/{city.id}/mcp-tokens/{created['id']}/households"
    answer = await overtaken(
        sessions,
        lambda: mara.put(path, json={"household_ids": [lake.id]}),
        "select 1 from mcp_tokens where id = :token for update",
        "delete from mcp_token_households where token_id = :token",
        token=UUID(created["id"]),
    )
    assert answer.status_code == 404
    assert await ping(client, created["token"]) == 401


async def test_leaving_overtakes_a_change_that_drops_the_same_household(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    lake = await another_home(mara, "Lake house")
    bens = await named_home(ben, "Ben's place")
    created = await connect(city, await join(bens, mara))
    path = f"/api/households/{city.id}/mcp-tokens/{created['id']}/households"
    answer = await overtaken(
        sessions,
        lambda: mara.put(path, json={"household_ids": [city.id, lake.id]}),
        HOLD_HOUSEHOLD,
        LEAVE,
        household=UUID(bens.id),
        user=UUID(created["created_by"]),
    )
    assert answer.status_code == 204
    assert await reached(client, created["token"]) == ["City flat", "Lake house"]


async def test_leaving_overtakes_the_exchange_of_a_code(
    make_user: MakeUser, client: AsyncTestClient, sessions: async_sessionmaker[AsyncSession]
) -> None:
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await named_home(mara, "City flat")
    bens = await named_home(ben, "Ben's place")
    await join(bens, mara)
    mara_id = UUID((await mara.get("/api/me")).json()["id"])
    client_id = await registered(client)

    async def leave_during_exchange(*household_ids: str) -> Response:
        approved = await approve(mara, client_id, household_ids=list(household_ids))
        return await overtaken(
            sessions,
            lambda: exchange(client, client_id, approved),
            HOLD_HOUSEHOLD,
            LEAVE,
            household=UUID(bens.id),
            user=mara_id,
        )

    kept = await leave_during_exchange(city.id, bens.id)
    assert await reached(client, kept.json()["access_token"]) == ["City flat"]
    await join(bens, mara)
    # The code hangs on its first household and goes with it.
    gone = await leave_during_exchange(bens.id, city.id)
    assert (gone.status_code, gone.json()["error"]) == (400, "invalid_grant")
