from datetime import datetime, timedelta
from uuid import uuid4

from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.app import create_app
from speis.auth.sessions import SESSION_COOKIE, SESSION_REFRESH_AFTER
from speis.config import Settings
from tests.conftest import PUBLIC_URL, FakeGoogle, FakePush, MakeUser, main_household, sign_in
from tests.stock_helpers import MILK, Home, command


async def test_unauthenticated_delete_me_returns_401(client: AsyncTestClient) -> None:
    response = await client.delete("/api/me", headers={"origin": PUBLIC_URL})
    assert response.status_code == 401


async def test_solo_account_deletion_removes_all_data_and_clears_refreshed_cookie(
    make_user: MakeUser,
    settings: Settings,
    fake_google: FakeGoogle,
    pushes: FakePush,
) -> None:
    anna = await make_user("Anna")
    me = (await anna.get("/api/me")).json()
    user_id = me["id"]
    home = await Home.of(anna)
    household_id = home.id

    # Second device session for the same user.
    async with AsyncTestClient(app=create_app(settings, push=pushes), base_url=PUBLIC_URL) as phone:
        phone.follow_redirects = False
        phone.headers["origin"] = PUBLIC_URL
        login = await sign_in(
            phone, fake_google, sub="sub-anna", email="anna@example.com", name="Anna"
        )
        assert login.status_code == 302
        assert (await phone.get("/api/me")).status_code == 200

        # Populate user- and household-owned records.
        push_resp = await anna.put(
            "/api/me/push-subscriptions",
            json={
                "endpoint": "https://push.example.test/anna",
                "keys": {"p256dh": "key-p256dh", "auth": "key-auth"},
            },
        )
        assert push_resp.status_code == 204
        invite_resp = await anna.post(f"/api/households/{household_id}/invites")
        assert invite_resp.status_code == 201
        token_resp = await anna.post(
            f"/api/households/{household_id}/mcp-tokens", json={"name": "Assistant"}
        )
        assert token_resp.status_code == 201
        mailbox_resp = await anna.post(
            f"/api/households/{household_id}/receipt-mailboxes",
            json={"address": "anna-alt@example.com"},
        )
        assert mailbox_resp.status_code == 200
        await home.send(
            home.add(),
            command(
                "save_recipe",
                recipe_id=str(uuid4()),
                name="Pfannkuchen",
                servings=2,
                steps="Mischen und backen",
                ingredients=[{"food_id": MILK, "amount": "200ml", "staple": False}],
            ),
        )

        # Age sessions past SESSION_REFRESH_AFTER so require_session triggers a refresh.
        old_time = datetime.now().astimezone() - SESSION_REFRESH_AFTER - timedelta(hours=2)
        engine = create_async_engine(settings.database_url)
        try:
            async with engine.begin() as conn:
                await conn.execute(
                    text("update sessions set last_seen_at = :old where user_id = :uid"),
                    {"old": old_time, "uid": user_id},
                )

            deleted = await anna.delete("/api/me")
            assert deleted.status_code == 204

            # Only the cleared cookie is sent; no refreshed session cookie overrides it.
            session_cookies = [
                header
                for header in deleted.headers.get_list("set-cookie")
                if header.startswith(f"{SESSION_COOKIE}=")
            ]
            assert len(session_cookies) == 1
            assert "Max-Age=0" in session_cookies[0]

            assert (await anna.get("/api/me")).status_code == 401
            assert (await phone.get("/api/me")).status_code == 401

            async with engine.connect() as conn:
                for table in (
                    "users",
                    "households",
                    "sessions",
                    "push_subscriptions",
                    "invites",
                    "locations",
                    "lots",
                    "recipes",
                    "mcp_tokens",
                    "mcp_token_households",
                    "receipt_mailboxes",
                ):
                    count = await conn.scalar(text(f"select count(*) from {table}"))
                    assert count == 0, f"expected {table} to be empty, found {count}"
        finally:
            await engine.dispose()


