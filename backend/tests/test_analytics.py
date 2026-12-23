import base64
from collections.abc import Mapping
from dataclasses import dataclass
from email.message import EmailMessage
from io import BytesIO
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import msgspec
import pytest
from litestar import Litestar, Request, get
from litestar.middleware import DefineMiddleware
from litestar.status_codes import HTTP_500_INTERNAL_SERVER_ERROR
from litestar.testing import AsyncTestClient
from PIL import Image
from posthog import contexts
from posthog.integrations.asgi import PosthogASGIMiddleware

from speis.analytics.client import PostHogAnalytics
from speis.app import create_app
from speis.barcodes import routes as barcode_routes
from speis.config import ConfigError, Settings, load_settings
from speis.logs import log_server_error
from speis.receipts import routes as receipt_routes
from tests.conftest import EMAIL_INGEST_SECRET, PUBLIC_URL, FakeGoogle, sign_in
from tests.stock_helpers import MILK, Home, command, receipt_pdf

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


@dataclass
class RecordedException:
    exc_type: str
    distinct_id: str | None
    properties: dict[str, Any] | None


class FakeAnalytics:
    def __init__(self) -> None:
        self.events: list[RecordedEvent] = []
        self.exceptions: list[RecordedException] = []
        self.closed = False

    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        self.events.append(
            RecordedEvent(distinct_id, event, dict(properties) if properties else None)
        )

    def capture_exception(
        self,
        exc: BaseException,
        *,
        distinct_id: str | None = None,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        self.exceptions.append(
            RecordedException(
                type(exc).__name__,
                distinct_id,
                dict(properties) if properties else None,
            )
        )

    async def aclose(self) -> None:
        self.closed = True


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
    assert disabled.posthog_server_host is None
    assert disabled.posthog_ingest_host == "https://eu.i.posthog.com"

    blank = load_settings(
        {
            **_base_env(),
            "POSTHOG_API_KEY": "   ",
            "POSTHOG_HOST": "",
            "POSTHOG_SERVER_HOST": "  ",
        }
    )
    assert not blank.analytics_on
    assert blank.posthog_api_key is None
    assert blank.posthog_host == "https://eu.i.posthog.com"
    assert blank.posthog_server_host is None
    assert blank.posthog_ingest_host == "https://eu.i.posthog.com"

    proxied = load_settings(
        {
            **_base_env(),
            "POSTHOG_API_KEY": "phc_test_key",
            "POSTHOG_HOST": "https://intelligence.speis.jsorial.com",
        }
    )
    assert proxied.analytics_on
    assert proxied.posthog_api_key == "phc_test_key"
    assert proxied.posthog_host == "https://intelligence.speis.jsorial.com"
    assert proxied.posthog_ingest_host == "https://eu.i.posthog.com"

    us_cloud = load_settings(
        {
            **_base_env(),
            "POSTHOG_API_KEY": "phc_test_key",
            "POSTHOG_HOST": "https://us.i.posthog.com",
        }
    )
    assert us_cloud.posthog_ingest_host == "https://us.i.posthog.com"

    custom_server = load_settings(
        {
            **_base_env(),
            "POSTHOG_API_KEY": "phc_test_key",
            "POSTHOG_HOST": "https://intelligence.speis.jsorial.com",
            "POSTHOG_SERVER_HOST": "https://server-ingest.example.com",
        }
    )
    assert custom_server.posthog_ingest_host == "https://server-ingest.example.com"

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_HOST": "http://eu.i.posthog.com"})

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_HOST": "https://eu.i.posthog.com/"})

    with pytest.raises(ConfigError):
        load_settings({**_base_env(), "POSTHOG_SERVER_HOST": "http://eu.i.posthog.com"})


async def test_posthog_analytics_swallows_capture_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_sdk = MagicMock()
    fake_sdk.capture.side_effect = RuntimeError("boom")
    fake_sdk.capture_exception.side_effect = RuntimeError("boom")
    fake_sdk.shutdown = AsyncMock()
    monkeypatch.setattr("speis.analytics.client.posthog.AsyncPosthog", lambda *a, **kw: fake_sdk)

    client = PostHogAnalytics("phc_key", "https://eu.i.posthog.com")
    client.capture("user-1", "test_event", {"k": "v"})
    client.capture_exception(RuntimeError("crash"), distinct_id="user-1", properties={"r": "/x"})
    await client.aclose()
    fake_sdk.capture.assert_called_once_with(
        "test_event", distinct_id="user-1", properties={"k": "v"}
    )
    fake_sdk.capture_exception.assert_called_once()
    fake_sdk.shutdown.assert_awaited_once()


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


async def test_asgi_middleware_reads_posthog_session_header() -> None:
    seen: dict[str, str | None] = {}

    @get("/probe")
    async def probe() -> dict[str, str | None]:
        seen["session_id"] = contexts.get_context_session_id()
        return seen

    app = Litestar(
        route_handlers=[probe],
        middleware=[DefineMiddleware(PosthogASGIMiddleware, capture_exceptions=False)],
    )
    session_id = "01940000-0000-7000-8000-000000000001"
    async with AsyncTestClient(app=app, base_url=PUBLIC_URL) as client:
        resp = await client.get("/probe", headers={"X-POSTHOG-SESSION-ID": session_id})
        assert resp.status_code == 200
        assert resp.json() == {"session_id": session_id}


async def test_log_server_error_captures_unhandled_exception() -> None:
    recorder = FakeAnalytics()

    @get("/api/crash")
    async def crash(request: Request[Any, Any, Any]) -> str:
        request.scope["user"] = type("U", (), {"id": "user-123"})()
        raise RuntimeError("boom")

    app = Litestar(
        route_handlers=[crash],
        exception_handlers={HTTP_500_INTERNAL_SERVER_ERROR: log_server_error},
    )
    app.state.analytics = recorder
    async with AsyncTestClient(
        app=app, base_url=PUBLIC_URL, raise_server_exceptions=False
    ) as client:
        response = await client.get("/api/crash")
    assert response.status_code == 500
    assert recorder.exceptions == [
        RecordedException(
            "RuntimeError",
            "user-123",
            {"route": "/api/crash", "method": "GET"},
        )
    ]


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

        assert recorder.events[-2:] == [
            RecordedEvent(
                anna_id,
                "user_signed_up",
                {"provider": "google", "$set": {"email": "anna@example.com"}},
            ),
            RecordedEvent(
                anna_id,
                "user_signed_in",
                {"provider": "google", "is_new_user": True, "$set": {"email": "anna@example.com"}},
            ),
        ]

        # Repeat sign-in emits only user_signed_in with is_new_user=False.
        before_repeat_login = len(recorder.events)
        repeat_resp = await sign_in(
            anna, fake_google, sub="sub-anna", email="anna@example.com", name="Anna"
        )
        assert repeat_resp.status_code == 302
        assert recorder.events[before_repeat_login:] == [
            RecordedEvent(
                anna_id,
                "user_signed_in",
                {
                    "provider": "google",
                    "is_new_user": False,
                    "$set": {"email": "anna@example.com"},
                },
            )
        ]

        # First onboarding emits once; repeat update does not.
        first_onboard = await anna.put("/api/me", json={"onboarded": True})
        assert first_onboard.status_code == 200
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "onboarding_completed",
            {"household_id": anna_me["main_household_id"]},
        )
        before_repeat = len(recorder.events)
        repeat_onboard = await anna.put("/api/me", json={"onboarded": True})
        assert repeat_onboard.status_code == 200
        assert len(recorder.events) == before_repeat

        created = await anna.post("/api/households", json={"name": "Weekend Cabin"})
        assert created.status_code == 201
        cabin_id = created.json()["id"]
        assert recorder.events[-1] == RecordedEvent(
            anna_id, "household_created", {"household_id": cabin_id}
        )

        home = await Home.of(anna, cabin_id)
        trip_start = await anna.put(f"/api/households/{cabin_id}/shopping/trip")
        assert trip_start.status_code == 204
        assert recorder.events[-1] == RecordedEvent(
            anna_id, "shopping_trip_started", {"household_id": cabin_id}
        )
        trip_end = await anna.delete(f"/api/households/{cabin_id}/shopping/trip")
        assert trip_end.status_code == 204
        assert recorder.events[-1] == RecordedEvent(
            anna_id, "shopping_trip_ended", {"household_id": cabin_id}
        )

        batch_start = len(recorder.events)
        lot_key = {"food_id": MILK, "location_id": home.fridge, "expires_on": "2026-12-20"}
        pantry_key = {"food_id": MILK, "location_id": home.pantry, "expires_on": "2026-12-25"}
        results = await home.send(
            command(
                "add",
                food_id=MILK,
                location_id=home.fridge,
                expires_on="2026-12-20",
                date_kind="best_before",
                units=3,
                receipt_text="BIO VOLLMILCH",
            ),
            command(
                "add",
                food_id=MILK,
                location_id=home.pantry,
                expires_on="2026-12-25",
                date_kind="best_before",
                units=2,
                barcode="4000417025005",
            ),
            command("use_up", lot=lot_key, units=1),
            command(
                "freeze",
                lot=lot_key,
                to_location_id=home.freezer,
                expires_on="2027-02-20",
                units=1,
            ),
            command("discard", lot=lot_key, units=1),
            command("check_stock", food_id=MILK, edits=[{"lot": pantry_key}]),
            command("avoid_duplicate", food_id=MILK, units=2),
        )
        assert [item["status"] for item in results] == ["applied"] * 7
        batch_events = {ev.event: ev.properties for ev in recorder.events[batch_start:]}
        assert batch_events == {
            "stock_added": {"household_id": cabin_id, "count": 2, "units": 5},
            "stock_consumed": {"household_id": cabin_id, "count": 1, "units": 1},
            "stock_frozen": {"household_id": cabin_id, "count": 1, "units": 1},
            "stock_discarded": {"household_id": cabin_id, "count": 1, "units": 1},
            "fridge_check_completed": {"household_id": cabin_id, "count": 1},
            "duplicate_avoided": {"household_id": cabin_id, "count": 1, "units": 2},
            "receipt_unpacked": {"household_id": cabin_id, "count": 1, "units": 3},
            "barcode_added": {"household_id": cabin_id, "count": 1, "units": 2},
        }

        invite = await anna.post(f"/api/households/{cabin_id}/invites")
        assert invite.status_code == 201
        code = invite.json()["code"]
        assert recorder.events[-1] == RecordedEvent(
            anna_id, "invite_created", {"household_id": cabin_id}
        )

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

        park_photo_resp = await anna.post(
            f"/api/households/{cabin_id}/receipts/waiting/photo",
            files=[("file", ("bon.jpg", _tiny_jpeg(), "image/jpeg"))],
        )
        assert park_photo_resp.status_code == 201
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "receipt_imported",
            {"kind": "photo", "store": "rewe", "item_count": 2, "parked": True},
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

        deleted = await ben.delete("/api/me")
        assert deleted.status_code == 204
        assert recorder.events[-1] == RecordedEvent(ben_id, "account_deleted", None)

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
        assert recorder.events[-2:] == [
            RecordedEvent(
                dev_id,
                "user_signed_up",
                {
                    "provider": "dev",
                    "$set": {"email": "dev-user@dev.localhost", "$internal_or_test_user": True},
                },
            ),
            RecordedEvent(
                dev_id,
                "user_signed_in",
                {
                    "provider": "dev",
                    "is_new_user": True,
                    "$set": {"email": "dev-user@dev.localhost", "$internal_or_test_user": True},
                },
            ),
        ]
        before_dev_repeat = len(recorder.events)
        dev_repeat_resp = await dev_client.post("/api/auth/dev-login", json={"name": "Dev User"})
        assert dev_repeat_resp.status_code == 204
        assert recorder.events[before_dev_repeat:] == [
            RecordedEvent(
                dev_id,
                "user_signed_in",
                {
                    "provider": "dev",
                    "is_new_user": False,
                    "$set": {"email": "dev-user@dev.localhost", "$internal_or_test_user": True},
                },
            )
        ]

    # Confirm no receipt, barcode, or pantry contents leaked into any recorded event properties.
    for event in recorder.events:
        props_text = str(event.properties)
        assert "BANANE" not in props_text
        assert "BIO VOLLMILCH" not in props_text
        assert "4000417025005" not in props_text
        assert "Weekend Cabin" not in props_text
        assert "milk" not in props_text.lower()


