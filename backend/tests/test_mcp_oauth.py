"""Tests for OAuth 2.1 discovery, Dynamic Client Registration, PKCE, and security hardening."""

import base64
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

from litestar.testing import AsyncTestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from speis.config import Settings
from speis.db.models import McpOAuthClient, McpOAuthCode
from speis.mcp.oauth import forget_old_oauth
from tests.conftest import PUBLIC_URL, MakeUser
from tests.mcp_helpers import mcp_rpc, pkce_challenge
from tests.stock_helpers import Home

REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback"
VERIFIER = "speis-pkce-verifier-with-sufficient-entropy-0123456789"
CHALLENGE = pkce_challenge(VERIFIER)


async def test_mcp_oauth_discovery_metadata(client: AsyncTestClient):
    prm = await client.get("/.well-known/oauth-protected-resource")
    assert prm.status_code == 200
    assert prm.json()["resource"] == f"{PUBLIC_URL}/api/mcp"
    assert prm.json()["authorization_servers"] == [PUBLIC_URL]

    prm_mcp = await client.get("/.well-known/oauth-protected-resource/api/mcp")
    assert prm_mcp.status_code == 200
    assert prm_mcp.json() == prm.json()

    asm = await client.get("/.well-known/oauth-authorization-server")
    assert asm.status_code == 200
    asm_body = asm.json()
    assert asm_body["issuer"] == PUBLIC_URL
    assert asm_body["authorization_endpoint"] == f"{PUBLIC_URL}/oauth/authorize"
    assert asm_body["token_endpoint"] == f"{PUBLIC_URL}/api/oauth/token"
    assert asm_body["registration_endpoint"] == f"{PUBLIC_URL}/api/oauth/register"
    assert "S256" in asm_body["code_challenge_methods_supported"]
    assert asm_body["token_endpoint_auth_methods_supported"] == [
        "none",
        "client_secret_post",
        "client_secret_basic",
    ]

    unauth = await client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert unauth.status_code == 401
    assert (
        f'resource_metadata="{PUBLIC_URL}/.well-known/oauth-protected-resource"'
        in unauth.headers["www-authenticate"]
    )


async def test_mcp_oauth_dcr_redirect_uri_and_input_hardening(client: AsyncTestClient):
    bad_uris = [
        "http://evil.example/cb",
        "http://evil.com\\@localhost/cb",
        "https://[::1",
        "https://example.com:99999/cb",
        "https://example.com:abc/cb",
        "https://a@b.com/cb",
        "https://user:pass@example.com/cb",
        "https://example.com/cb#frag",
        "https://example.com/cb\x00evil",
        "javascript:alert(1)",
    ]
    for bad_uri in bad_uris:
        res = await client.post(
            "/api/oauth/register",
            json={"client_name": "Evil", "redirect_uris": [bad_uri]},
        )
        assert res.status_code == 400, f"Expected 400 for {bad_uri!r}, got {res.status_code}"
        assert res.json()["error"] == "invalid_redirect_uri"

    # NUL byte in client_name rejected with 400 (not 500).
    nul_name = await client.post(
        "/api/oauth/register",
        json={"client_name": "Bad\x00Client", "redirect_uris": [REDIRECT_URI]},
    )
    assert nul_name.status_code == 400
    assert nul_name.json()["error"] == "invalid_client_metadata"


