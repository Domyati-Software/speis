"""Haiku's answer becomes the same receipt the parsers give, with the usage it billed."""

import base64
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

from speis.receipts import haiku
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import PDF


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
