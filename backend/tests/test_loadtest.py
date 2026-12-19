"""Unit tests for the Locust load test suite (no live server required)."""

import json
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import msgspec
import pytest

from loadtest.commands import command, result_error
from loadtest.payloads import get_payloads, text_to_pdf
from loadtest.workloads import purchase_batch, stored_quantity, workloads
from speis.receipts.pdf import pdf_text
from speis.stock.commands import Command

BACKEND_DIR = Path(__file__).resolve().parents[1]


def test_text_to_pdf_roundtrips_through_pdf_text() -> None:
    lines = ["REWE Markt GmbH", "EUR", "MILCH 3,5% 1,19 B", "SUMME EUR 1,19"]
    content = text_to_pdf(lines)
    extracted = pdf_text(content)
    assert "REWE Markt GmbH" in extracted
    assert "MILCH 3,5%" in extracted


def test_payloads_load_fixtures() -> None:
    payloads = get_payloads()
    assert len(payloads.retail_barcodes) > 0
    assert len(payloads.pdfs) > 0
    assert len(payloads.photos) > 0


def test_locustfile_exposes_all_user_classes() -> None:
    result = subprocess.run(
        [sys.executable, "-m", "locust", "-f", "loadtest/locustfile.py", "--list"],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    output = result.stdout + result.stderr
    for user_class in ("InventoryUser", "BarcodeUser", "PdfReceiptUser", "OcrReceiptUser"):
        assert user_class in output
    assert "SpeisUser" not in output


def test_locust_web_ui_can_serialize_household_choices() -> None:
    # Keep Locust's gevent monkey patch out of the pytest process.
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from locust.argument_parser import ui_extra_args_dict\n"
            "from loadtest import locustfile\n"
            "import json\n"
            "print(json.dumps(ui_extra_args_dict([])))",
        ],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    size = json.loads(result.stdout)["household_size"]
    assert size["default_value"] == 1
    assert size["choices"] == list(range(1, 31))


def test_household_profile_refuses_more_than_thirty_members() -> None:
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "locust",
            "-f",
            "loadtest/household.py",
            "--household-size",
            "31",
            "--list",
        ],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 2
    assert "--household-size" in result.stderr


def test_batch_validation_checks_every_id_and_status_even_on_http_success() -> None:
    batch = [command("add"), command("add")]
    applied = [{"id": c["id"], "status": "applied"} for c in batch]
    assert result_error(batch, applied) is None
    assert result_error(batch, applied[:1])
    assert result_error(batch, applied[::-1])
    assert result_error(batch, [applied[0], {**applied[1], "status": "duplicate"}])
    rejected = {**applied[1], "status": "rejected", "reason": "invalid_entry"}
    assert result_error(batch, [applied[0], rejected])
    assert result_error(batch[1:], [rejected], rejection="food_not_found")
    assert result_error(batch[1:], [rejected], rejection="invalid_entry") is None


@pytest.mark.parametrize("size", [1, 2, 3, 4, 30])
def test_waves_fit_the_family(size: int) -> None:
    waves = list(workloads(size))
    assert all(1 <= wave.clients <= size and wave.repeats > 0 for wave in waves)
    assert {wave.clients for wave in waves if wave.case == "add"} == {
        n for n in (1, 2, 4, size) if n <= size
    }
    assert sum(wave.repeats for wave in waves if wave.case == "remove_member") == size - 1
    assert any(wave.case == "reconnect" for wave in waves) == (size > 1)
    assert {wave.case for wave in workloads(size, controls=True)} == {
        "add",
        "same",
        "independent",
        "receipt",
        "list",
        "discard",
    }


@pytest.mark.parametrize("size", [0, 31])
def test_invalid_family_size(size: int) -> None:
    with pytest.raises(ValueError):
        list(workloads(size))


def test_batch_sizes_and_command_schema() -> None:
    foods = [str(uuid4()) for _ in range(30)]
    fridge = str(uuid4())
    for case, count in (("receipt", 20), ("backlog", 500), ("undo", 2), ("restore", 3)):
        batch = purchase_batch(case, 29, foods, fridge)
        decoded = msgspec.json.decode(msgspec.json.encode(batch), type=list[Command])
        assert len(decoded) == len({c.id for c in decoded}) == count
        if case in ("receipt", "backlog"):
            assert {c["food_id"] for c in batch} == set(foods[:20])
        else:
            assert batch[-1]["event_id"] == batch[-2]["id"]


def test_concurrent_first_writes_share_only_the_key_and_verify_committed_units() -> None:
    foods = [str(uuid4()) for _ in range(30)]
    fridge = str(uuid4())
    marker = uuid4().hex
    for case, field in (("first", "variant"), ("first_list", "text")):
        batch = [purchase_batch(case, i, foods, fridge, marker)[0] for i in range(30)]
        assert len({c["id"] for c in batch}) == 30
        assert {c[field] for c in batch} == {marker}
        if case == "first":
            assert {c["food_id"] for c in batch} == {foods[0]}
    stock = {
        "lots": [{"variant": marker, "units": 30}, {"variant": "other", "units": 1}],
        "shopping": [{"text": marker, "quantity": 1}, {"text": "other", "quantity": 29}],
    }
    assert stored_quantity("first", stock, marker) == 30
    assert stored_quantity("first_list", stock, marker) == 1
    assert stored_quantity("first_list", stock, "absent") == 0
