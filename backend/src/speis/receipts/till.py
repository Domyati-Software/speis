"""Store-agnostic till tape strategy ladder. Pure: no database, no network, no food catalog,
no store names."""

import re
from typing import NamedTuple

from msgspec.structs import replace

from speis.receipts.lines import ParsedReceipt, Proof, stripped
from speis.receipts.till_items import (
    ReceiptSchema,
    build_schema,
    checked_items,
    suffix_start,
    try_direct,
)
from speis.receipts.till_lines import (
    GRAMMAR_SETS,
    LineNode,
    lex_line,
    standalone_total,
    total_of_net_and_tax,
)
from speis.receipts.till_repair import (
    try_misread_amounts_repair,
    try_partial_price_recovery,
    try_shift_repair,
)
from speis.receipts.verify import printed_total

_LABEL_COLON = re.compile(r"(?m)^(\s*[A-Za-zÄÖÜäöüß]{3,18}):(?=\s)")
# Do not match bare leading percentages: product names like "1,5% H-Milch" start that way.
_TAX_SUMMARY = re.compile(r"(?i)\b(?:mwst|ust|vat|steuer|netto|brutto)\b")


class Anchor(NamedTuple):
    end_index: int
    total_cents: int
    subtotal: tuple[int, int] | None
    fuzzy_total: bool


def _find_anchors(nodes: list[LineNode]) -> list[Anchor]:
    anchors: list[Anchor] = []
    subtotal: tuple[int, int] | None = None
    for i, node in enumerate(nodes):
        if node.role == "subtotal" and node.cents is not None:
            subtotal = (i, node.cents)
            continue
        if node.role != "total":
            continue
        if node.cents is not None:
            anchors.append(Anchor(i, node.cents, subtotal, node.fuzzy_total))
            if not node.fuzzy_total:
                break
        elif (next_total := standalone_total(nodes, i)) is not None:
            anchors.append(Anchor(i, next_total, subtotal, node.fuzzy_total))
            break
        elif (summed := total_of_net_and_tax(nodes, i)) is not None:
            anchors.append(Anchor(i, summed, subtotal, fuzzy_total=True))
            break
    return anchors


def _single_paid_item(
    body: list[LineNode], total: int, schema: ReceiptSchema, *, paid: bool
) -> ParsedReceipt | None:
    if not (paid and (schema.has_currency_header or any(node.has_tax_code for node in body))):
        return None
    single = suffix_start(body, total, min_n=1)
    if single is None:
        return None
    priced = [
        node
        for node in body[single:]
        if node.cents is not None and node.role not in ("subtotal", "total")
    ]
    return checked_items(body, single, schema) if len(priced) == 1 else None


def _at_anchor(nodes: list[LineNode], anchor: Anchor) -> tuple[ParsedReceipt, Proof] | None:
    """The items above the total `anchor`, when their amounts add up to it."""
    body = nodes[: anchor.end_index]
    schema = build_schema(nodes, anchor.end_index)
    paid = anchor.total_cents in schema.payment_amounts
    as_read: Proof = "repaired" if anchor.fuzzy_total else "exact"

    direct = try_direct(body, anchor.total_cents, anchor.subtotal, schema)
    if direct is not None and direct.missing is None:
        return direct, as_read
    if shifted := try_shift_repair(body, anchor.total_cents, schema):
        return shifted, "repaired"
    if direct is not None:
        return direct, as_read
    if single := _single_paid_item(body, anchor.total_cents, schema, paid=paid):
        return single, as_read
    if repaired := try_misread_amounts_repair(body, anchor.total_cents, anchor.subtotal, schema):
        return repaired, "repaired"
    if (not anchor.fuzzy_total or paid) and (
        partial := try_partial_price_recovery(body, anchor.total_cents, schema)
    ):
        return partial, "repaired"
    return None


def _till_candidate(text: str, *, allow_ocr3: bool) -> tuple[ParsedReceipt, Proof] | None:
    lines = stripped(text)
    for patterns in GRAMMAR_SETS:
        nodes = [lex_line(i, line, patterns, allow_ocr3=allow_ocr3) for i, line in enumerate(lines)]
        for anchor in _find_anchors(nodes):
            if anchor.total_cents <= 0:
                continue
            if (found := _at_anchor(nodes, anchor)) is not None:
                return replace(found[0], total_cents=printed_total(anchor.total_cents)), found[1]
    return None


def read_till(text: str, *, allow_ocr3: bool = False) -> tuple[ParsedReceipt, Proof] | None:
    """A till tape whose amounts add up to its total as read (`exact`) or after one bounded
    repair that the arithmetic confirms (`repaired`)."""
    found = _till_candidate(text, allow_ocr3=allow_ocr3)
    if (
        found is None
        and (plain := _LABEL_COLON.sub(r"\1", text)) != text
        and (found := _till_candidate(plain, allow_ocr3=allow_ocr3)) is not None
    ):
        found = found[0], "repaired"
    if found is None or any(_TAX_SUMMARY.search(line.name) for line in found[0].lines):
        return None
    return found
