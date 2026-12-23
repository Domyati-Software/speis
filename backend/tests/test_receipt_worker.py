"""PDF receipts read in a real worker process whose start is slow, or fails."""

import sys
from pathlib import Path
from typing import Any

import anyio
import pytest

from speis.receipts import routes
from tests.conftest import MakeUser
from tests.stock_helpers import Home, receipt_pdf, text_pdf

MILK = receipt_pdf("MILCH  1,19 B")
ENDLESS = text_pdf(*["A"] * 400_000, compress=True)
# The start alone takes longer than a read may.
START_DELAY = 1.5
READ_SECONDS = 1


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def start_workers_with(script: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """AnyIO starts a worker with `sys.executable`. `$PYTHON` is the real one."""
    python = tmp_path / "python.sh"
    python.write_text(f"#!/bin/sh\nPYTHON='{sys.executable}'\n{script}\n")
    python.chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(python))


@pytest.fixture
def slow_start(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    start_workers_with(f'sleep {START_DELAY}\nexec "$PYTHON" "$@"', tmp_path, monkeypatch)


def assert_milk(response: Any) -> None:
    assert response.status_code == 200, response.text
    assert [item["text"] for item in response.json()["items"]] == ["MILCH"]


@pytest.mark.usefixtures("slow_start")
async def test_the_first_read_waits_for_a_worker_that_starts_slowly(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes, "READ_SECONDS", READ_SECONDS)

    assert_milk(await anna.read_receipt(MILK))


@pytest.mark.usefixtures("slow_start")
async def test_reads_that_need_another_worker_wait_for_its_slow_start(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert_milk(await anna.read_receipt(MILK))
    monkeypatch.setattr(routes, "READ_SECONDS", READ_SECONDS)
    responses: dict[str, Any] = {}

    async def read(name: str, content: bytes) -> None:
        responses[name] = await anna.read_receipt(content)

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(read, "endless", ENDLESS)
        # By now the only worker is busy with the endless PDF, for READ_SECONDS.
        await anyio.sleep(READ_SECONDS / 4)
        tasks.start_soon(read, "milk", MILK)

    assert responses["endless"].status_code == 413
    assert_milk(responses["milk"])


@pytest.mark.usefixtures("slow_start")
async def test_the_read_after_one_that_took_too_long_waits_for_a_new_worker(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert_milk(await anna.read_receipt(MILK))
    monkeypatch.setattr(routes, "READ_SECONDS", READ_SECONDS)

    # Taking too long kills the worker.
    endless = await anna.read_receipt(ENDLESS)
    assert endless.status_code == 413
    assert endless.json()["detail"] == "receipt_too_large"

    assert_milk(await anna.read_receipt(MILK))
