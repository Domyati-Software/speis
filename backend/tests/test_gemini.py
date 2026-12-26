"""Gemini's answer becomes the same receipt the parsers give, with the tokens it billed."""

import base64
import json

import httpx
import pytest
import respx

from scripts.gemini_cost import parts_for
from speis.receipts.gemini import API, MODEL, answer_text, image_parts, read_pdf, read_with_gemini
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import PDF, SCHEMA, TextAnswer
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
                "r": True,
                "s": "aldi",
                "l": [
                    "Bio  Lachs 200g|1|499",
                    "MILCH|2|109",
                    "MILCH|1|109",
                    "  |1|null",
                ],
            }
        )
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )

    assert route.calls.last.request.headers["x-goog-api-key"] == "key"
    gen_config = json.loads(route.calls.last.request.content)["generationConfig"]
    assert gen_config["responseMimeType"] == "application/json"
    assert gen_config["responseJsonSchema"] == SCHEMA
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
        json=answer({"r": True, "s": store, "l": []})
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )
    assert read.receipt is not None
    assert read.receipt.store == expected


async def test_no_receipt_is_none_with_its_cost(respx_mock: respx.Router) -> None:
    respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer({"r": False, "s": "other", "l": ["Produkt A|15|1000"]})
    )
    async with httpx.AsyncClient() as client:
        read = await read_with_gemini(
            client, "key", "gemini-x", image_parts([Photo(b"jpeg", "image/jpeg", "jpg")])
        )
    assert read.receipt is None
    assert read.usage.prompt_tokens == 1300


async def test_ocr_text_goes_as_text_without_images(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/gemini-x:generateContent").respond(
        json=answer({"r": True, "s": "edeka", "l": ["MILCH|1|null"]})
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
        json=answer({"r": True, "s": "penny", "l": ["H-MILCH 3,5%|2|109"]})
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


async def test_gemini_answers_a_question_in_text(respx_mock: respx.Router) -> None:
    route = respx_mock.post(f"{API}/{MODEL}:generateContent").respond(
        json=answer({"l": ["1|milk"]})
    )

    async with httpx.AsyncClient() as client:
        read = await answer_text(client, "key", {"type": "object"}, "the catalog", "1|H-MILCH")

    assert read == TextAnswer('{"l": ["1|milk"]}', input_tokens=1300, output_tokens=200)
    sent = json.loads(route.calls.last.request.content)
    assert sent["systemInstruction"] == {"parts": [{"text": "the catalog"}]}
    assert sent["contents"] == [{"role": "user", "parts": [{"text": "1|H-MILCH"}]}]
    assert sent["generationConfig"] == {
        "responseMimeType": "application/json",
        "responseJsonSchema": {"type": "object"},
        "thinkingConfig": {"thinkingLevel": "low"},
    }
