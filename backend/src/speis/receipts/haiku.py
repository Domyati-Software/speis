"""A receipt read by Claude Haiku, with the prompt and schema Gemini gets."""

import base64
from typing import Any

import anthropic
import msgspec
from msgspec import Struct

from speis.receipts.model_read import IMAGES, PROMPT, SCHEMA, Answer, answered_receipt
from speis.receipts.stores import StoreReceipt

MODEL = "claude-haiku-5-5"
SYSTEM = "You read supermarket receipts and answer only with the requested JSON."
# A crumpled photo took Haiku 22,000 output tokens, thinking included.
MAX_TOKENS = 32_000


class HaikuRead(Struct, frozen=True):
    """`billed` is the `usage` of Claude's answer as it sent it."""

    receipt: StoreReceipt
    billed: dict[str, Any]


class Refused(Exception):
    """Claude stopped without a complete answer: a refusal or the token limit."""


async def read_with_haiku(client: anthropic.AsyncAnthropic, images: list[bytes]) -> HaikuRead:
    content: list[Any] = [
        {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": "image/jpeg",
                "data": base64.standard_b64encode(image).decode(),
            },
        }
        for image in images
    ]
    content.append({"type": "text", "text": f"{IMAGES}\n{PROMPT}"})
    async with client.messages.stream(
        model=MODEL,
        max_tokens=MAX_TOKENS,
        system=SYSTEM,
        messages=[{"role": "user", "content": content}],
        output_config={"format": {"type": "json_schema", "schema": SCHEMA}},
    ) as stream:
        message = await stream.get_final_message()
    if message.stop_reason != "end_turn":
        raise Refused(message.stop_reason)
    text = next(block.text for block in message.content if block.type == "text")
    answer = msgspec.json.decode(text, type=Answer)
    return HaikuRead(answered_receipt(answer), message.usage.model_dump(mode="json"))
