"""Gemini's answer becomes the same receipt the parsers give, with the tokens it billed."""

import json

import httpx
import respx

from scripts.gemini_cost import parts_for
from speis.receipts.gemini import API, image_parts, read_with_gemini
from speis.receipts.lines import ReceiptLine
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
    assert read.receipt.store == "aldi"
    assert read.receipt.lines == [
        ReceiptLine("BIO LACHS 200G", "Bio  Lachs 200g", 1, 499),
        ReceiptLine("MILCH", "MILCH", 3, 109),
    ]
    assert (read.usage.prompt_tokens, read.usage.image_tokens) == (1300, 1120)
    assert (read.usage.output_tokens, read.usage.thinking_tokens) == (140, 60)


async def test_a_store_speis_does_not_know_is_other(respx_mock: respx.Router) -> None:
    respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer({"store": "netto", "lines": []})
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )
    assert read.receipt.store == "other"


async def test_ocr_text_goes_as_text_without_images(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer(
            {"store": "edeka", "lines": [{"name": "MILCH", "units": 1, "unit_price_cents": None}]}
        )
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(client, "key", "gemini-x", parts_for("EDEKA\nMILCH 1,09 A"))

    parts = json.loads(route.calls.last.request.content)["contents"][0]["parts"]
    assert [part.keys() for part in parts] == [{"text"}]
    assert "MILCH 1,09 A" in parts[0]["text"]
    assert read.receipt.lines == [ReceiptLine("MILCH", "MILCH", 1, None)]
