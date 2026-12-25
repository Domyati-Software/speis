import base64
import hashlib
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from tests.conftest import PUBLIC_URL, FakeGoogle, google_claims, sign_in, start_sign_in

SESSION_COOKIE = "__Host-speis_session"
SIGN_IN_FAILED = "/login?error=sign_in_failed"


def set_cookies(response) -> dict[str, str]:
    return {header.split("=", 1)[0]: header for header in response.headers.get_list("set-cookie")}


async def test_me_without_a_session_is_unauthorized(client: AsyncTestClient) -> None:
    response = await client.get("/api/me")

    assert response.status_code == 401


async def test_me_with_an_unknown_session_is_unauthorized(client: AsyncTestClient) -> None:
    client.cookies.set(SESSION_COOKIE, "not-a-session")

    response = await client.get("/api/me")

    assert response.status_code == 401


async def test_sign_in_creates_a_user_and_a_session(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    response = await sign_in(client, fake_google, next_path="/scanner-test")

    assert response.status_code == 302
    assert response.headers["location"] == "/scanner-test"
    cookie = set_cookies(response)[SESSION_COOKIE].lower()
    for attribute in ("httponly", "secure", "samesite=lax", "path=/", "max-age=15552000"):
        assert attribute in cookie
    me = await client.get("/api/me")
    assert me.status_code == 200
    body = me.json()
    assert {key: body[key] for key in ("email", "display_name", "avatar_url", "locale")} == {
        "email": "anna@example.com",
        "display_name": "Anna Beispiel",
        "avatar_url": "https://lh3.googleusercontent.com/anna",
        "locale": "de",
    }


@pytest.mark.parametrize(
    ("next_path", "target"),
    [
        pytest.param("/", "/open/home", id="homepage"),
        pytest.param("/en", "/open/home", id="english homepage"),
        pytest.param("/?x=1", "/open/home", id="homepage with a query"),
        pytest.param("/#top", "/open/home", id="homepage with a fragment"),
        pytest.param("/en/impressum", "/en/impressum", id="another public page"),
    ],
)
async def test_sign_in_from_the_homepage_opens_the_household_not_the_homepage(
    client: AsyncTestClient, fake_google: FakeGoogle, next_path: str, target: str
) -> None:
    response = await sign_in(client, fake_google, next_path=next_path)

    assert response.headers["location"] == target


async def test_signing_in_again_updates_the_same_user_and_keeps_the_household(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    await sign_in(client, fake_google)
    first = (await client.get("/api/me")).json()

    await sign_in(client, fake_google, name="Anna B.")
    second = (await client.get("/api/me")).json()

    assert second["id"] == first["id"]
    assert second["display_name"] == "Anna B."
    assert second["main_household_id"] == first["main_household_id"]
    assert len(second["households"]) == 1


async def test_new_user_gets_the_browser_language(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    client.headers["accept-language"] = "en-US,en;q=0.9,de;q=0.8"

    await sign_in(client, fake_google)

    assert (await client.get("/api/me")).json()["locale"] == "en"


async def test_selected_language_only_applies_to_new_accounts(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    client.headers["accept-language"] = "de"
    for locale in ("en", "de"):
        await sign_in(client, fake_google, locale=locale)
        me = (await client.get("/api/me")).json()
        assert me["locale"] == "en"
        assert me["households"][0]["name"] == "Home"


async def test_token_request_carries_the_pkce_verifier(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    authorization = await start_sign_in(client)
    fake_google.returns_id_token(google_claims(authorization["nonce"]))

    await client.get(
        "/api/auth/google/callback", params={"code": "auth-code", "state": authorization["state"]}
    )

    form = parse_qs(fake_google.token_endpoint.calls.last.request.content.decode())
    verifier = form["code_verifier"][0]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=")
    assert authorization["code_challenge"] == challenge.decode()
    assert authorization["code_challenge_method"] == "S256"
    assert form["code"] == ["auth-code"]
    assert form["redirect_uri"] == [f"{PUBLIC_URL}/api/auth/google/callback"]


async def test_callback_with_a_wrong_state_is_rejected(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    authorization = await start_sign_in(client)
    fake_google.returns_id_token(google_claims(authorization["nonce"]))

    response = await client.get(
        "/api/auth/google/callback", params={"code": "auth-code", "state": "forged"}
    )

    assert response.status_code == 302
    assert response.headers["location"] == SIGN_IN_FAILED
    assert SESSION_COOKIE not in set_cookies(response)
    assert not fake_google.token_endpoint.called
    assert (await client.get("/api/me")).status_code == 401


async def test_callback_without_the_flow_cookie_is_rejected(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    authorization = await start_sign_in(client)
    client.cookies.clear()

    response = await client.get(
        "/api/auth/google/callback", params={"code": "auth-code", "state": authorization["state"]}
    )

    assert response.headers["location"] == SIGN_IN_FAILED
    assert not fake_google.token_endpoint.called


@pytest.mark.parametrize(
    "bad_claims",
    [
        pytest.param({"nonce": "replayed-nonce"}, id="nonce"),
        pytest.param({"email_verified": False}, id="unverified-email"),
        pytest.param({"aud": "another-client"}, id="audience"),
        pytest.param({"iss": "https://evil.example"}, id="issuer"),
        pytest.param({"exp": 1_000_000_000}, id="expired"),
    ],
)
async def test_callback_rejects_an_invalid_id_token(
    client: AsyncTestClient, fake_google: FakeGoogle, bad_claims: dict[str, Any]
) -> None:
    response = await sign_in(client, fake_google, **bad_claims)

    assert response.status_code == 302
    assert response.headers["location"] == SIGN_IN_FAILED
    assert SESSION_COOKIE not in set_cookies(response)
    assert (await client.get("/api/me")).status_code == 401


@pytest.mark.parametrize(
    "next_path",
    [
        "https://evil.example/",
        "//evil.example",
        "/\\evil.example",
        "/\t/evil.example",
        "javascript:alert(1)",
        "scanner-test",
    ],
)
async def test_start_rejects_a_next_that_leaves_the_site(
    client: AsyncTestClient, next_path: str
) -> None:
    response = await client.get("/api/auth/google/start", params={"next": next_path})

    assert response.status_code == 400
    assert "location" not in response.headers


async def test_start_redirects_to_google(client: AsyncTestClient) -> None:
    response = await client.get("/api/auth/google/start", params={"next": "/h/1?tab=stock"})

    location = urlsplit(response.headers["location"])
    query = parse_qs(location.query)
    assert response.status_code == 302
    assert f"{location.scheme}://{location.netloc}{location.path}" == (
        "https://accounts.google.com/o/oauth2/v2/auth"
    )
    assert query["client_id"] == ["test-client-id"]
    assert query["scope"] == ["openid email profile"]


async def test_logout_ends_the_session(client: AsyncTestClient, fake_google: FakeGoogle) -> None:
    await sign_in(client, fake_google)
    session_token = client.cookies[SESSION_COOKIE]

    response = await client.post("/api/auth/logout", headers={"origin": PUBLIC_URL})

    assert response.status_code == 204
    assert "max-age=0" in set_cookies(response)[SESSION_COOKIE].lower()
    client.cookies.set(SESSION_COOKIE, session_token)
    assert (await client.get("/api/me")).status_code == 401


@pytest.mark.parametrize("origin", ["https://evil.example", None])
async def test_cross_origin_post_is_blocked(
    client: AsyncTestClient, fake_google: FakeGoogle, origin: str | None
) -> None:
    await sign_in(client, fake_google)
    headers = {"origin": origin} if origin else {}

    response = await client.post("/api/auth/logout", headers=headers)

    assert response.status_code == 403
    assert (await client.get("/api/me")).status_code == 200


async def age_sessions(settings: Settings, days: int) -> None:
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "update sessions set created_at = created_at - make_interval(days => :days),"
                " last_seen_at = last_seen_at - make_interval(days => :days),"
                " expires_at = expires_at - make_interval(days => :days)"
            ),
            {"days": days},
        )
    await engine.dispose()


async def test_using_a_session_extends_it(
    client: AsyncTestClient, fake_google: FakeGoogle, settings: Settings
) -> None:
    await sign_in(client, fake_google)
    await age_sessions(settings, 179)

    response = await client.get("/api/me")

    assert response.status_code == 200
    assert "max-age=15552000" in set_cookies(response)[SESSION_COOKIE].lower()
    await age_sessions(settings, 30)
    assert (await client.get("/api/me")).status_code == 200


async def test_an_expired_session_is_unauthorized(
    client: AsyncTestClient, fake_google: FakeGoogle, settings: Settings
) -> None:
    await sign_in(client, fake_google)
    await age_sessions(settings, 181)

    assert (await client.get("/api/me")).status_code == 401
