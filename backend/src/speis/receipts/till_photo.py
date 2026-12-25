"""2D OCR column recovery and structural photo fallback for till tapes whose prices were lost or
garbled. Pure: no database, no network, no food catalog, no store names."""

import re
from collections.abc import Sequence
from typing import Protocol

from speis.receipts.amounts import NUMBER_ANY
from speis.receipts.lines import (
    AmountMissing,
    ParsedReceipt,
    ReceiptLine,
    bought,
    named,
    receipt_text,
    unit_cents_from_total,
    units,
)
from speis.receipts.till_items import (
    ReceiptSchema,
    apply_trailing_count,
    build_schema,
    item_label,
    take_back,
)
from speis.receipts.till_lines import (
    GRAMMAR_SETS,
    LineNode,
    clean_name,
    is_currency_header,
    lex_line,
    standalone_total,
)
from speis.receipts.verify import printed_total

_TRAILING_GARBLED_PRICE = re.compile(
    r"^(?P<name>.+?)\s+(?:\d+[.,]\d{0,1}|\d{4,}|[A-Z]{2,}|[.,*]+)$"
)
_SKIP_UNPRICED_ROLES = frozenset(
    {"currency", "meta", "banner", "payment", "tax", "discount_hdr", "empty", "noise"}
)
_MIN_LAYOUT_SCORE = 4


class WordBox(Protocol):
    """Minimal OCR word-box shape consumed by 2D column splitting."""

    @property
    def text(self) -> str: ...

    @property
    def x(self) -> float: ...

    @property
    def width(self) -> float: ...


def split_2d_columns(box_rows: Sequence[Sequence[WordBox]]) -> list[str | None] | None:
    """Detect a right-hand price/tax column across `box_rows`. Returns the left-column text for
    each row whose right column looks garbled, `None` for other rows, or `None` overall without a
    column layout."""
    all_boxes = [box for row in box_rows for box in row]
    if len(all_boxes) < 6:
        return None
    min_x = min(box.x - box.width / 2 for box in all_boxes)
    max_x = max(box.x + box.width / 2 for box in all_boxes)
    span = max_x - min_x
    if span <= 0.05:
        return None

    right_starts: list[float] = []
    for row in box_rows:
        if len(row) < 2:
            continue
        last = row[-1]
        cand = row[-2] if len(row) >= 3 and re.fullmatch(r"[A-E*]", last.text) else last
        rel_x0 = (cand.x - cand.width / 2 - min_x) / span
        if rel_x0 >= 0.55 and re.search(NUMBER_ANY, cand.text):
            right_starts.append(cand.x - cand.width / 2)

    if len(right_starts) < 2:
        return None
    col_split = min(right_starts) - 0.02 * span

    out: list[str | None] = []
    for row in box_rows:
        left = [box.text for box in row if (box.x - box.width / 2) < col_split]
        right = [box.text for box in row if (box.x - box.width / 2) >= col_split]
        left_s = "  ".join(left)
        right_s = "  ".join(right)
        garbled = bool(
            left
            and right
            and not re.search(NUMBER_ANY, right_s)
            and not re.fullmatch(r"(?i:\s*(?:EUR|CHF|USD|GBP|[€$£])\s*)", right_s)
            and not re.search(r"(?i)\d\s*stk", right_s)
        )
        out.append(left_s if garbled else None)
    return out


