"""Parse embedded ZUGFeRD / Factur-X XML from receipt PDFs. Pure: no database, no network."""

import re
import xml.etree.ElementTree as ET
from collections.abc import Sequence
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Literal

from speis.receipts.lines import _SKIPPED, ReceiptLine, merged, named, receipt_text, units
from speis.receipts.pdf import MAX_XML_BYTES
from speis.receipts.stores import OTHER, STORE_NAMES, StoreReceipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS

# Standard ZUGFeRD / Factur-X / XRechnung attachment basenames, tried before generic `.xml`.
_PREFERRED_FILENAMES = ("factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml")

# UN/ECE Recommendation 20 mass, volume, and length codes: bought as one weighed/measured item.
_WEIGHED_UNITS = frozenset({"KGM", "GRM", "LTR", "MLT", "MTR", "CMT", "TNE", "HGM", "DLT", "CLT"})

# UNTDID 1001 credit notes (which carry positive amounts in EN 16931) and cancellations.
_NON_PURCHASE_TYPE_CODES = frozenset({"261", "262", "381", "384"})

# Specific store names that may appear alongside a parent group name (Nahkauf on REWE tills,
# HOFER alongside ALDI SÜD) must be checked first.
_STORE_ORDER = ("nahkauf", "hofer")


def _build_store_patterns() -> tuple[tuple[str, re.Pattern[str]], ...]:
    ordered_keys = [
        *[key for key in _STORE_ORDER if key in STORE_NAMES],
        *[key for key in STORE_NAMES if key not in _STORE_ORDER],
    ]
    patterns: list[tuple[str, re.Pattern[str]]] = []
    for key in ordered_keys:
        display = STORE_NAMES[key]
        terms = {key, display}
        alternatives = "|".join(re.escape(term) for term in sorted(terms, key=len, reverse=True))
        patterns.append((key, re.compile(rf"\b(?:{alternatives})\b", re.IGNORECASE)))
    return tuple(patterns)


_STORE_PATTERNS = _build_store_patterns()


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _children(elem: ET.Element, *names: str) -> list[ET.Element]:
    wanted = set(names)
    return [child for child in elem if _local(child.tag) in wanted]


def _first_child(elem: ET.Element, *names: str) -> ET.Element | None:
    wanted = set(names)
    for child in elem:
        if _local(child.tag) in wanted:
            return child
    return None


def _text(elem: ET.Element | None) -> str | None:
    if elem is None or elem.text is None:
        return None
    stripped = elem.text.strip()
    return stripped or None


def _decimal(elem: ET.Element | None) -> Decimal | None:
    raw = _text(elem)
    if raw is None:
        return None
    try:
        value = Decimal(raw)
    except InvalidOperation:
        return None
    return value if value.is_finite() else None


def _detect_store(seller_name: str | None) -> str:
    if not seller_name:
        return OTHER
    for store, pattern in _STORE_PATTERNS:
        if pattern.search(seller_name):
            return store
    return OTHER


def _unit_price_from(agreement: ET.Element | None) -> Decimal | None:
    if agreement is None:
        return None
    for price_tag in ("NetPriceProductTradePrice", "GrossPriceProductTradePrice"):
        price_elem = _first_child(agreement, price_tag)
        if price_elem is None:
            continue
        charge = _decimal(_first_child(price_elem, "ChargeAmount"))
        if charge is None:
            continue
        basis_elem = _first_child(price_elem, "BasisQuantity")
        if basis_elem is not None:
            basis = _decimal(basis_elem)
            if basis is None or basis <= 0:
                continue
        else:
            basis = Decimal(1)
        return charge / basis
    return None


def _vat_rate_from(settlement: ET.Element | None) -> Decimal | None:
    if settlement is None:
        return None
    tax = _first_child(settlement, "ApplicableTradeTax")
    if tax is None:
        return None
    rate = _decimal(_first_child(tax, "RateApplicablePercent", "ApplicablePercent"))
    if rate is not None and rate >= 0:
        return rate
    return None


