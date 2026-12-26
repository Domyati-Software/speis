"""A receipt read by Claude Haiku, with the prompt and schema Gemini gets."""

import base64
from typing import Any

import anthropic
from anthropic.types import OutputConfigParam, Usage

from speis.receipts.model_read import (
    IMAGES,
    PDF,
    PROMPT,
    SCHEMA,
    ModelAnswer,
    TextAnswer,
    answered_or_none,
    parse_answer,
)
from speis.receipts.photo import Photo

MODEL = "claude-haiku-5-5"
SYSTEM = "You read supermarket receipts and answer only with the requested JSON."
# A crumpled photo took Haiku 22,000 output tokens, thinking included.
MAX_TOKENS = 32_000


class Refused(Exception):
    """Claude stopped without a complete answer: a refusal or the token limit."""


def image_blocks(images: list[Photo]) -> list[Any]:
    return [
        {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": image.media_type,
                "data": base64.standard_b64encode(image.content).decode(),
            },
        }
        for image in images
    ]


def pdf_block(content: bytes) -> dict[str, Any]:
    return {
        "type": "document",
        "source": {
            "type": "base64",
            "media_type": "application/pdf",
            "data": base64.standard_b64encode(content).decode(),
        },
    }


async def _complete(
    client: anthropic.AsyncAnthropic, system: str, content: list[Any], output: OutputConfigParam
) -> tuple[str, Usage]:
    async with client.messages.stream(
        model=MODEL,
        max_tokens=MAX_TOKENS,
        system=system,
        messages=[{"role": "user", "content": content}],
        output_config=output,
    ) as stream:
        message = await stream.get_final_message()
    if message.stop_reason != "end_turn":
        raise Refused(message.stop_reason)
    text = "".join(block.text for block in message.content if block.type == "text")
    return text, message.usage


async def _read_blocks(client: anthropic.AsyncAnthropic, content: list[Any]) -> ModelAnswer:
    output: OutputConfigParam = {"format": {"type": "json_schema", "schema": SCHEMA}}
    text, usage = await _complete(client, SYSTEM, content, output)
    return ModelAnswer(answered_or_none(parse_answer(text)), usage.model_dump(mode="json"))


async def answer_text(
    client: anthropic.AsyncAnthropic, schema: dict[str, Any], system: str, text: str
) -> TextAnswer:
    """One question in text, answered as JSON in `schema`. With `low` effort Haiku identified far
    fewer receipt lines correctly."""
    output: OutputConfigParam = {
        "effort": "medium",
        "format": {"type": "json_schema", "schema": schema},
    }
    answer, usage = await _complete(client, system, [{"type": "text", "text": text}], output)
    return TextAnswer(answer, usage.input_tokens, usage.output_tokens)


async def read_with_haiku(client: anthropic.AsyncAnthropic, images: list[Photo]) -> ModelAnswer:
    content = image_blocks(images)
    content.append({"type": "text", "text": f"{IMAGES}\n{PROMPT}"})
    return await _read_blocks(client, content)


async def read_pdf_with_haiku(client: anthropic.AsyncAnthropic, content: bytes) -> ModelAnswer:
    blocks = [pdf_block(content), {"type": "text", "text": f"{PDF}\n{PROMPT}"}]
    return await _read_blocks(client, blocks)
