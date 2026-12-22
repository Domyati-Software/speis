import base64
from collections.abc import Mapping
from dataclasses import dataclass
from io import BytesIO
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import msgspec
import pytest
from litestar.testing import AsyncTestClient
from PIL import Image

from speis.analytics.client import PostHogAnalytics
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


def test_posthog_analytics_swallows_capture_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_sdk = MagicMock()
    fake_sdk.capture.side_effect = RuntimeError("boom")
    monkeypatch.setattr("speis.analytics.client.posthog.Posthog", lambda *a, **kw: fake_sdk)

    client = PostHogAnalytics("phc_key", "https://eu.i.posthog.com")
    client.capture("user-1", "test_event", {"k": "v"})
    client.shutdown()
    fake_sdk.shutdown.assert_called_once()


async def test_analytics_config_requires_session(settings: Settings) -> None:
    enabled = msgspec.structs.replace(settings, posthog_api_key="phc_live_key")
    async with AsyncTestClient(
        app=create_app(enabled, analytics=FakeAnalytics()), base_url=PUBLIC_URL
    ) as client:
        config_resp = await client.get("/api/analytics/config")
        assert config_resp.status_code == 401


async def test_analytics_config_disabled_and_enabled(
    settings: Settings, fake_google: FakeGoogle
) -> None:
    async with AsyncTestClient(app=create_app(settings), base_url=PUBLIC_URL) as client:
        client.follow_redirects = False
        assert (await sign_in(client, fake_google)).status_code == 302
        response = await client.get("/api/analytics/config")
        assert response.status_code == 200
        assert response.json() == {"enabled": False, "api_key": None, "api_host": None}

    enabled_settings = msgspec.structs.replace(
        settings,
        posthog_api_key="phc_live_key",
        posthog_host="https://intelligence.speis.jsorial.com",
    )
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
            "api_host": "https://intelligence.speis.jsorial.com",
        }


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
            anna_id,
            "user_signed_in",
            {"provider": "google", "$set": {"email": "anna@example.com"}},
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
        assert recorder.events[-1] == RecordedEvent(
            dev_id,
            "user_signed_in",
            {
                "provider": "dev",
                "$set": {"email": "dev-user@dev.localhost", "$internal_or_test_user": True},
            },
        )

    # Confirm no receipt or pantry contents leaked into any recorded event properties.
    for event in recorder.events:
        props_text = str(event.properties)
        assert "BANANE" not in props_text
        assert "Weekend Cabin" not in props_text
