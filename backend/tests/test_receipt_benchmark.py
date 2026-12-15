import argparse
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
import respx

from scripts import cli_receipts, gemini_cost
from scripts.receipt_benchmark import Pdf, prepare, receipts, score
from speis.receipts.gemini import API
from speis.receipts.lines import ReceiptLine
from speis.receipts.pdf import pdf_text

GEMINI = ["gemini_cost", "--input-price", "1", "--output-price", "2"]
CLAUDE = ["cli_receipts", "--cli", "claude"]


@pytest.mark.parametrize(
    "argv",
    [
        [*GEMINI, "--pdf", "--from-ocr"],
        [*CLAUDE, "--pdf", "--from-ocr"],
        ["cli_receipts", "--cli", "codex", "--pdf"],
    ],
)
async def test_invalid_inputs_stop_before_a_provider_call(
    monkeypatch: pytest.MonkeyPatch, argv: list[str]
) -> None:
    monkeypatch.setattr(sys, "argv", argv)
    run = AsyncMock()
    monkeypatch.setattr(cli_receipts, "run", run)
    with pytest.raises(SystemExit) as error:
        await (gemini_cost if argv[0] == "gemini_cost" else cli_receipts).main()
    assert error.value.code == 2
    run.assert_not_called()


@pytest.mark.parametrize("argv", [GEMINI, CLAUDE])
async def test_pdf_uses_selected_corpus(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, argv: list[str]
) -> None:
    folder = tmp_path / "test-receipt"
    folder.mkdir()
    (folder / "receipt.txt").write_text("MILCH 1,09")
    monkeypatch.setenv("GEMINI_API_KEY", "fake")
    monkeypatch.setattr(
        sys, "argv", [*argv, "--pdf", "--corpus", str(tmp_path), "--only", folder.name]
    )
    read = AsyncMock(side_effect=ValueError("stop after input"))
    monkeypatch.setattr(cli_receipts, "ask_claude", read)
    monkeypatch.setattr(gemini_cost, "patient_read", read)
    await (gemini_cost if argv == GEMINI else cli_receipts).main()
    read.assert_awaited_once()
    sent = read.await_args_list[0].args[-1]
    assert isinstance(sent, Pdf)
    assert "MILCH 1,09" in pdf_text(sent.content)


async def test_benchmark_gives_up_after_five_attempts(
    respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = argparse.Namespace(model="test", thinking="low", resolution="high")
    route = respx_mock.post(f"{API}/test:generateContent").respond(503)
    monkeypatch.setattr(gemini_cost.asyncio, "sleep", AsyncMock())
    async with httpx.AsyncClient() as client:
        with pytest.raises(TimeoutError):
            await gemini_cost.patient_read(client, "fake", options, "receipt")
    assert route.call_count == 5


def test_a_prefix_alone_is_not_a_product_match() -> None:
    assert score([{"name": "TEE", "units": 1}], [ReceiptLine("TEELICHTER", "TEELICHTER", 1)]) == (
        0,
        0,
    )


async def test_photo_mode_sends_the_images_of_a_folder_that_also_has_text(tmp_path: Path) -> None:
    folder = tmp_path / "both"
    folder.mkdir()
    (folder / "receipt.txt").write_text("MILCH 1,09")
    for name in ("2.jpg", "1.jpg", "10.jpg"):
        (folder / name).write_bytes(b"image")
    options = argparse.Namespace(corpus=tmp_path, only=None, pdf=False, from_ocr=False)

    assert receipts(options) == [folder]
    assert await prepare(folder, options) == (
        [folder / "1.jpg", folder / "2.jpg", folder / "10.jpg"],
        3,
    )