async def test_mcp_oauth_public_pkce_flow_and_replay(make_user: MakeUser, client: AsyncTestClient):
    dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "Claude",
            "redirect_uris": [REDIRECT_URI, "http://127.0.0.1:4321/cb"],
            "token_endpoint_auth_method": "none",
        },
        headers={"Origin": "https://claude.ai"},
    )
    assert dcr.status_code == 201, dcr.text
    reg = dcr.json()
    client_id = reg["client_id"]
    assert client_id.startswith("speis_client_")
    assert "client_secret" not in reg

    alice = await make_user("Alice")
    bob = await make_user("Bob")
    alice_home = await Home.of(alice)
    bob_home = await Home.of(bob)

    preview = await alice.get(
        f"/api/oauth/clients/{client_id}", params={"redirect_uri": REDIRECT_URI}
    )
    assert preview.status_code == 200
    assert preview.json()["client_name"] == "Claude"

    assert (
        await alice.get(
            f"/api/oauth/clients/{client_id}",
            params={"redirect_uri": "https://other.example/cb"},
        )
    ).status_code == 400

    # Alice cannot authorize access to Bob's household.
    assert (
        await alice.post(
            "/api/oauth/authorize",
            json={
                "client_id": client_id,
                "redirect_uri": REDIRECT_URI,
                "household_id": bob_home.id,
                "code_challenge": CHALLENGE,
                "code_challenge_method": "S256",
            },
        )
    ).status_code == 404

    approve = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": alice_home.id,
            "code_challenge": CHALLENGE,
            "code_challenge_method": "S256",
            "state": "xyz-state",
            "resource": f"{PUBLIC_URL}/api/mcp/",
        },
    )
    assert approve.status_code == 200, approve.text
    redirect_to = approve.json()["redirect_to"]
    parsed = urlsplit(redirect_to)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == REDIRECT_URI
    qs = parse_qs(parsed.query)
    assert qs["state"] == ["xyz-state"]
    auth_code = qs["code"][0]

    # Wrong PKCE verifier fails and consumes the single-use code.
    bad_exchange = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": "wrong-verifier-value-that-does-not-match-challenge",
        },
    )
    assert bad_exchange.status_code == 400
    assert bad_exchange.json()["error"] == "invalid_grant"

    # Reusing the same code after failed attempt also fails.
    replay = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
        },
    )
    assert replay.status_code == 400

    # Fresh authorization code exchanges cleanly for a household-scoped MCP Bearer token.
    approve2 = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": alice_home.id,
            "code_challenge": CHALLENGE,
            "code_challenge_method": "S256",
        },
    )
    auth_code_2 = parse_qs(urlsplit(approve2.json()["redirect_to"]).query)["code"][0]

    token_res = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code_2,
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
            "resource": f"{PUBLIC_URL}/api/mcp",
        },
    )
    assert token_res.status_code == 200, token_res.text
    token_body = token_res.json()
    assert token_body["token_type"] == "Bearer"
    access_token = token_body["access_token"]
    assert access_token.startswith("speis_mcp_")

    ping_res = await mcp_rpc(client, access_token, {"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert ping_res.status_code == 200
    listed = (await alice.get(f"/api/households/{alice_home.id}/mcp-tokens")).json()["tokens"]
    assert len(listed) == 1
    assert listed[0]["name"] == "Claude"


async def test_mcp_oauth_pkce_scope_resource_and_json_validation(
    make_user: MakeUser, client: AsyncTestClient
):
    dcr = await client.post(
        "/api/oauth/register",
        json={"client_name": "Validator", "redirect_uris": [REDIRECT_URI]},
    )
    client_id = dcr.json()["client_id"]
    alice = await make_user("Alice")
    home = await Home.of(alice)

    # Unknown scope rejected on /api/oauth/authorize.
    bad_scope = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
            "scope": "mcp admin",
        },
    )
    assert bad_scope.status_code == 400

    # Mismatched RFC 8707 resource rejected on /api/oauth/authorize.
    bad_resource = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
            "resource": "https://other.example/api/mcp",
        },
    )
    assert bad_resource.status_code == 400

    # Invalid code_challenge charset rejected.
    bad_challenge = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": "!" * 43,
        },
    )
    assert bad_challenge.status_code == 400

    # Long OAuth state tokens (e.g. Google OpenAuth / Gemini > 512 chars) are accepted,
    # while absurdly oversized state values are still rejected.
    long_state = "s" * 1024
    long_state_approve = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
            "state": long_state,
        },
    )
    assert long_state_approve.status_code == 200, long_state_approve.text
    assert parse_qs(urlsplit(long_state_approve.json()["redirect_to"]).query)["state"] == [
        long_state
    ]

    too_long_state = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
            "state": "s" * 4097,
        },
    )
    assert too_long_state.status_code == 400

    approve = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
        },
    )
    auth_code = parse_qs(urlsplit(approve.json()["redirect_to"]).query)["code"][0]

    # Too-short or bad-charset PKCE code_verifier rejected with 400 invalid_request.
    for bad_verifier in (
        "short",
        " " * 45,
        "bad verifier with spaces" + "a" * 30,
        "a\x00" + "b" * 45,
    ):
        res = await client.post(
            "/api/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": auth_code,
                "client_id": client_id,
                "redirect_uri": REDIRECT_URI,
                "code_verifier": bad_verifier,
            },
        )
        assert res.status_code == 400
        assert res.json()["error"] == "invalid_request"

    # Mismatched resource on /api/oauth/token rejected with invalid_target.
    bad_tok_res = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": auth_code,
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
            "resource": "https://other.example/api/mcp",
        },
    )
    assert bad_tok_res.status_code == 400
    assert bad_tok_res.json()["error"] == "invalid_target"

    # Non-string JSON body values rejected instead of silently stringified.
    bad_json_types = await client.post(
        "/api/oauth/token",
        json={
            "grant_type": "authorization_code",
            "code": ["not-a-string"],
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
        },
    )
    assert bad_json_types.status_code == 400
    assert bad_json_types.json()["error"] == "invalid_request"


