"""Tests for MCP Bearer auth, Streamable HTTP JSON-RPC 2.0 protocol, and tenant isolation."""

from datetime import UTC, datetime, timedelta

from litestar.testing import AsyncTestClient

from tests.conftest import PUBLIC_URL, MakeUser
from tests.mcp_helpers import create_mcp_token, mcp_rpc
from tests.stock_helpers import MILK, SALT, Home, command


async def test_mcp_auth_and_protocol_handshake(make_user: MakeUser, client: AsyncTestClient):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    created = await create_mcp_token(alice, home.id, "Claude")
    token = created["token"]
    assert token.startswith("speis_mcp_")
    assert created["token_prefix"] == token[:16]
    assert created["mcp_url"] == f"{PUBLIC_URL}/api/mcp"

    # Listing tokens never exposes the plaintext secret.
    listed = await alice.get(f"/api/households/{home.id}/mcp-tokens")
    assert listed.status_code == 200
    body = listed.json()
    assert body["mcp_url"] == f"{PUBLIC_URL}/api/mcp"
    assert len(body["tokens"]) == 1
    assert "token" not in body["tokens"][0]
    assert body["tokens"][0]["token_prefix"] == created["token_prefix"]
    assert body["tokens"][0]["last_used_at"] is None

    # Missing, malformed, or unknown tokens are rejected with 401 + WWW-Authenticate.
    for bad_header in [None, "Basic abc", "Bearer wrong_prefix", "Bearer speis_mcp_invalid"]:
        hdrs = {"Authorization": bad_header} if bad_header else {}
        res = await client.post(
            "/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers=hdrs
        )
        assert res.status_code == 401
        assert "Bearer" in res.headers.get("www-authenticate", "")

    # Unauthenticated GET/DELETE -> 401; authenticated -> 405 Method Not Allowed.
    assert (await client.get("/api/mcp")).status_code == 401
    assert (await client.delete("/api/mcp")).status_code == 401
    auth_hdr = {"Authorization": f"Bearer {token}"}
    assert (await client.get("/api/mcp", headers=auth_hdr)).status_code == 405
    assert (await client.delete("/api/mcp", headers=auth_hdr)).status_code == 405

    # Works even from a foreign Origin (MCP clients do not send Speis's origin).
    init_res = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "capabilities": {}},
        },
        headers={"Origin": "https://claude.ai"},
    )
    assert init_res.status_code == 200
    init_body = init_res.json()
    assert init_body["jsonrpc"] == "2.0"
    assert init_body["id"] == 1
    assert init_body["result"]["protocolVersion"] == "2025-03-26"
    assert init_body["result"]["serverInfo"]["name"] == "speis"
    assert "tools" in init_body["result"]["capabilities"]

    # Unknown / newer protocolVersion negotiates to latest supported (2025-11-25).
    init_future = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": "v-future",
            "method": "initialize",
            "params": {"protocolVersion": "2099-01-01", "capabilities": {}},
        },
    )
    assert init_future.json()["result"]["protocolVersion"] == "2025-11-25"
    server_info = init_future.json()["result"]["serverInfo"]
    assert server_info["title"] == "Speis"
    assert server_info["icons"] == [
        {
            "src": f"{PUBLIC_URL}/pwa-192x192.png",
            "mimeType": "image/png",
            "sizes": ["192x192"],
        }
    ]

    # Notification without `id` -> 202 Accepted.
    notif_res = await mcp_rpc(
        client, token, {"jsonrpc": "2.0", "method": "notifications/initialized"}
    )
    assert notif_res.status_code == 202

    # Ping and tools/list.
    init_2025_06 = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": "v2",
            "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}},
        },
    )
    assert init_2025_06.json()["result"]["protocolVersion"] == "2025-06-18"

    ping_res = await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": "p1", "method": "ping"})
    assert ping_res.status_code == 200
    assert ping_res.json()["result"] == {}

    tools_res = await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert tools_res.status_code == 200
    tool_names = [t["name"] for t in tools_res.json()["result"]["tools"]]
    assert tool_names == [
        "list_households",
        "list_expiring_soon",
        "list_stock",
        "search_stock",
        "list_locations",
        "create_location",
        "update_location",
        "reorder_locations",
        "delete_location",
        "move_inventory",
        "list_shopping_list",
        "add_to_shopping_list",
        "update_shopping_item",
        "remove_from_shopping_list",
        "consume_item",
        "reduce_inventory",
        "discard_item",
        "freeze_item",
        "update_lot",
        "undo_event",
        "list_events",
        "get_impact_report",
        "set_min_quantity",
        "add_to_inventory",
        "list_categories",
        "create_food",
        "update_food",
        "delete_food",
        "forget_link",
        "list_recipes",
        "save_recipe",
        "delete_recipe",
    ]

    # Error handling: invalid JSON, unknown method, unknown tool.
    bad_json = await client.post(
        "/api/mcp", content=b"{not-json", headers={**auth_hdr, "Content-Type": "application/json"}
    )
    assert bad_json.status_code == 400
    assert bad_json.json()["error"]["code"] == -32700

    unknown_method = await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": 3, "method": "nope"})
    assert unknown_method.json()["error"]["code"] == -32601

    unknown_tool = await mcp_rpc(
        client,
        token,
        {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "drop_table"}},
    )
    assert unknown_tool.json()["error"]["code"] == -32602

    # last_used_at is recorded after use.
    listed_after = (await alice.get(f"/api/households/{home.id}/mcp-tokens")).json()
    assert listed_after["tokens"][0]["last_used_at"] is not None


