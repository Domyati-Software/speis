"""The migration that lets one MCP connection reach several households."""

import asyncio

from alembic import command
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

from speis.auth.sessions import hash_token
from speis.config import Settings
from tests.conftest import MakeUser
from tests.mcp_helpers import call_tool, mcp_rpc, pkce_challenge
from tests.stock_helpers import Home, join
from tests.test_migrations import alembic_config


async def test_mcp_tokens_keep_their_household_across_the_upgrade(
    make_user: MakeUser, settings: Settings
) -> None:
    """Existing rows, tokens the previous version still issues meanwhile, and the way back."""
    config = alembic_config(settings)
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await Home.of(mara)
    bens = await Home.of(ben)
    lake = await join(bens, mara)
    mara_id = (await mara.get("/api/me")).json()["id"]
    client_id = (
        await mara.post(
            "/api/oauth/register",
            json={"client_name": "Claude", "redirect_uris": ["https://assistant.example/cb"]},
        )
    ).json()["client_id"]
    verifier = "speis-pkce-verifier-with-sufficient-entropy-0123456789"

    async def issue_as_before(connection: AsyncConnection, name: str, *, revoked: bool) -> None:
        """What the previous version writes for a new token."""
        await connection.execute(
            text(
                "insert into mcp_tokens"
                " (id, household_id, created_by, name, token_hash, token_prefix, revoked_at)"
                " values (gen_random_uuid(), :household, :user, :name, :hash, 'speis_mcp_old',"
                " case when :revoked then now() end)"
            ),
            {
                "household": lake.id,
                "user": mara_id,
                "name": name,
                "hash": hash_token(f"speis_mcp_{name}"),
                "revoked": revoked,
            },
        )

    async def code_as_before(connection: AsyncConnection, code: str) -> None:
        await connection.execute(
            text(
                "insert into mcp_oauth_codes (code_hash, client_id, user_id, household_id,"
                " redirect_uri, code_challenge, expires_at) values (:hash, :client, :user,"
                " :household, 'https://assistant.example/cb', :challenge,"
                " now() + interval '10 minutes')"
            ),
            {
                "hash": hash_token(code),
                "client": client_id,
                "user": mara_id,
                "household": lake.id,
                "challenge": pkce_challenge(verifier),
            },
        )

    async def households_of(token: str) -> list[str]:
        result = await call_tool(mara, token, "list_households")
        return [h["id"] for h in result["structuredContent"]["households"]]

    await asyncio.to_thread(command.downgrade, config, "a37ed615b802")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await issue_as_before(connection, "before", revoked=False)
        await issue_as_before(connection, "revoked", revoked=True)
        await code_as_before(connection, "code-before")
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.begin() as connection:
        await issue_as_before(connection, "meanwhile", revoked=False)
        await code_as_before(connection, "code-meanwhile")

    assert await households_of("speis_mcp_before") == [lake.id]
    assert await households_of("speis_mcp_meanwhile") == [lake.id]
    ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    assert (await mcp_rpc(mara, "speis_mcp_revoked", ping)).status_code == 401
    for code in ("code-before", "code-meanwhile"):
        exchanged = await mara.post(
            "/api/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "client_id": client_id,
                "redirect_uri": "https://assistant.example/cb",
                "code_verifier": verifier,
            },
        )
        assert exchanged.status_code == 200, exchanged.text
        assert await households_of(exchanged.json()["access_token"]) == [lake.id]

    # Two more connections, whose first household the member then loses.
    for name, chosen in (("Both", [lake.id, city.id]), ("Lake only", [lake.id])):
        created = await mara.post(
            f"/api/households/{lake.id}/mcp-tokens", json={"name": name, "household_ids": chosen}
        )
        assert created.status_code == 201, created.text
    removed = await ben.delete(f"/api/households/{lake.id}/members/{mara_id}")
    assert removed.status_code == 204
    await asyncio.to_thread(command.downgrade, config, "a37ed615b802")
    async with engine.connect() as connection:
        kept = await connection.execute(text("select name, household_id::text from mcp_tokens"))
        assert [tuple(row) for row in kept] == [("Both", city.id)]
    await asyncio.to_thread(command.upgrade, config, "head")
    await engine.dispose()