def _body_bounds(nodes: list[LineNode]) -> tuple[int, int, int | None, bool, int | None, list[int]]:
    meta = [i for i, node in enumerate(nodes) if node.role == "meta"]
    currency = next((i for i, node in enumerate(nodes) if is_currency_header(node)), None)
    total_seen = False
    total: int | None = None
    end = len(nodes)
    for i, node in enumerate(nodes):
        if currency is not None and i <= currency:
            continue
        if node.role == "total":
            total_seen = True
            total = node.cents if node.cents is not None else standalone_total(nodes, i)
            end = i
            break
        if node.role in ("banner", "payment") and i > 2:
            end = i
            break
    if currency is not None and currency < end:
        begin = currency + 1
    else:
        heads = [i for i in meta if i < end and i <= max(6, len(nodes) // 3)]
        begin = heads[-1] + 1 if heads else 0
    return begin, end, currency, total_seen, total, meta


def _layout_score(
    nodes: list[LineNode],
    begin: int,
    end: int,
    currency: int | None,
    total_seen: bool,
    total: int | None,
    meta: list[int],
    schema: ReceiptSchema,
) -> int:
    """Weighted evidence score; requires `_MIN_LAYOUT_SCORE` to trust unverified lines."""
    body = nodes[begin:end]
    priced = [node for node in body if node.cents is not None]
    read = sum(node.cents or 0 for node in priced)
    has_currency_hdr = currency is not None and currency < end
    has_multi_meta = sum(1 for i in meta if i < begin) >= 2
    has_corroborated_total = total_seen and (
        (total is not None and total in schema.payment_amounts)
        or schema.has_vat_summary_after_total
    )
    has_partial_sum = (
        total_seen and total is not None and len(priced) >= 5 and 0.5 * total <= read < total
    )
    has_banner_with_taxed_items = (
        any(node.role == "banner" for node in nodes[end:])
        and len(priced) >= 3
        and any(node.has_tax_code for node in priced)
    )
    has_taxed_or_counted_body = sum(1 for node in priced if node.has_tax_code) >= 2 or any(
        node.role == "count" for node in body
    )
    return (
        (2 if has_currency_hdr else 0)
        + (1 if has_multi_meta else 0)
        + (2 if has_corroborated_total else 0)
        + (1 if has_partial_sum else 0)
        + (2 if has_banner_with_taxed_items else 0)
        + (1 if has_taxed_or_counted_body else 0)
    )


def _clean_names(body: list[LineNode], columns: list[str | None] | None) -> list[LineNode]:
    cleaned: list[LineNode] = []
    for node in body:
        if node.role == "name" and columns is not None and node.line_index < len(columns):
            if (left := columns[node.line_index]) is not None:
                node = node._replace(name=clean_name(left), raw_name_unstripped=left)
        elif node.role == "name" and columns is None and "  " in node.raw:
            found = _TRAILING_GARBLED_PRICE.fullmatch(node.raw)
            if found and named(found["name"]):
                node = node._replace(
                    name=clean_name(found["name"]), raw_name_unstripped=found["name"]
                )
        cleaned.append(node)
    return cleaned


def _assemble_structural_items(lines: list[LineNode], schema: ReceiptSchema) -> ParsedReceipt:
    """Assemble unpriced and priced till rows from a structurally confirmed photo."""
    items: list[ReceiptLine] = []
    unnamed = 0
    above: str | None = None
    counted: LineNode | None = None
    last: tuple[int, int | None] | None = None
    pending_void = False

    for line in lines:
        if line.role == "void_hdr":
            pending_void = True
            continue
        if line.role == "count" and line.times is not None:
            applied = apply_trailing_count(items, last, line, allow_unpriced=True)
            counted = None if applied else line
            last = None
            continue
        if line.cents is None:
            if line.role in _SKIP_UNPRICED_ROLES:
                continue
            if line.name:
                nm = receipt_text(line.name)
                if nm and bought(nm, ""):
                    if pending_void:
                        take_back(items, nm)
                        pending_void = False
                        continue
                    items.append(ReceiptLine(nm, nm, units(1)))
                    last = (len(items) - 1, None)
                elif nm:
                    last = None
                above = None
            continue
        if line.role in ("subtotal", "total"):
            above = None
            last = None
            continue
        name = item_label(line, above, schema)
        count = line.times
        if (
            count is None
            and counted is not None
            and counted.times is not None
            and counted.unit_price is not None
            and counted.times * counted.unit_price == line.cents
        ):
            count = counted.times
        above = None
        counted = None
        last = None
        if line.cents < 0 or pending_void:
            take_back(items, name, abs(line.cents) if pending_void else None)
            pending_void = False
            continue
        if not name:
            unnamed += line.cents
            continue
        if bought(name, ""):
            qty = units(count or 1)
            price = (
                line.unit_price
                if line.unit_price is not None
                else unit_cents_from_total(line.cents, qty)
            )
            items.append(ReceiptLine(name, name, qty, price))
            last = (len(items) - 1, line.cents)
        else:
            last = None

    return ParsedReceipt(items, AmountMissing(unnamed) if unnamed else None)


def read_structure(text: str, columns: list[str | None] | None) -> ParsedReceipt | None:
    """The named lines of a photo laid out as a till tape when OCR lost or garbled prices."""
    lines = [line.strip() for line in text.splitlines()]
    commas = len(re.findall(r"\d+,\d\d(?!\d)", text))
    dots = len(re.findall(r"\d+\.\d\d(?!\d)", text))
    patterns = GRAMMAR_SETS[1 if dots > commas else 2 if commas and dots else 0]
    nodes = [lex_line(i, line, patterns, allow_ocr3=True) for i, line in enumerate(lines)]

    begin, end, currency, total_seen, total, meta = _body_bounds(nodes)
    body = nodes[begin:end]
    if not body or any(node.has_tax_marker for node in body):
        return None
    schema = build_schema(nodes, end)
    score = _layout_score(nodes, begin, end, currency, total_seen, total, meta, schema)
    if score < _MIN_LAYOUT_SCORE or not any(
        node.has_decimal_money or node.role == "count" for node in body
    ):
        return None

    parsed = _assemble_structural_items(_clean_names(body, columns), schema)
    if len(parsed.lines) < 2:
        return None
    read = sum(node.cents or 0 for node in body if node.cents is not None)
    total = printed_total(total)
    missing = (
        AmountMissing(total - read) if total is not None and 0 < read < total else parsed.missing
    )
    return ParsedReceipt(parsed.lines, missing, total)
