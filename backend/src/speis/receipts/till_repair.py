"""Bounded, arithmetic-verified OCR repairs for till tapes. Pure: no database, no network,
no food catalog, no store names."""

from speis.receipts.lines import ParsedReceipt
from speis.receipts.till_items import ReceiptSchema, checked_items, try_direct
from speis.receipts.till_lines import LineNode


def try_shift_repair(
    body: list[LineNode], total: int, schema: ReceiptSchema
) -> ParsedReceipt | None:
    """Realign a price column shifted up one row by a crease (e.g. a lone `2,49 A` above
    `Butter 0,99 A` followed by an unpriced `Brot`)."""
    for top, line in enumerate(body):
        if line.cents is None or line.name is not None:
            continue
        bottom = top + 1
        while (
            bottom < len(body) and body[bottom].cents is not None and body[bottom].name is not None
        ):
            bottom += 1
        if bottom == top + 1:
            continue
        shifted = list(body[:top])
        if bottom < len(body) and body[bottom].role == "name" and body[bottom].cents is None:
            for k in range(top + 1, bottom + 1):
                prev, cur = body[k - 1], body[k]
                shifted.append(
                    cur._replace(role="item", cents=prev.cents, has_tax_code=prev.has_tax_code)
                )
            shifted.extend(body[bottom + 1 :])
        elif bottom == len(body) and body[bottom - 1].cents == total:
            for k in range(top + 1, bottom):
                prev, cur = body[k - 1], body[k]
                shifted.append(
                    cur._replace(role="item", cents=prev.cents, has_tax_code=prev.has_tax_code)
                )
        else:
            continue
        if receipt := try_direct(shifted, total, None, schema):
            return receipt
    return None


def try_misread_amounts_repair(
    body: list[LineNode],
    total: int,
    subtotal: tuple[int, int] | None,
    schema: ReceiptSchema,
) -> ParsedReceipt | None:
    """Apply trailing-digit OCR corrections (`Milch 1,198` -> `1,19` or `Bier 1,50  123` -> `1,50`)
    when the repaired amounts reconcile directly against the printed total."""
    repaired = [
        node._replace(role="item", cents=node.misread_cents)
        if node.cents is None and node.misread_cents is not None
        else node
        for node in body
    ]
    if repaired == body:
        return None
    return try_direct(repaired, total, subtotal, schema)


def try_partial_price_recovery(
    body: list[LineNode], total: int, schema: ReceiptSchema
) -> ParsedReceipt | None:
    """Recover one truncated price from a payment-confirmed total when the trailing cent digits
    match (e.g. `CAESARSALAT  99` where `total - known` ends in `99`)."""
    if total not in schema.payment_amounts:
        return None
    start = 0
    for i, node in enumerate(body):
        if node.role in ("currency", "meta"):
            start = i + 1
    zone = [node for node in body[start:] if node.role in ("item", "name")]
    if len(zone) < 2 or any(node.has_tax_marker for node in body[start:]):
        return None
    missing = [node for node in zone if node.cents is None]
    if len(missing) != 1 or not missing[0].price_tail_digits:
        return None
    target = missing[0]
    known = sum(node.cents for node in zone if node.cents is not None)
    delta = total - known
    if not (1 <= delta <= total) or not f"{delta:02d}".endswith(target.price_tail_digits or ""):
        return None
    repaired = [
        node._replace(role="item", cents=delta) if node.line_index == target.line_index else node
        for node in body
    ]
    return checked_items(repaired, start, schema)
