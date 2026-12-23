"""What every language model that reads a receipt is asked, and how its answer becomes the same
`StoreReceipt` the parsers give. Pure: no network."""

import re
from typing import Any

import msgspec
from msgspec import Struct

from speis.foods.till import billa_product_name, till_of
from speis.receipts.aldi import article_line
from speis.receipts.edeka import counter_category
from speis.receipts.lines import NotAReceipt, ReceiptLine, merged, receipt_text, units
from speis.receipts.stores import OTHER, STORE_NAMES, StoreReceipt
from speis.receipts.verify import amount_missing
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS
from speis.stock.commands import RECEIPT_TEXT_LENGTH

# Every store Speis knows by name, with rules of its own or not, so a receipt keeps its store
# when its rules come.
STORES = sorted({*STORE_NAMES, OTHER})
MAX_TOTAL_CENTS = MAX_UNIT_PRICE_CENTS * MAX_UNITS

IMAGES = "These are a photo of a receipt, or screenshots of a store app in order."
PDF = "This is a supermarket receipt as a PDF, such as a store's eBon."
PROMPT = (
    "Extract receipt data in one direct pass. "
    "Be maximally concise: do not overthink, deliberate, or re-verify.\n"
    "- r: true for a receipt or invoice of goods bought in a shop "
    "(supermarket, drugstore, bakery, grocery delivery); false for anything else "
    "(service/B2B invoice, parking/travel ticket, coupon, restaurant bill), "
    "then l and a are empty.\n"
    "- s: store key from the enum, or `other`.\n"
    "- t: printed grand total in integer cents (e.g. 12,84 -> 1284), or null if unreadable.\n"
    "- l: every purchased product line between header and total, top to bottom, each formatted as "
    "`<name>|<units>|<unit_price_cents>`:\n"
    "  - name: exact printed text, keeping abbreviations and article numbers unexpanded.\n"
    "  - units: integer count from count lines (e.g. `2 Stk x 1,89`, `0,55 € x 4`). "
    "Default 1; weighed items are 1; a digit or letter after the price is a tax code, "
    "not a count.\n"
    "  - unit_price_cents: pre-adjustment integer price of 1 unit in cents (e.g. 1,89 -> 189), "
    "or null if unreadable.\n"
    "  - Put deposits (Pfand), empties (Leergut), coupons, discounts, fees, and rounding in `a` "
    "once each (never already baked into `l`).\n"
    "- a: non-product adjustments affecting the total, each formatted as "
    "`<kind>|<label>|<signed_cents>`, where kind is one of "
    "deposit, deposit_return, discount, coupon, void, fee, rounding."
)

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "r": {"type": "boolean"},
        "s": {"type": "string", "enum": STORES},
        "t": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
        "l": {
            "type": "array",
            "items": {"type": "string"},
        },
        "a": {
            "type": "array",
            "items": {"type": "string"},
        },
    },
    "required": ["r", "s", "l", "t", "a"],
    "additionalProperties": False,
}

_STRICT_INT = re.compile(r"^[0-9]{1,9}$")
_STRICT_SIGNED_INT = re.compile(r"^[+-]?[0-9]{1,9}$")
_STRICT_DEC = re.compile(r"^([0-9]{1,7})[.,]([0-9]{1,2})$")
_STRICT_SIGNED_DEC = re.compile(r"^([+-]?)([0-9]{1,7})[.,]([0-9]{1,2})$")
_NULL_TOKENS = frozenset({"", "null", "none", "?", "-", "n/a"})


class ModelAnswer(Struct, frozen=True):
    """`receipt` is None when the model says the images show no receipt."""

    receipt: StoreReceipt | None
    billed: dict[str, Any]


class TextAnswer(Struct, frozen=True):
    """A model's JSON answer to a question in text. Thinking counts as output, as it is billed."""

    text: str
    input_tokens: int
    output_tokens: int


class Adjustment(Struct, frozen=True):
    """A separately printed non-product line affecting the receipt total."""

    kind: str
    label: str
    amount_cents: int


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
    total_cents: int | None = None
    adjustments: list[Adjustment] = msgspec.field(default_factory=list)


