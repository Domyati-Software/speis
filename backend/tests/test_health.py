import logging

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import Logged


@pytest.fixture
def errors(logged: Logged) -> list[logging.LogRecord]:
    """What speis.errors logs."""
    return logged("speis.errors")


async def test_health_answers_ok(client: AsyncTestClient) -> None:
    response = await client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_a_failing_request_logs_its_traceback(
    client: AsyncTestClient, monkeypatch: pytest.MonkeyPatch, errors: list[logging.LogRecord]
) -> None:
    async def broken(*_: object, **__: object) -> None:
        raise RuntimeError("database went away")

    monkeypatch.setattr(AsyncSession, "execute", broken)
    response = await client.get("/api/health")

    assert (response.status_code, response.json()["status_code"]) == (500, 500)
    [error] = errors
    assert "RuntimeError" in error.getMessage()
    assert "in broken" in error.getMessage()
    assert error.exc_info is None


async def test_a_refused_request_logs_no_error(
    client: AsyncTestClient, errors: list[logging.LogRecord]
) -> None:
    response = await client.get("/api/me")

    assert response.status_code == 401
    assert errors == []
