"""What every language model that reads a receipt is asked, and how its answer becomes the same
`StoreReceipt` the parsers give. Pure: no network."""

import math
import re
from typing import Any

import msgspec
from msgspec import Struct

from speis.foods.till import billa_product_name, till_of
from speis.receipts.aldi import article_line
from speis.receipts.edeka import counter_category
from speis.receipts.lines import NotAReceipt, ReceiptLine, merged, receipt_text, units
from speis.receipts.stores import OTHER, STORE_NAMES, StoreReceipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS
from speis.stock.commands import RECEIPT_TEXT_LENGTH

# Every store Speis knows by name, with rules of its own or not, so a receipt keeps its store
# when its rules come.
STORES = sorted({*STORE_NAMES, OTHER})

IMAGES = "These are a photo of a receipt, or screenshots of a store app in order."
PDF = "This is a supermarket receipt as a PDF, such as a store's eBon."
PROMPT = (
    "Extract receipt data in one direct pass. "
    "Be maximally concise: do not overthink, deliberate, or re-verify.\n"
    "- r: true for a receipt or invoice of goods bought in a shop "
    "(supermarket, drugstore, bakery, grocery delivery); false for anything else "
    "(service/B2B invoice, parking/travel ticket, coupon, restaurant bill), then l is empty.\n"
    "- s: store key from the enum, or `other`.\n"
    "- l: every purchased product line between header and total, top to bottom, each formatted as "
    "`<name>|<units>|<unit_price_cents>`:\n"
    "  - name: exact printed text, keeping abbreviations and article numbers unexpanded.\n"
    "  - units: integer count from count lines (e.g. `2 Stk x 1,89`, `0,55 € x 4`). "
    "Default 1; weighed items are 1; a digit or letter after the price is a tax code, "
    "not a count.\n"
    "  - unit_price_cents: integer price of 1 unit in cents (e.g. 1,89 -> 189), "
    "or null if unreadable.\n"
    "  - Skip deposits (Pfand), empties (Leergut), coupons, discounts, "
    "and negative-amount lines."
)

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "r": {"type": "boolean"},
        "s": {"type": "string", "enum": STORES},
        "l": {
            "type": "array",
            "items": {"type": "string"},
        },
    },
    "required": ["r", "s", "l"],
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
    search_name: str | None = None


class Answer(Struct):
    store: str
    lines: list[AnswerLine]
    # Answers saved before the models could say so were all receipts.
    is_receipt: bool = True


class CompactAnswer(Struct, forbid_unknown_fields=True):
    """Wire shape enforced by `SCHEMA`: `r` (is_receipt), `s` (store), `l` (`name|units|cents`)."""

    is_receipt: bool = msgspec.field(name="r")
    store: str = msgspec.field(name="s")
    lines: list[str] = msgspec.field(name="l")


def _parse_price_cents(raw: str) -> int | None:
    text = raw.strip().lower().replace("€", "").replace("eur", "").strip()
    if text in ("", "null", "none", "?", "-", "n/a"):
        return None
    if "," in text or "." in text:
        cleaned = re.sub(r"[^0-9,.-]", "", text).replace(",", ".")
        try:
            price = float(cleaned) * 100
            return round(price) if math.isfinite(price) else None
        except (ValueError, OverflowError):
            return None
    cleaned = re.sub(r"[^0-9-]", "", text)
    try:
        return int(cleaned) if len(cleaned) <= 15 else None
    except (ValueError, OverflowError):
        return None


def _parse_pipe_row(row: str) -> AnswerLine | None:
    parts = row.rsplit("|", 2)
    if len(parts) != 3:
        return None
    name = parts[0].strip()
    if not name:
        return None
    price = _parse_price_cents(parts[2])
    if price is not None and price < 0:
        return None
    digits = re.sub(r"[^0-9]", "", parts[1])
    count = max(1, int(digits)) if 0 < len(digits) <= 6 else 1
    return AnswerLine(name, count, price)


def parse_compact(compact: CompactAnswer) -> Answer:
    """Convert a schema-validated `CompactAnswer` into Speis's normal `Answer`."""
    if not compact.is_receipt:
        return Answer(store=compact.store, lines=[], is_receipt=False)
    lines = [line for row in compact.lines if (line := _parse_pipe_row(row)) is not None]
    return Answer(store=compact.store, lines=lines, is_receipt=True)


def parse_answer(text: str) -> Answer:
    """Decode a model's JSON answer matching `SCHEMA` into Speis's normal `Answer`."""
    return parse_compact(msgspec.json.decode(text, type=CompactAnswer))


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
        displayed_name = name[:RECEIPT_TEXT_LENGTH].rstrip()
        search_name = (
            line.search_name.strip()[:RECEIPT_TEXT_LENGTH].rstrip() if line.search_name else None
        ) or None
        if search_name is not None and search_name.casefold() == displayed_name.casefold():
            search_name = None
        lines.append(
            ReceiptLine(
                key,
                displayed_name,
                units(line.units),
                price,
                search_name=search_name if search_name is not None else msgspec.UNSET,
            )
        )
    return StoreReceipt(merged(lines), store=store)


def answered_or_none(answer: Answer) -> StoreReceipt | None:
    """The receipt the answer describes, or None when the model says it is none."""
    try:
        return answered_receipt(answer)
    except NotAReceipt:
        return None