async def test_funnel_barcode_push_and_inbound_receipt_events(
    settings: Settings,
    fake_google: FakeGoogle,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = FakeAnalytics()
    monkeypatch.setattr(barcode_routes, "fetch_product", AsyncMock(return_value=None))
    code = "4000417025005"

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
        home_id = anna_me["main_household_id"]
        home = await Home.of(anna, home_id)

        # Barcode scan: unknown first, then known after linking.
        unknown_resp = await anna.get(f"/api/households/{home_id}/barcodes/{code}/resolve")
        assert unknown_resp.status_code == 200
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "barcode_scanned",
            {"household_id": home_id, "outcome": "unknown"},
        )
        [linked] = await home.send(command("link_barcode", barcode=code, food_id=MILK, picked=True))
        assert linked["status"] == "applied"
        known_resp = await anna.get(f"/api/households/{home_id}/barcodes/{code}/resolve")
        assert known_resp.status_code == 200
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "barcode_scanned",
            {"household_id": home_id, "outcome": "known"},
        )

        # Push subscription: emit only on first registration for that endpoint.
        sub_payload = {
            "endpoint": "https://fcm.googleapis.com/fcm/send/phone-1",
            "expirationTime": None,
            "keys": {"p256dh": "key-1", "auth": "a1"},
        }
        assert (await anna.put("/api/me/push-subscriptions", json=sub_payload)).status_code == 204
        assert recorder.events[-1] == RecordedEvent(anna_id, "push_enabled", None)
        before_repeat_push = len(recorder.events)
        assert (await anna.put("/api/me/push-subscriptions", json=sub_payload)).status_code == 204
        assert len(recorder.events) == before_repeat_push

        # Inbound shortcut receipt.
        shortcut_url = (await anna.get(f"/api/households/{home_id}/receipt-shortcut")).json()["url"]
        shortcut_path = shortcut_url.removeprefix(PUBLIC_URL)
        shortcut_resp = await anna.post(
            shortcut_path,
            json={"store": "Lidl", "lines": [{"name": "Milch", "amount": "1,19"}]},
        )
        assert shortcut_resp.status_code == 201
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "receipt_imported",
            {"kind": "shortcut", "store": "lidl", "item_count": 1},
        )

        # Inbound email receipt.
        address = (await anna.get(f"/api/households/{home_id}/receipt-address")).json()["address"]
        message = EmailMessage()
        message["Authentication-Results"] = (
            "mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1"
            " (signature verified); dmarc=pass header.from=example.com; spf=none"
        )
        message["From"] = "Anna <anna@example.com>"
        message["To"] = address
        message["Subject"] = "Dein REWE eBon"
        message.set_content("Danke")
        message.add_attachment(
            receipt_pdf(SAMPLE_RECEIPT),
            maintype="application",
            subtype="pdf",
            filename="eBon.pdf",
        )
        mail_resp = await anna.post(
            "/api/inbound/receipts",
            content=message.as_bytes(),
            headers={
                "authorization": f"Bearer {EMAIL_INGEST_SECRET}",
                "x-speis-to": address,
                "x-speis-from": "bounce@mail.example.net",
            },
        )
        assert mail_resp.status_code == 204
        assert recorder.events[-1] == RecordedEvent(
            anna_id,
            "receipt_imported",
            {"kind": "email", "store": "rewe", "item_count": 2},
        )

    for event in recorder.events:
        props_text = str(event.properties)
        assert code not in props_text
        assert "Milch" not in props_text
        assert "BANANE" not in props_text