def _parse_line(item: ET.Element) -> ReceiptLine | Literal["skip"] | None:
    """Parse one `IncludedSupplyChainTradeLineItem`.

    Returns:
        `ReceiptLine` when the line is a bought item.
        `"skip"` when the line should be skipped (unnamed, refund, deposit, discount).
        `None` when the line is missing required price or count, signaling fallback to visual PDF.
    """
    product = _first_child(item, "SpecifiedTradeProduct")
    name = _text(_first_child(product, "Name")) if product is not None else None
    if not name or not named(name):
        return "skip"

    delivery = _first_child(item, "SpecifiedLineTradeDelivery", "SpecifiedSupplyChainTradeDelivery")
    qty_elem = _first_child(delivery, "BilledQuantity") if delivery is not None else None
    qty = _decimal(qty_elem)
    if qty is None:
        return None
    if qty <= 0:
        return "skip"

    unit_code = (qty_elem.get("unitCode") or "").strip().upper() if qty_elem is not None else ""
    weighed = unit_code in _WEIGHED_UNITS or qty != qty.to_integral_value()
    count = 1 if weighed else units(int(min(qty, MAX_UNITS)))

    agreement = _first_child(
        item, "SpecifiedLineTradeAgreement", "SpecifiedSupplyChainTradeAgreement"
    )
    settlement = _first_child(
        item, "SpecifiedLineTradeSettlement", "SpecifiedSupplyChainTradeSettlement"
    )
    summation = (
        _first_child(
            settlement,
            "SpecifiedTradeSettlementLineMonetarySummation",
            "SpecifiedTradeSettlementMonetarySummation",
        )
        if settlement is not None
        else None
    )
    line_total = (
        _decimal(_first_child(summation, "LineTotalAmount")) if summation is not None else None
    )
    net_unit = _unit_price_from(agreement)

    if line_total is None and net_unit is None:
        return None
    if (line_total is not None and line_total <= 0) or (net_unit is not None and net_unit <= 0):
        return "skip"

    key = receipt_text(name)
    if key.startswith(_SKIPPED):
        return "skip"

    if line_total is not None:
        net = line_total if weighed else line_total / qty
    else:
        assert net_unit is not None
        net = net_unit * qty if weighed else net_unit

    rate = _vat_rate_from(settlement)
    gross = net * (Decimal(1) + rate / Decimal(100)) if rate is not None else net
    price_cents = int((gross * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    if not 0 < price_cents <= MAX_UNIT_PRICE_CENTS:
        return None

    return ReceiptLine(text=key, name=name, units=count, unit_price_cents=price_cents)


def parse_zugferd(xml_bytes: bytes) -> StoreReceipt | None:
    """Parse a ZUGFeRD 1.0 / 2.x or Factur-X XML document into a `StoreReceipt`.

    Returns `None` when the XML is unsafe, malformed, not ZUGFeRD/Factur-X, uses a non-EUR
    currency (to avoid misrepresenting foreign amounts as EUR cents), has no line items (e.g.
    MINIMUM / BASIC WL), or has a line item missing a valid count or price.
    """
    if len(xml_bytes) > MAX_XML_BYTES:
        return None
    lowered = xml_bytes.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        return None

    try:
        root = ET.fromstring(xml_bytes)
    except (ET.ParseError, ValueError):
        return None

    if _local(root.tag) not in {"CrossIndustryInvoice", "CrossIndustryDocument"}:
        return None

    doc = _first_child(root, "ExchangedDocument", "HeaderExchangedDocument")
    if doc is not None:
        type_code = _text(_first_child(doc, "TypeCode"))
        if type_code in _NON_PURCHASE_TYPE_CODES:
            return None

    transaction = _first_child(
        root, "SupplyChainTradeTransaction", "SpecifiedSupplyChainTradeTransaction"
    )
    if transaction is None:
        return None

    header_settlement = _first_child(
        transaction, "ApplicableHeaderTradeSettlement", "ApplicableSupplyChainTradeSettlement"
    )
    if header_settlement is not None:
        currency = _text(_first_child(header_settlement, "InvoiceCurrencyCode"))
        if currency is not None and currency.upper() != "EUR":
            return None

    header_agreement = _first_child(
        transaction, "ApplicableHeaderTradeAgreement", "ApplicableSupplyChainTradeAgreement"
    )
    seller = (
        _first_child(header_agreement, "SellerTradeParty") if header_agreement is not None else None
    )
    seller_name = _text(_first_child(seller, "Name")) if seller is not None else None
    store = _detect_store(seller_name)

    raw_items = _children(transaction, "IncludedSupplyChainTradeLineItem")
    if not raw_items:
        return None

    lines: list[ReceiptLine] = []
    try:
        for item in raw_items:
            parsed = _parse_line(item)
            if parsed is None:
                return None
            if isinstance(parsed, ReceiptLine):
                lines.append(parsed)
    except (ValueError, InvalidOperation):
        return None

    if not lines:
        return None
    return StoreReceipt(merged(lines), None, store=store)


def _attachment_priority(name: str) -> int:
    basename = name.rsplit("/", 1)[-1].rsplit("\\", 1)[-1].lower()
    try:
        return _PREFERRED_FILENAMES.index(basename)
    except ValueError:
        return len(_PREFERRED_FILENAMES)


def parse_zugferd_attachments(attachments: Sequence[tuple[str, bytes]]) -> StoreReceipt | None:
    """Try embedded `.xml` attachments in ZUGFeRD filename priority order and return the first
    valid `StoreReceipt`, or `None` if none yields a complete receipt."""
    if not attachments:
        return None
    ordered = sorted(
        enumerate(attachments), key=lambda pair: (_attachment_priority(pair[1][0]), pair[0])
    )
    for _, (_, payload) in ordered:
        receipt = parse_zugferd(payload)
        if receipt is not None:
            return receipt
    return None