async def test_mcp_oauth_confidential_clients_post_and_basic(
    make_user: MakeUser, client: AsyncTestClient
):
    alice = await make_user("Alice")
    home = await Home.of(alice)

    # client_secret_post
    conf_dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "ChatGPT",
            "redirect_uris": [REDIRECT_URI],
            "token_endpoint_auth_method": "client_secret_post",
        },
    )
    assert conf_dcr.status_code == 201
    conf_reg = conf_dcr.json()
    assert conf_reg["client_secret"].startswith("speis_secret_")

    approve_post = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": conf_reg["client_id"],
            "redirect_uri": REDIRECT_URI,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
        },
    )
    code_post = parse_qs(urlsplit(approve_post.json()["redirect_to"]).query)["code"][0]

    no_secret = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code_post,
            "client_id": conf_reg["client_id"],
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
        },
    )
    assert no_secret.status_code == 401
    assert no_secret.json()["error"] == "invalid_client"

    with_secret = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code_post,
            "client_id": conf_reg["client_id"],
            "client_secret": conf_reg["client_secret"],
            "redirect_uri": REDIRECT_URI,
            "code_verifier": VERIFIER,
        },
    )
    assert with_secret.status_code == 200
    assert with_secret.json()["access_token"].startswith("speis_mcp_")

    # client_secret_basic
    local_cb = "http://127.0.0.1:4321/cb"
    basic_dcr = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "Orca MCP",
            "redirect_uris": [local_cb],
            "token_endpoint_auth_method": "client_secret_basic",
        },
    )
    assert basic_dcr.status_code == 201
    basic_reg = basic_dcr.json()

    approve_basic = await alice.post(
        "/api/oauth/authorize",
        json={
            "client_id": basic_reg["client_id"],
            "redirect_uri": local_cb,
            "household_id": home.id,
            "code_challenge": CHALLENGE,
        },
    )
    code_basic = parse_qs(urlsplit(approve_basic.json()["redirect_to"]).query)["code"][0]

    no_basic = await client.post(
        "/api/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code_basic,
            "client_id": basic_reg["client_id"],
            "redirect_uri": local_cb,
            "code_verifier": VERIFIER,
        },
    )
    assert no_basic.status_code == 401
    assert no_basic.json()["error"] == "invalid_client"
    assert no_basic.headers.get("www-authenticate") == 'Basic realm="Speis OAuth"'

    basic_token = base64.b64encode(
        f"{basic_reg['client_id']}:{basic_reg['client_secret']}".encode()
    ).decode("ascii")
    with_basic = await client.post(
        "/api/oauth/token",
        headers={"Authorization": f"Basic {basic_token}"},
        data={
            "grant_type": "authorization_code",
            "code": code_basic,
            "redirect_uri": local_cb,
            "code_verifier": VERIFIER,
        },
    )
    assert with_basic.status_code == 200
    assert with_basic.json()["access_token"].startswith("speis_mcp_")


async def test_mcp_oauth_client_can_reconnect_after_cleanup(
    client: AsyncTestClient, make_user: MakeUser, settings: Settings
):
    dcr = await client.post(
        "/api/oauth/register",
        json={"client_name": "Abandoned", "redirect_uris": [REDIRECT_URI]},
    )
    abandoned_id = dcr.json()["client_id"]

    registered = await client.post(
        "/api/oauth/register",
        json={
            "client_name": "Reconnect test",
            "redirect_uris": [REDIRECT_URI],
            "token_endpoint_auth_method": "client_secret_post",
        },
    )
    assert registered.status_code == 201
    registration = registered.json()
    client_id = registration["client_id"]
    member = await make_user("Anna")
    home = await Home.of(member)
    consent = {
        "client_id": client_id,
        "redirect_uri": REDIRECT_URI,
        "household_id": home.id,
        "code_challenge": CHALLENGE,
        "code_challenge_method": "S256",
    }
    approved = await member.post("/api/oauth/authorize", json=consent)
    assert approved.status_code == 200, approved.text
    initial_code = parse_qs(urlsplit(approved.json()["redirect_to"]).query)["code"][0]
    exchange = {
        "grant_type": "authorization_code",
        "client_id": client_id,
        "client_secret": registration["client_secret"],
        "redirect_uri": REDIRECT_URI,
        "code_verifier": VERIFIER,
    }
    initial_token = await client.post("/api/oauth/token", data={**exchange, "code": initial_code})
    assert initial_token.status_code == 200, initial_token.text

    engine = create_async_engine(settings.database_url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with sessions() as db, db.begin():
            await forget_old_oauth(db, now=datetime.now(UTC) + timedelta(hours=25))
        async with sessions() as db:
            remaining_client = await db.scalar(
                select(McpOAuthClient).where(McpOAuthClient.client_id == abandoned_id)
            )
            remaining_codes = list(await db.scalars(select(McpOAuthCode)))
        assert remaining_client is None
        assert remaining_codes == []
    finally:
        await engine.dispose()

    preview = await member.get(
        f"/api/oauth/clients/{client_id}", params={"redirect_uri": REDIRECT_URI}
    )
    assert preview.status_code == 200, preview.text
    reapproved = await member.post("/api/oauth/authorize", json=consent)
    assert reapproved.status_code == 200, reapproved.text
    code = parse_qs(urlsplit(reapproved.json()["redirect_to"]).query)["code"][0]
    token = await client.post("/api/oauth/token", data={**exchange, "code": code})
    assert token.status_code == 200, token.text
