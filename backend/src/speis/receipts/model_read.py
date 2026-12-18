"""What every language model that reads a receipt is asked, and how its answer becomes the same
`StoreReceipt` the parsers give. Pure: no network."""

from typing import Any

from msgspec import Struct

from speis.foods.till import billa_product_name, till_of
from speis.receipts.aldi import article_line
from speis.receipts.edeka import counter_category
from speis.receipts.lines import NotAReceipt, ReceiptLine, merged, receipt_text, units
from speis.receipts.stores import OTHER, STORE_NAMES, StoreReceipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS
from speis.stock.commands import RECEIPT_TEXT_LENGTH

IMAGES = "These are a photo of a receipt, or screenshots of a store app in order."
PDF = "This is a supermarket receipt as a PDF, such as a store's eBon."
PROMPT = """is_receipt: true for a receipt or invoice of goods bought in a shop, such as a
supermarket, drugstore, bakery or grocery delivery. false for anything else, such as an invoice for
services or between businesses, a parking or travel ticket, a coupon or a restaurant bill: then
lines is empty.
List every purchased product line between the header and the total, top to bottom.
- name: exactly as printed, abbreviations and article numbers included. Do not expand them.
- units: how many of it were bought, from a count line such as `2 Stk x 1,89` or `0,55 € x 4`.
  A weighed item is 1. A digit or letter after the price is a tax code, not a count.
- unit_price_cents: the price of one unit in cents, or null if unreadable.
Skip deposits (Pfand), empties (Leergut), coupons, discounts and lines with a negative amount.
store: the chain that printed it, one of the listed keys, or `other`."""

# Every store Speis knows by name, with rules of its own or not, so a receipt keeps its store
# when its rules come.
STORES = sorted({*STORE_NAMES, OTHER})

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "is_receipt": {"type": "boolean"},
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
    "required": ["is_receipt", "store", "lines"],
    "additionalProperties": False,
}


class ModelAnswer(Struct, frozen=True):
    """`receipt` is None when the model says the images show no receipt."""

    receipt: StoreReceipt | None
    billed: dict[str, Any]


class AnswerLine(Struct):
    name: str
    units: int
    unit_price_cents: int | None


class Answer(Struct):
    store: str
    lines: list[AnswerLine]
    # Answers saved before the models could say so were all receipts.
    is_receipt: bool = True


def answered_receipt(answer: Answer) -> StoreReceipt:
    """The receipt a model's answer describes, keyed and merged as the parsers do. Raises
    `NotAReceipt` when the model says it is none, as the parsers do."""
    if not answer.is_receipt:
        raise NotAReceipt
    store = answer.store if answer.store in STORE_NAMES else OTHER
    lines = []
    for line in answer.lines:
        name = line.name.strip()
        key: str | None = receipt_text(name)
        if not key:
            continue
        if till_of(store) == "aldi":
            key, name = article_line(name)
        elif store == "edeka" and (category := counter_category(key)):
            key, name = None, category
        elif store == "billa":
            name = billa_product_name(key)
        price = line.unit_price_cents
        if price is not None and not 1 <= price <= MAX_UNIT_PRICE_CENTS:
            price = None
        lines.append(
            ReceiptLine(key, name[:RECEIPT_TEXT_LENGTH].rstrip(), units(line.units), price)
        )
    return StoreReceipt(merged(lines), store=store)


def answered_or_none(answer: Answer) -> StoreReceipt | None:
    """The receipt the answer describes, or None when the model says it is none."""
    try:
        return answered_receipt(answer)
    except NotAReceipt:
        return None