async def test_mcp_jsonrpc_edge_cases(make_user: MakeUser, client: AsyncTestClient):
    alice = await make_user("Alice")
    home = await Home.of(alice)
    token = (await create_mcp_token(alice, home.id))["token"]

    # Boolean JSON-RPC id is rejected with -32600.
    for bad_id in (True, False):
        res = await mcp_rpc(client, token, {"jsonrpc": "2.0", "id": bad_id, "method": "ping"})
        assert res.status_code == 400
        assert res.json()["error"]["code"] == -32600

    # Explicit `"arguments": null` is normalized to `{}` in tools/call.
    null_args = await mcp_rpc(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {"name": "list_shopping_list", "arguments": None},
        },
    )
    assert null_args.status_code == 200
    assert null_args.json()["result"]["isError"] is False
    assert null_args.json()["result"]["structuredContent"]["count"] == 0


async def test_mcp_token_revocation_and_member_cascade(
    make_user: MakeUser, client: AsyncTestClient
):
    owner = await make_user("Owner")
    member = await make_user("Member")
    home = await Home.of(owner)
    invite = (await owner.post(f"/api/households/{home.id}/invites")).json()
    assert (await member.post(f"/api/invites/{invite['code']}/accept")).status_code == 201

    # A member can create, list, and revoke tokens in their household.
    member_tok = await create_mcp_token(member, home.id, "Member ChatGPT")
    ping_ok = await mcp_rpc(
        client, member_tok["token"], {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    )
    assert ping_ok.status_code == 200

    # Revoking immediately invalidates the token.
    del_res = await member.delete(f"/api/households/{home.id}/mcp-tokens/{member_tok['id']}")
    assert del_res.status_code == 204
    assert (
        await mcp_rpc(client, member_tok["token"], {"jsonrpc": "2.0", "id": 2, "method": "ping"})
    ).status_code == 401
    # Revoking an already-revoked token returns 404.
    assert (
        await member.delete(f"/api/households/{home.id}/mcp-tokens/{member_tok['id']}")
    ).status_code == 404

    # Removing a member cascades and invalidates any active tokens they created.
    member_tok_2 = await create_mcp_token(member, home.id, "Member Phone")
    member_id = (await member.get("/api/me")).json()["id"]
    assert (await owner.delete(f"/api/households/{home.id}/members/{member_id}")).status_code == 204
    assert (
        await mcp_rpc(client, member_tok_2["token"], {"jsonrpc": "2.0", "id": 3, "method": "ping"})
    ).status_code == 401


async def test_mcp_household_scoping_isolation(make_user: MakeUser, client: AsyncTestClient):
    today = datetime.now(UTC).date()
    soon = (today + timedelta(days=2)).isoformat()

    alice = await make_user("Alice")
    bob = await make_user("Bob")
    alice_home = await Home.of(alice)
    bob_home = await Home.of(bob)

    # Non-member cannot access another household's token endpoints.
    assert (await bob.get(f"/api/households/{alice_home.id}/mcp-tokens")).status_code == 404
    assert (
        await bob.post(f"/api/households/{alice_home.id}/mcp-tokens", json={"name": "Sneaky"})
    ).status_code == 404

    await alice_home.send(
        command(
            "add",
            food_id=MILK,
            location_id=alice_home.fridge,
            expires_on=soon,
            date_kind="use_by",
            units=2,
        ),
        command("shopping_add", text="Alice Secret Bread", quantity=1),
    )
    await bob_home.send(
        command(
            "add",
            food_id=SALT,
            location_id=bob_home.pantry,
            expires_on=soon,
            date_kind="best_before",
            units=1,
        ),
        command("shopping_add", text="Bob Secret Coffee", quantity=1),
    )

    alice_token = (await create_mcp_token(alice, alice_home.id))["token"]
    bob_token = (await create_mcp_token(bob, bob_home.id))["token"]

    # Alice sees only Milk and Alice's shopping list.
    alice_exp = await mcp_rpc(
        client,
        alice_token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "list_expiring_soon", "arguments": {"days": 7}},
        },
    )
    alice_items = alice_exp.json()["result"]["structuredContent"]["items"]
    assert [item["food_id"] for item in alice_items] == [MILK]

    alice_shop = await mcp_rpc(
        client,
        alice_token,
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "list_shopping_list", "arguments": {}},
        },
    )
    assert [i["text"] for i in alice_shop.json()["result"]["structuredContent"]["items"]] == [
        "Alice Secret Bread"
    ]

    # Bob's token cannot consume Alice's milk.
    bob_consume_milk = await mcp_rpc(
        client,
        bob_token,
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "consume_item", "arguments": {"food_id": MILK}},
        },
    )
    assert bob_consume_milk.json()["result"]["isError"] is True
    assert (await alice_home.lots())[0]["units"] == 2