async def test_resigning_in_after_deletion_creates_fresh_user_and_household(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    client.headers["origin"] = PUBLIC_URL
    await sign_in(client, fake_google, sub="sub-rejoin", email="rejoin@example.com", name="Rejoin")
    first = (await client.get("/api/me")).json()

    deleted = await client.delete("/api/me")
    assert deleted.status_code == 204
    assert (await client.get("/api/me")).status_code == 401

    await sign_in(client, fake_google, sub="sub-rejoin", email="rejoin@example.com", name="Rejoin")
    second = (await client.get("/api/me")).json()

    assert second["id"] != first["id"]
    assert second["main_household_id"] != first["main_household_id"]
    assert len(second["households"]) == 1


async def test_deleting_member_or_coowner_keeps_shared_household_and_purges_confirmations(
    make_user: MakeUser, settings: Settings
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    shared = await Home.of(anna)
    ben_solo_id = await main_household(ben)

    code = (await anna.post(f"/api/households/{shared.id}/invites")).json()["code"]
    assert (await ben.post(f"/api/invites/{code}/accept")).status_code == 201

    # Ben adds a lot/event to the shared household.
    ben_shared = Home(ben, shared.id, shared.fridge, shared.freezer, shared.pantry)
    await ben_shared.send(ben_shared.add())

    # Insert a forwarding confirmation for Ben's email on the shared household.
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "insert into forwarding_confirmations"
                    " (id, household_id, service, requester, destination, link)"
                    " values (:id, :hid, 'gmail', 'ben@example.com', 'addr@bon.speis.test', 'https://example.test/confirm')"
                ),
                {"id": uuid4(), "hid": shared.id},
            )

        deleted = await ben.delete("/api/me")
        assert deleted.status_code == 204
        assert (await ben.get("/api/me")).status_code == 401

        # Shared household and its lots/events survive, with Ben's user refs set to NULL.
        detail = (await anna.get(f"/api/households/{shared.id}")).json()
        assert [m["display_name"] for m in detail["members"]] == ["Anna"]
        lots = await shared.lots()
        assert len(lots) == 1
        assert lots[0]["added_by"] is None

        async with engine.connect() as conn:
            solo_exists = await conn.scalar(
                text("select count(*) from households where id = :id"), {"id": ben_solo_id}
            )
            assert solo_exists == 0
            confirmations = await conn.scalar(
                text("select count(*) from forwarding_confirmations where household_id = :id"),
                {"id": shared.id},
            )
            assert confirmations == 0
            event_user_ids = list(
                await conn.scalars(
                    text("select user_id from events where household_id = :id"), {"id": shared.id}
                )
            )
            assert event_user_ids == [None]
    finally:
        await engine.dispose()


async def test_sole_owner_in_two_person_household_promotes_remaining_member_on_delete(
    make_user: MakeUser,
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    shared = await Home.of(anna)
    await shared.send(shared.add())

    code = (await anna.post(f"/api/households/{shared.id}/invites")).json()["code"]
    assert (await ben.post(f"/api/invites/{code}/accept")).status_code == 201

    anna_me = (await anna.get("/api/me")).json()
    assert anna_me["households"][0]["owner_count"] == 1
    assert anna_me["households"][0]["member_count"] == 2

    deleted = await anna.delete("/api/me")
    assert deleted.status_code == 204
    assert (await anna.get("/api/me")).status_code == 401

    # Ben is promoted to owner and the household with its stock survives.
    ben_detail = (await ben.get(f"/api/households/{shared.id}")).json()
    assert [(m["display_name"], m["role"]) for m in ben_detail["members"]] == [("Ben", "owner")]
    assert ben_detail["role"] == "owner"
    ben_shared = Home(ben, shared.id, shared.fridge, shared.freezer, shared.pantry)
    lots = await ben_shared.lots()
    assert len(lots) == 1
    assert lots[0]["added_by"] is None


async def test_sole_owner_in_three_person_household_promotes_earliest_joined_member(
    make_user: MakeUser,
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    shared_id = await main_household(anna)

    code = (await anna.post(f"/api/households/{shared_id}/invites")).json()["code"]
    assert (await ben.post(f"/api/invites/{code}/accept")).status_code == 201
    assert (await carol.post(f"/api/invites/{code}/accept")).status_code == 201

    deleted = await anna.delete("/api/me")
    assert deleted.status_code == 204
    assert (await anna.get("/api/me")).status_code == 401

    ben_detail = (await ben.get(f"/api/households/{shared_id}")).json()
    assert [(m["display_name"], m["role"]) for m in ben_detail["members"]] == [
        ("Ben", "owner"),
        ("Carol", "member"),
    ]
    assert ben_detail["role"] == "owner"
    carol_detail = (await carol.get(f"/api/households/{shared_id}")).json()
    assert carol_detail["role"] == "member"
