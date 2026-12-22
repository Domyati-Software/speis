import base64
from collections.abc import Mapping
from dataclasses import dataclass
from io import BytesIO
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import msgspec
import pytest
import respx
from litestar.exceptions import ValidationException
from litestar.testing import AsyncTestClient
from PIL import Image

from speis.analytics.client import PostHogAnalytics
from speis.analytics.routes import upstream_url
from speis.app import create_app
from speis.config import ConfigError, Settings, load_settings
from speis.receipts import routes as receipt_routes
from tests.conftest import PUBLIC_URL, FakeGoogle, sign_in
from tests.stock_helpers import receipt_pdf

SAMPLE_RECEIPT = """
  REWE Markt GmbH
    EUR
BANANE                            1,23 B
BIO VOLLMILCH                     1,19 B
----------------------------------------
SUMME                   EUR       2,42
"""


@dataclass
class RecordedEvent:
    distinct_id: str
    event: str
    properties: dict[str, Any] | None


class FakeAnalytics:
    def __init__(self) -> None:
        self.events: list[RecordedEvent] = []
        self.shutdown_called = False

    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        self.events.append(
            RecordedEvent(distinct_id, event, dict(properties) if properties else None)
        )

    def shutdown(self) -> None:
        self.shutdown_called = True


def _base_env() -> dict[str, str]:
    return {
        "DATABASE_URL": "postgresql+asyncpg://speis:speis@localhost:54329/speis",
        "PUBLIC_URL": PUBLIC_URL,
        "GOOGLE_CLIENT_ID": "test-client-id",
        "GOOGLE_CLIENT_SECRET": "test-client-secret",
        "COOKIE_SECRET": base64.b64encode(b"test-cookie-secret-with-32-bytes").decode(),
    }


def _tiny_jpeg() -> bytes:
    buf = BytesIO()
    Image.new("RGB", (10, 10), color="white").save(buf, format="JPEG")
    return buf.getvalue()


def test_settings_analytics_defaults_and_validation() -> None:
    disabled = load_settings(_base_env())
    assert not disabled.analytics_on
    assert disabled.posthog_api_key is None
    assert disabled.posthog_host == "https://eu.i.posthog.com"

    enabled = load_settings(
        {
            **_base_env(),
            "POSTHOG_API_KEY": "phc_test_key",
            "POSTHOG_HOST": "https://analytics.example.com",
        }
    )
    assert enabled.analytics_on
    assert enabled.posthog_api_key == "phc_test_key"
    assert enabled.posthog_host == "https://analytics.example.com"

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_API_KEY": ""})

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_HOST": "http://eu.i.posthog.com"})

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_HOST": "https://eu.i.posthog.com/"})


@pytest.mark.parametrize(
    ("host", "path", "query", "expected"),
    [
        (
            "https://eu.i.posthog.com",
            "static/array.js",
            "v=1",
            "https://eu-assets.i.posthog.com/static/array.js?v=1",
        ),
        (
            "https://eu.i.posthog.com",
            "/static",
            "",
            "https://eu-assets.i.posthog.com/static",
        ),
        (
            "https://us.i.posthog.com",
            "static/array.js",
            "",
            "https://us-assets.i.posthog.com/static/array.js",
        ),
        (
            "https://eu.i.posthog.com",
            "e/",
            "ip=1&ver=1.0",
            "https://eu.i.posthog.com/e/?ip=1&ver=1.0",
        ),
        (
            "https://us.i.posthog.com",
            "decide/",
            "v=3",
            "https://us.i.posthog.com/decide/?v=3",
        ),
        (
            "https://analytics.example.com",
            "static/array.js",
            "",
            "https://analytics.example.com/static/array.js",
        ),
    ],
)
def test_upstream_url(host: str, path: str, query: str, expected: str) -> None:
    assert upstream_url(host, path, query) == expected


@pytest.mark.parametrize("bad_path", ["", "/", "../secret", "static/../secret", "a/b/.."])
def test_upstream_url_rejects_invalid_paths(bad_path: str) -> None:
    with pytest.raises(ValidationException):
        upstream_url("https://eu.i.posthog.com", bad_path, "")


