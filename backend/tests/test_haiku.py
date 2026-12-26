"""Haiku's answer becomes the same receipt the parsers give, with the usage it billed."""

import base64
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

from anthropic.types import Usage

from speis.receipts import haiku
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import PDF, SCHEMA, TextAnswer


def answering(answer: dict[str, Any]) -> tuple[Any, dict[str, Any]]:
    """A client that answers with this JSON, and what it was sent."""
    captured: dict[str, Any] = {}

    class FakeStream:
        async def get_final_message(self) -> Any:
            return SimpleNamespace(
                stop_reason="end_turn",
                content=[SimpleNamespace(type="text", text=json.dumps(answer))],
                usage=Usage(input_tokens=500, output_tokens=80),
            )

    @asynccontextmanager
    async def stream(**kwargs: Any):
        captured.update(kwargs)
        yield FakeStream()

    return SimpleNamespace(messages=SimpleNamespace(stream=stream)), captured


async def test_haiku_read_pdf_sends_document_block_and_prompt() -> None:
    client, captured = answering({"r": True, "s": "lidl", "l": ["Bio Hafermilch|1|149"]})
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
    assert captured["output_config"] == {"format": {"type": "json_schema", "schema": SCHEMA}}
    assert content[1]["type"] == "text"
    assert content[1]["text"].startswith(PDF)
    assert result.receipt is not None
    assert result.receipt.store == "lidl"
    assert result.receipt.lines == [ReceiptLine("BIO HAFERMILCH", "Bio Hafermilch", 1, 149)]
    assert (result.billed["input_tokens"], result.billed["output_tokens"]) == (500, 80)


async def test_haiku_answers_a_question_in_text() -> None:
    client, captured = answering({"l": ["1|milk"]})

    result = await haiku.answer_text(client, {"type": "object"}, "the catalog", "1|H-MILCH")

    assert result == TextAnswer('{"l": ["1|milk"]}', input_tokens=500, output_tokens=80)
    assert captured["system"] == "the catalog"
    assert captured["messages"] == [
        {"role": "user", "content": [{"type": "text", "text": "1|H-MILCH"}]}
    ]
    assert captured["output_config"] == {
        "effort": "medium",
        "format": {"type": "json_schema", "schema": {"type": "object"}},
    }
