"""A receipt read by Google's Gemini instead of our OCR. Gives the same `StoreReceipt` the
parsers give, plus what the call cost in tokens."""

import base64
from typing import Literal

import anyio
import httpx
import msgspec
from msgspec import Struct

from speis.receipts.model_read import (
    IMAGES,
    PDF,
    PROMPT,
    SCHEMA,
    Answer,
    ModelAnswer,
    answered_or_none,
)
from speis.receipts.photo import Photo

MODEL = "gemini-4-helium"
WAITS = (10, 30)
API = "https://generativelanguage.googleapis.com/v1beta/models"
type ThinkingLevel = Literal["minimal", "low", "medium", "high"]
type MediaResolution = Literal["low", "medium", "high"]
THINKING: ThinkingLevel = "medium"


class Usage(Struct, frozen=True):
    """Gemini's own count of what it billed. Thinking tokens bill as output."""

    prompt_tokens: int
    image_tokens: int
    output_tokens: int
    thinking_tokens: int


class GeminiRead(ModelAnswer, frozen=True):
    """`billed` is Gemini's `usageMetadata` as it sent it."""

    usage: Usage


type Parts = list[dict[str, object]]


def inline_data(content: bytes, mime: str) -> dict[str, object]:
    return {"inlineData": {"mimeType": mime, "data": base64.b64encode(content).decode()}}


def image_parts(images: list[Photo]) -> Parts:
    return [
        *(inline_data(i.content, i.media_type) for i in images),
        {"text": f"{IMAGES}\n{PROMPT}"},
    ]


def pdf_parts(content: bytes) -> Parts:
    return [
        inline_data(content, "application/pdf"),
        {"text": f"{PDF}\n{PROMPT}"},
    ]


def request_body(
    parts: Parts, thinking: ThinkingLevel, resolution: MediaResolution
) -> dict[str, object]:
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
    parts: Parts,
    thinking: ThinkingLevel = THINKING,
    resolution: MediaResolution = "high",
) -> GeminiRead:
    """`client` sets the timeout: a receipt can take Gemini over a minute."""
    response = await client.post(
        f"{API}/{model}:generateContent",
        headers={"x-goog-api-key": api_key},
        json=request_body(parts, thinking, resolution),
    )
    response.raise_for_status()
    return parse_response(response.json())


def retryable(status: int) -> bool:
    return status == 429 or 500 <= status < 600


async def _read_with_retries(client: httpx.AsyncClient, api_key: str, parts: Parts) -> GeminiRead:
    for wait in WAITS:
        try:
            return await read_with_gemini(client, api_key, MODEL, parts)
        except httpx.HTTPStatusError as error:
            if not retryable(error.response.status_code):
                raise
        await anyio.sleep(wait)
    return await read_with_gemini(client, api_key, MODEL, parts)


async def read_photo(client: httpx.AsyncClient, api_key: str, images: list[Photo]) -> GeminiRead:
    return await _read_with_retries(client, api_key, image_parts(images))


async def read_pdf(client: httpx.AsyncClient, api_key: str, content: bytes) -> GeminiRead:
    return await _read_with_retries(client, api_key, pdf_parts(content))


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
    return GeminiRead(answered_or_none(answer), meta, usage)
