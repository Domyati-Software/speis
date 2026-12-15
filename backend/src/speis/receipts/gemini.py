"""A receipt read by Google's Gemini instead of our OCR. Gives the same `StoreReceipt` the
parsers give, plus what the call cost in tokens."""

import base64
from typing import Any, Literal

import httpx
import msgspec
from msgspec import Struct

from speis.receipts.model_read import (
    IMAGES,
    OCR_TEXT,
    PDF,
    PROMPT,
    SCHEMA,
    Answer,
    Pdf,
    Sent,
    answered_receipt,
)
from speis.receipts.stores import StoreReceipt

API = "https://generativelanguage.googleapis.com/v1beta/models"
type ThinkingLevel = Literal["minimal", "low", "medium", "high"]
type MediaResolution = Literal["low", "medium", "high"]


class Usage(Struct, frozen=True):
    """Gemini's own count of what it billed. Thinking tokens bill as output."""

    prompt_tokens: int
    image_tokens: int
    output_tokens: int
    thinking_tokens: int


class GeminiRead(Struct, frozen=True):
    """`billed` is Gemini's `usageMetadata` as it sent it."""

    receipt: StoreReceipt
    usage: Usage
    billed: dict[str, Any]


def request_body(
    receipt: Sent, thinking: ThinkingLevel, resolution: MediaResolution
) -> dict[str, object]:
    if isinstance(receipt, str):
        parts = [{"text": f"{OCR_TEXT}\n{receipt}\n\n{PROMPT}"}]
    elif isinstance(receipt, Pdf):
        data = base64.b64encode(receipt.content).decode()
        parts = [
            {"inlineData": {"mimeType": "application/pdf", "data": data}},
            {"text": f"{PDF}\n{PROMPT}"},
        ]
    else:
        parts = [
            *(
                {"inlineData": {"mimeType": "image/jpeg", "data": base64.b64encode(image).decode()}}
                for image in receipt
            ),
            {"text": f"{IMAGES}\n{PROMPT}"},
        ]
    return {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseJsonSchema": SCHEMA,
            "thinkingConfig": {"thinkingLevel": thinking},
            "mediaResolution": f"MEDIA_RESOLUTION_{resolution.upper()}",
        },
    }


async def read_with_gemini(
    client: httpx.AsyncClient,
    api_key: str,
    model: str,
    receipt: Sent,
    thinking: ThinkingLevel = "low",
    resolution: MediaResolution = "high",
) -> GeminiRead:
    """`client` sets the timeout: a receipt can take Gemini over a minute."""
    response = await client.post(
        f"{API}/{model}:generateContent",
        headers={"x-goog-api-key": api_key},
        json=request_body(receipt, thinking, resolution),
    )
    response.raise_for_status()
    return parse_response(response.json())


def parse_response(payload: dict) -> GeminiRead:
    text = "".join(
        part.get("text", "")
        for part in payload["candidates"][0]["content"]["parts"]
        if not part.get("thought")
    )
    answer = msgspec.json.decode(text, type=Answer)
    meta = payload["usageMetadata"]
    usage = Usage(
        prompt_tokens=meta.get("promptTokenCount", 0),
        image_tokens=sum(
            d.get("tokenCount", 0)
            for d in meta.get("promptTokensDetails", [])
            if d.get("modality") == "IMAGE"
        ),
        output_tokens=meta.get("candidatesTokenCount", 0),
        thinking_tokens=meta.get("thoughtsTokenCount", 0),
    )
    return GeminiRead(answered_receipt(answer), usage, meta)