def test_posthog_analytics_swallows_capture_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_sdk = MagicMock()
    fake_sdk.capture.side_effect = RuntimeError("boom")
    monkeypatch.setattr("speis.analytics.client.posthog.Posthog", lambda *a, **kw: fake_sdk)

    client = PostHogAnalytics("phc_key", "https://eu.i.posthog.com")
    client.capture("user-1", "test_event", {"k": "v"})
    client.shutdown()
    fake_sdk.shutdown.assert_called_once()


async def test_analytics_endpoints_require_session(settings: Settings) -> None:
    enabled = msgspec.structs.replace(settings, posthog_api_key="phc_live_key")
    async with AsyncTestClient(
        app=create_app(enabled, analytics=FakeAnalytics()), base_url=PUBLIC_URL
    ) as client:
        config_resp = await client.get("/api/analytics/config")
        assert config_resp.status_code == 401
        proxy_resp = await client.get("/api/t/static/array.js")
        assert proxy_resp.status_code == 401


async def test_analytics_config_disabled_and_enabled(
    settings: Settings, fake_google: FakeGoogle
) -> None:
    async with AsyncTestClient(app=create_app(settings), base_url=PUBLIC_URL) as client:
        client.follow_redirects = False
        assert (await sign_in(client, fake_google)).status_code == 302
        response = await client.get("/api/analytics/config")
        assert response.status_code == 200
        assert response.json() == {"enabled": False, "api_key": None, "api_host": "/api/t"}

    enabled_settings = msgspec.structs.replace(settings, posthog_api_key="phc_live_key")
    async with AsyncTestClient(
        app=create_app(enabled_settings, analytics=FakeAnalytics()), base_url=PUBLIC_URL
    ) as client:
        client.follow_redirects = False
        assert (await sign_in(client, fake_google)).status_code == 302
        response = await client.get("/api/analytics/config")
        assert response.status_code == 200
        assert response.json() == {
            "enabled": True,
            "api_key": "phc_live_key",
            "api_host": "/api/t",
        }


async def test_proxy_returns_404_when_disabled(settings: Settings, fake_google: FakeGoogle) -> None:
    async with AsyncTestClient(app=create_app(settings), base_url=PUBLIC_URL) as client:
        client.follow_redirects = False
        assert (await sign_in(client, fake_google)).status_code == 302
        response = await client.get("/api/t/static/array.js")
        assert response.status_code == 404


async def test_proxy_forwards_get_post_strips_headers_and_checks_origin(
    settings: Settings, fake_google: FakeGoogle, respx_mock: respx.Router
) -> None:
    enabled = msgspec.structs.replace(settings, posthog_api_key="phc_live_key")
    get_route = respx_mock.get("https://eu-assets.i.posthog.com/static/array.js?v=1").respond(
        status_code=200,
        content=b"console.log('ph');",
        headers={
            "content-type": "application/javascript; charset=utf-8",
            "cache-control": "public, max-age=3600",
        },
    )
    post_route = respx_mock.post("https://eu.i.posthog.com/e?ip=1").respond(
        status_code=200,
        json={"status": 1},
    )
    respx_mock.get("https://eu.i.posthog.com/down").mock(
        side_effect=httpx.ConnectError("upstream down")
    )

    async with AsyncTestClient(
        app=create_app(enabled, analytics=FakeAnalytics()), base_url=PUBLIC_URL
    ) as client:
        client.follow_redirects = False
        assert (await sign_in(client, fake_google)).status_code == 302

        get_resp = await client.get(
            "/api/t/static/array.js?v=1",
            headers={
                "authorization": "Bearer topsecret",
                "referer": "https://speis.test/pantry",
                "accept": "*/*",
            },
        )
        assert get_resp.status_code == 200
        assert get_resp.content == b"console.log('ph');"
        assert get_resp.headers["cache-control"] == "public, max-age=3600"
        assert get_route.called
        sent_get_headers = get_route.calls.last.request.headers
        assert "cookie" not in sent_get_headers
        assert "authorization" not in sent_get_headers
        assert "referer" not in sent_get_headers
        assert "origin" not in sent_get_headers

        post_resp = await client.post(
            "/api/t/e/?ip=1",
            content=b'{"event":"$pageview"}',
            headers={
                "origin": PUBLIC_URL,
                "content-type": "application/json",
                "authorization": "Bearer topsecret",
                "referer": "https://speis.test/pantry",
            },
        )
        assert post_resp.status_code == 200
        assert post_resp.json() == {"status": 1}
        assert post_route.called
        sent_post = post_route.calls.last.request
        assert sent_post.content == b'{"event":"$pageview"}'
        assert sent_post.headers["content-type"] == "application/json"
        assert "cookie" not in sent_post.headers
        assert "authorization" not in sent_post.headers
        assert "origin" not in sent_post.headers
        assert "referer" not in sent_post.headers

        cross_origin = await client.post(
            "/api/t/e/?ip=1",
            content=b"{}",
            headers={"origin": "https://evil.example"},
        )
        assert cross_origin.status_code == 403

        down_resp = await client.get("/api/t/down")
        assert down_resp.status_code == 502
        assert down_resp.json() == {"detail": "Analytics upstream unavailable"}


