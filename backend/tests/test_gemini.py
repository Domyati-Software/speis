"""Gemini's answer becomes the same receipt the parsers give, with the tokens it billed."""

import base64
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import respx

from scripts.gemini_cost import parts_for
from speis.receipts import haiku
from speis.receipts.gemini import API, MODEL, image_parts, read_pdf, read_with_gemini
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import PDF
from speis.receipts.photo import Photo


def answer(body: dict) -> dict:
    return {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {"text": "looking at the receipt", "thought": True},
                        {"text": json.dumps(body)},
                    ]
                }
            }
        ],
        "usageMetadata": {
            "promptTokenCount": 1300,
            "promptTokensDetails": [
                {"modality": "TEXT", "tokenCount": 180},
                {"modality": "IMAGE", "tokenCount": 1120},
            ],
            "candidatesTokenCount": 140,
            "thoughtsTokenCount": 60,
        },
    }


async def test_gemini_reads_a_receipt_with_its_cost(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer(
            {
                "is_receipt": True,
                "store": "aldi",
                "lines": [
                    {"name": "Bio  Lachs 200g", "units": 1, "unit_price_cents": 499},
                    {"name": "MILCH", "units": 2, "unit_price_cents": 109},
                    {"name": "MILCH", "units": 1, "unit_price_cents": 109},
                    {"name": "  ", "units": 1, "unit_price_cents": None},
                ],
            }
        )
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )

    assert route.calls.last.request.headers["x-goog-api-key"] == "key"
    assert read.receipt is not None
    assert read.receipt.store == "aldi"
    assert read.receipt.lines == [
        ReceiptLine("BIO LACHS 200G", "Bio  Lachs 200g", 1, 499),
        ReceiptLine("MILCH", "MILCH", 3, 109),
    ]
    assert (read.usage.prompt_tokens, read.usage.image_tokens) == (1300, 1120)
    assert (read.usage.output_tokens, read.usage.thinking_tokens) == (140, 60)


@pytest.mark.parametrize(
    ("store", "expected"), [("penny", "penny"), ("dm", "dm"), ("corner shop", "other")]
)
async def test_a_store_without_rules_keeps_its_key(
    respx_mock: respx.Router, store: str, expected: str
) -> None:
    respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer({"is_receipt": True, "store": store, "lines": []})
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )
    assert read.receipt is not None
    assert read.receipt.store == expected


async def test_no_receipt_is_none_with_its_cost(respx_mock: respx.Router) -> None:
    line = {"name": "Produkt A", "units": 15, "unit_price_cents": 1000}
    respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer({"is_receipt": False, "store": "other", "lines": [line]})
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )
    assert read.receipt is None
    assert read.usage.prompt_tokens == 1300


async def test_ocr_text_goes_as_text_without_images(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer(
            {
                "is_receipt": True,
                "store": "edeka",
                "lines": [{"name": "MILCH", "units": 1, "unit_price_cents": None}],
            }
        )
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(client, "key", "gemini-x", parts_for("EDEKA\nMILCH 1,09 A"))

    parts = json.loads(route.calls.last.request.content)["contents"][0]["parts"]
    assert [part.keys() for part in parts] == [{"text"}]
    assert "MILCH 1,09 A" in parts[0]["text"]
    assert read.receipt is not None
    assert read.receipt.lines == [ReceiptLine("MILCH", "MILCH", 1, None)]


async def test_gemini_read_pdf_sends_application_pdf_and_prompt(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/{MODEL}:generateContent").respond(
        json=answer(
            {
                "is_receipt": True,
                "store": "penny",
                "lines": [{"name": "H-MILCH 3,5%", "units": 2, "unit_price_cents": 109}],
            }
        )
    )
    pdf = b"%PDF-1.4\nfake-pdf"
    async with httpx.AsyncClient() as client:
        read = await read_pdf(client, "key", pdf)

    parts = json.loads(route.calls.last.request.content)["contents"][0]["parts"]
    assert parts[0] == {
        "inlineData": {"mimeType": "application/pdf", "data": base64.b64encode(pdf).decode()}
    }
    assert parts[1]["text"].startswith(PDF)
    assert read.receipt is not None
    assert read.receipt.store == "penny"
    assert read.receipt.lines == [ReceiptLine("H-MILCH 3,5%", "H-MILCH 3,5%", 2, 109)]


async def test_haiku_read_pdf_sends_document_block_and_prompt() -> None:
    captured: dict[str, Any] = {}

    class FakeStream:
        async def get_final_message(self) -> Any:
            payload = json.dumps(
                {
                    "is_receipt": True,
                    "store": "lidl",
                    "lines": [{"name": "Bio Hafermilch", "units": 1, "unit_price_cents": 149}],
                }
            )
            return SimpleNamespace(
                stop_reason="end_turn",
                content=[SimpleNamespace(type="text", text=payload)],
                usage=SimpleNamespace(
                    model_dump=lambda mode="json": {"input_tokens": 500, "output_tokens": 80}
                ),
            )

    @asynccontextmanager
    async def stream(**kwargs: Any):
        captured.update(kwargs)
        yield FakeStream()

    client: Any = SimpleNamespace(messages=SimpleNamespace(stream=stream))
    pdf = b"%PDF-1.4\nfake-pdf"

    result = await haiku.read_pdf_with_haiku(client, pdf)

    content = captured["messages"][0]["content"]
    assert content[0] == {
        "type": "document",
        "source": {
            "type": "base64",
            "media_type": "application/pdf",
            "data": base64.standard_b64encode(pdf).decode(),
        },
    }
    assert content[1]["type"] == "text"
    assert content[1]["text"].startswith(PDF)
    assert result.receipt is not None
    assert result.receipt.store == "lidl"
    assert result.receipt.lines == [ReceiptLine("BIO HAFERMILCH", "Bio Hafermilch", 1, 149)]
    assert result.billed == {"input_tokens": 500, "output_tokens": 80}
