import pytest
from litestar.testing import AsyncTestClient

from speis.app import create_app
from speis.config import Settings
from tests.conftest import PUBLIC_URL


@pytest.fixture
async def client(settings: Settings) -> AsyncTestClient:
    return AsyncTestClient(app=create_app(settings), base_url=PUBLIC_URL)


async def test_a_request_is_logged_with_the_visitor_from_cloudflare(
    client: AsyncTestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="speis.access_log")
    async with client:
        await client.get(
            "/api/unknown?x=1",
            headers={
                "cf-connecting-ip": "203.0.113.9",
                "cf-ipcountry": "DE",
                "x-forwarded-for": "198.51.100.1",
                "user-agent": "Googlebot/2.1",
            },
        )

    [entry] = [r for r in caplog.records if r.name == "speis.access_log"]
    assert entry.getMessage() == '203.0.113.9 DE "GET <unmatched>" 404 "Googlebot/2.1"'
    assert entry.__dict__["client_ip"] == "203.0.113.9"
    assert entry.__dict__["status"] == 404


async def test_the_first_forwarded_address_is_the_visitor_without_cloudflare(
    client: AsyncTestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="speis.access_log")
    async with client:
        await client.get("/api/unknown", headers={"x-forwarded-for": "198.51.100.1, 10.0.1.7"})

    lines = [r.getMessage() for r in caplog.records if r.name == "speis.access_log"]
    assert lines[0].startswith("198.51.100.1 - ")


async def test_the_healthcheck_is_not_logged(
    client: AsyncTestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="speis.access_log")
    async with client:
        response = await client.get("/api/health")

    assert response.status_code == 200
    assert not [r for r in caplog.records if r.name == "speis.access_log"]


def test_control_characters_are_sanitized_in_access_log() -> None:
    from speis.access_log import _sanitize

    assert _sanitize("Mozilla/5.0\r\nFAKE LOG") == "Mozilla/5.0  FAKE LOG"


async def test_route_values_and_queries_are_absent_from_both_formats(
    client: AsyncTestClient, caplog: pytest.LogCaptureFixture
) -> None:
    from speis.logs import JsonFormatter

    caplog.set_level("INFO", logger="speis.access_log")
    async with client:
        await client.get("/api/invites/private-marker?state=secret-value")
    [entry] = [r for r in caplog.records if r.name == "speis.access_log"]
    assert "/api/invites/{" in entry.getMessage()
    assert "private-marker" not in JsonFormatter().format(entry)
    assert "secret-value" not in JsonFormatter().format(entry)
