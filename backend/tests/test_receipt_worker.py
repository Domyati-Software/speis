"""PDF receipts read in a real worker process whose start is slow, or fails."""

import sys
import time
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any
from uuid import uuid4

import anyio
import pytest
from litestar.exceptions import ServiceUnavailableException
from litestar.testing import AsyncTestClient

from speis.receipts import routes, worker
from speis.receipts.collect import Collector
from speis.receipts.model_read import ModelAnswer
from speis.receipts.stores import StoreReceipt
from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import Home, receipt_pdf, signed_up, text_pdf
from tests.test_collect import MODEL_READ, FakeBucket
from tests.test_receipt_mail import deliver, receipt_address, receipt_mail, waiting

MILK = receipt_pdf("MILCH  1,19 B")
ENDLESS = text_pdf(*["A"] * 400_000, compress=True)
# The start alone takes longer than a read may.
START_DELAY = 1.5
READ_SECONDS = 1
DIES = "exit 1"
# AnyIO's worker says READY, and then this one never takes a job.
HANGS = "echo READY; exec sleep 60"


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


@pytest.mark.worker_process
@pytest.mark.usefixtures("slow_start")
async def test_the_first_read_waits_for_a_worker_that_starts_slowly(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes, "READ_SECONDS", READ_SECONDS)

    assert_milk(await anna.read_receipt(MILK))


@pytest.mark.worker_process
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


@pytest.mark.worker_process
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


@pytest.mark.worker_process
@pytest.mark.parametrize("script", [DIES, HANGS])
async def test_a_worker_that_never_starts_does_not_blame_the_receipt(
    anna: Home, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, script: str
) -> None:
    monkeypatch.setattr(worker, "START_SECONDS", 0.5)
    with monkeypatch.context() as broken:
        start_workers_with(script, tmp_path, broken)
        with anyio.fail_after(5):
            response = await anna.read_receipt(MILK)

    assert response.status_code == 503
    assert response.json()["detail"] == "receipt_reader_unavailable"


@pytest.mark.worker_process
async def test_a_mail_that_no_worker_could_read_is_refused_so_the_sender_retries(
    anna: Home,
    client: AsyncTestClient,
    pushes: FakePush,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    address = await receipt_address(anna)
    phone = await signed_up(anna)
    mail = receipt_mail(("eBon.pdf", MILK))
    with monkeypatch.context() as broken:
        start_workers_with(DIES, tmp_path, broken)
        refused = await deliver(client, mail, address)

    assert refused.status_code == 503
    assert await waiting(anna) == []
    assert pushes.sent == []
    assert (await deliver(client, mail, address)).status_code == 204
    assert len(await waiting(anna)) == 1
    assert [endpoint for endpoint, _ in pushes.sent] == [phone]


@pytest.mark.parametrize("model_read", [MODEL_READ, None])
async def test_a_model_still_answers_when_no_worker_can_parse(
    monkeypatch: pytest.MonkeyPatch, model_read: StoreReceipt | None
) -> None:
    async def only_extracts[T](job: Callable[[], T], _: worker.WorkTime) -> T:
        if isinstance(job, partial) and job.func is routes._parse_pdf_job:
            raise worker.WorkerUnavailable
        return job()

    async def model(_: bytes) -> ModelAnswer:
        return ModelAnswer(model_read, {})

    monkeypatch.setattr(routes, "run_timed", only_extracts)
    collector = Collector(FakeBucket(), pdf_readers={"model": model})
    read = partial(routes.read_pdf_receipt, MILK, uuid4(), collector, kind="pdf")

    if model_read is not None:
        assert (await read())[0] == model_read
        return
    with pytest.raises(ServiceUnavailableException) as error:
        await read()
    assert error.value.detail == "receipt_reader_unavailable"


@pytest.mark.worker_process
async def test_the_jobs_of_one_read_share_its_time() -> None:
    read_time = worker.WorkTime(1)

    await worker.run_timed(partial(time.sleep, 0.5), read_time)
    with pytest.raises(TimeoutError):
        await worker.run_timed(partial(time.sleep, 0.8), read_time)