class CompactAnswer(Struct, forbid_unknown_fields=True):
    """Wire shape enforced by `SCHEMA`: `r` (is_receipt), `s` (store), `l` (`name|units|cents`),
    optional `t` (total cents), optional `a` (`kind|label|signed_cents`)."""

    is_receipt: bool = msgspec.field(name="r")
    store: str = msgspec.field(name="s")
    lines: list[str] = msgspec.field(name="l")
    total_cents: int | None = msgspec.field(name="t", default=None)
    adjustments: list[str] = msgspec.field(name="a", default_factory=list)


def _parse_price_cents(raw: str, *, signed: bool = False) -> int | None:
    text = raw.strip().lower().replace("€", "").replace("eur", "").strip()
    if text in _NULL_TOKENS:
        return None
    int_pat = _STRICT_SIGNED_INT if signed else _STRICT_INT
    dec_pat = _STRICT_SIGNED_DEC if signed else _STRICT_DEC
    if int_pat.fullmatch(text):
        value = int(text)
    elif match := dec_pat.fullmatch(text):
        if signed:
            sign, whole, frac = match.groups()
        else:
            sign = ""
            whole, frac = match.groups()
        value = int(whole) * 100 + int(frac.ljust(2, "0"))
        if sign == "-":
            value = -value
    else:
        return None
    return value if abs(value) <= MAX_TOTAL_CENTS else None


def _parse_pipe_row(row: str) -> AnswerLine | None:
    parts = row.rsplit("|", 2)
    if len(parts) != 3:
        return None
    name = parts[0].strip()
    if not name:
        return None
    price = _parse_price_cents(parts[2], signed=True)
    if price is not None and price < 0:
        return None
    raw_units = parts[1].strip()
    count = (
        max(1, int(raw_units))
        if raw_units.isascii() and raw_units.isdigit() and len(raw_units) <= 6
        else 1
    )
    return AnswerLine(name, count, price)


def _parse_adjustment_row(row: str) -> Adjustment | None:
    parts = row.rsplit("|", 2)
    if len(parts) != 3:
        return None
    raw_kind, raw_label, raw_amount = (part.strip() for part in parts)
    amount = _parse_price_cents(raw_amount, signed=True)
    if amount is None:
        return None
    kind = raw_kind.lower() or "adjustment"
    return Adjustment(kind=kind, label=raw_label or kind, amount_cents=amount)


def parse_compact(compact: CompactAnswer) -> Answer:
    """Convert a schema-validated `CompactAnswer` into Speis's normal `Answer`."""
    if not compact.is_receipt:
        return Answer(store=compact.store, lines=[], is_receipt=False)
    lines = [line for row in compact.lines if (line := _parse_pipe_row(row)) is not None]
    adjustments = [
        adj for row in compact.adjustments if (adj := _parse_adjustment_row(row)) is not None
    ]
    total = (
        compact.total_cents
        if compact.total_cents is not None and 0 < compact.total_cents <= MAX_TOTAL_CENTS
        else None
    )
    return Answer(
        store=compact.store,
        lines=lines,
        is_receipt=True,
        total_cents=total,
        adjustments=adjustments,
    )


def parse_answer(text: str) -> Answer:
    """Decode a model's JSON answer matching `SCHEMA` into Speis's normal `Answer`."""
    return parse_compact(msgspec.json.decode(text, type=CompactAnswer))


def _build_lines(answer: Answer) -> tuple[str, list[ReceiptLine], int, bool]:
    store = answer.store if answer.store in STORE_NAMES else OTHER
    lines: list[ReceiptLine] = []
    observed = 0
    all_priced = True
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
        count = units(line.units)
        if price is None:
            all_priced = False
        else:
            observed += price * count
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
                count,
                price,
                search_name=search_name if search_name is not None else msgspec.UNSET,
            )
        )
    return store, lines, observed, all_priced


def answered_receipt(answer: Answer) -> StoreReceipt:
    """The receipt a model's answer describes, keyed and merged as the parsers do. Raises
    `NotAReceipt` when the model says it is none, as the parsers do."""
    if not answer.is_receipt:
        raise NotAReceipt
    store, lines, observed, all_priced = _build_lines(answer)
    missing = amount_missing(
        answer.total_cents,
        observed + sum(adj.amount_cents for adj in answer.adjustments),
        has_priced_line=all_priced and bool(lines),
    )
    return StoreReceipt(merged(lines), missing, store=store)


def answered_or_none(answer: Answer) -> StoreReceipt | None:
    """The receipt the answer describes, or None when the model says it is none."""
    try:
        return answered_receipt(answer)
    except NotAReceipt:
        return None
