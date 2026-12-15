"""What every language model that reads a receipt is asked, and how its answer becomes the same
`StoreReceipt` the parsers give. Pure: no network."""

from typing import Any

from msgspec import Struct

from speis.receipts.lines import ReceiptLine, merged, receipt_text, units
from speis.receipts.stores import OTHER, PHOTO_PARSERS, StoreReceipt

IMAGES = "This is a supermarket receipt, as a photo or as screenshots of a store app in order."
PDF = "This is a supermarket receipt as a PDF, such as a store's eBon."
OCR_TEXT = """This is the OCR text of a supermarket receipt, read from a photo or from screenshots
of a store app in order. OCR may misread letters, split a line, or put a price on the wrong line.
"""
PROMPT = """List every purchased product line between the header and the total, top to bottom.
- name: exactly as printed, abbreviations and article numbers included. Do not expand them.
- units: how many of it were bought, from a count line such as `2 Stk x 1,89` or `0,55 € x 4`.
  A weighed item is 1.
- unit_price_cents: the price of one unit in cents, or null if unreadable.
Skip deposits (Pfand), empties (Leergut), coupons, discounts and lines with a negative amount.
store: the chain that printed it, one of the listed keys, or `other`."""

STORES = sorted(PHOTO_PARSERS)

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "store": {"type": "string", "enum": STORES},
        "lines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "units": {"type": "integer"},
                    "unit_price_cents": {"type": ["integer", "null"]},
                },
                "required": ["name", "units", "unit_price_cents"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["store", "lines"],
    "additionalProperties": False,
}


class AnswerLine(Struct):
    name: str
    units: int
    unit_price_cents: int | None


class Answer(Struct):
    store: str
    lines: list[AnswerLine]


class Pdf(Struct, frozen=True):
    content: bytes


type Sent = list[bytes] | str | Pdf
"""Images, the text our OCR read from them, or a PDF."""


def answered_receipt(answer: Answer) -> StoreReceipt:
    """The receipt a model's answer describes, keyed and merged as the parsers do."""
    lines = [
        ReceiptLine(receipt_text(line.name), line.name, units(line.units), line.unit_price_cents)
        for line in answer.lines
        if receipt_text(line.name)
    ]
    store = answer.store if answer.store in PHOTO_PARSERS else OTHER
    return StoreReceipt(merged(lines), store=store)