async def test_server_side_events(
    settings: Settings,
    fake_google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = FakeAnalytics()
    monkeypatch.setattr(
        receipt_routes,
        "_read_photo_receipt",
        AsyncMock(return_value=(receipt_routes.read_text(SAMPLE_RECEIPT, "photo"), None)),
    )

    app = create_app(settings, analytics=recorder)
    async with AsyncTestClient(app=app, base_url=PUBLIC_URL) as anna:
        anna.follow_redirects = False
        anna.headers["origin"] = PUBLIC_URL

        resp = await sign_in(
            anna, fake_google, sub="sub-anna", email="anna@example.com", name="Anna"
        )
        assert resp.status_code == 302
        anna_me = (await anna.get("/api/me")).json()
        anna_id = anna_me["id"]

        assert recorder.events[-1] == RecordedEvent(
            anna_id, "user_signed_in", {"provider": "google"}
        )

        created = await anna.post("/api/households", json={"name": "Weekend Cabin"})
        assert created.status_code == 201
        cabin_id = created.json()["id"]
        assert recorder.events[-1] == RecordedEvent(
            anna_id, "household_created", {"household_id": cabin_id}
        )

        invite = await anna.post(f"/api/households/{cabin_id}/invites")
        assert invite.status_code == 201
        code = invite.json()["code"]

        pdf_resp = await anna.post(
            f"/api/households/{cabin_id}/receipts",
            files={"file": ("ebon.pdf", receipt_pdf(SAMPLE_RECEIPT), "application/pdf")},
        )
        assert pdf_resp.status_code == 200
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "receipt_imported",
            {"kind": "pdf", "store": "rewe", "item_count": 2},
        )

        photo_resp = await anna.post(
            f"/api/households/{cabin_id}/receipts/photo",
            files=[("file", ("bon.jpg", _tiny_jpeg(), "image/jpeg"))],
        )
        assert photo_resp.status_code == 200
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "receipt_imported",
            {"kind": "photo", "store": "rewe", "item_count": 2},
        )

    async with AsyncTestClient(
        app=create_app(settings, analytics=recorder), base_url=PUBLIC_URL
    ) as ben:
        ben.follow_redirects = False
        ben.headers["origin"] = PUBLIC_URL
        resp = await sign_in(ben, fake_google, sub="sub-ben", email="ben@example.com", name="Ben")
        assert resp.status_code == 302
        ben_id = (await ben.get("/api/me")).json()["id"]

        accepted = await ben.post(f"/api/invites/{code}/accept")
        assert accepted.status_code == 201
        assert recorder.events[-1] == RecordedEvent(
            ben_id, "invite_accepted", {"household_id": cabin_id}
        )

    dev_settings = msgspec.structs.replace(
        settings, public_url="https://localhost:5173", dev_login=True
    )
    async with AsyncTestClient(
        app=create_app(dev_settings, analytics=recorder), base_url="https://localhost:5173"
    ) as dev_client:
        dev_client.headers["origin"] = "https://localhost:5173"
        dev_resp = await dev_client.post("/api/auth/dev-login", json={"name": "Dev User"})
        assert dev_resp.status_code == 204
        dev_id = (await dev_client.get("/api/me")).json()["id"]
        assert recorder.events[-1] == RecordedEvent(dev_id, "user_signed_in", {"provider": "dev"})

    # Confirm no PII leaked into any recorded event properties.
    for event in recorder.events:
        props_text = str(event.properties)
        assert "anna@example.com" not in props_text
        assert "ben@example.com" not in props_text
        assert "BANANE" not in props_text
        assert "Weekend Cabin" not in props_text
