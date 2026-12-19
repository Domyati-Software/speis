"""Parse embedded ZUGFeRD / Factur-X XML from receipt PDFs. Pure: no database, no network."""

import re
import xml.etree.ElementTree as ET
from collections.abc import Sequence
from decimal import Decimal, InvalidOperation

from speis.receipts.lines import (
    ReceiptLine,
    bought,
    gross_unit_cents,
    merged,
    named,
    receipt_text,
    units,
)
from speis.receipts.pdf import MAX_XML_BYTES
from speis.receipts.stores import OTHER, STORE_NAMES, StoreReceipt
from speis.stock.apply import MAX_UNITS

# Standard ZUGFeRD / Factur-X / XRechnung attachment basenames, tried before generic `.xml`.
_PREFERRED_FILENAMES = ("factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml")

# UN/ECE Recommendation 20 mass, volume, and length codes: bought as one weighed/measured item.
_WEIGHED_UNITS = frozenset({"KGM", "GRM", "LTR", "MLT", "MTR", "CMT", "TNE", "HGM", "DLT", "CLT"})

# UNTDID 1001 credit notes (which carry positive amounts in EN 16931) and cancellations.
_NON_PURCHASE_TYPE_CODES = frozenset({"261", "262", "381", "384"})

# Specific store names that may appear alongside a parent group name (Nahkauf on REWE tills,
# HOFER alongside ALDI SÜD) must be checked first.
_STORE_ORDER = ("nahkauf", "hofer")


class _IncompleteLine(Exception):
    """A line item lacks a valid count or price, so visual PDF parsing should take over."""


def _build_store_patterns() -> tuple[tuple[str, re.Pattern[str]], ...]:
    ordered_keys = [
        *[key for key in _STORE_ORDER if key in STORE_NAMES],
        *[key for key in STORE_NAMES if key not in _STORE_ORDER],
    ]
    patterns: list[tuple[str, re.Pattern[str]]] = []
    for key in ordered_keys:
        terms = {key, STORE_NAMES[key]}
        alternatives = "|".join(re.escape(term) for term in sorted(terms, key=len, reverse=True))
        patterns.append((key, re.compile(rf"\b(?:{alternatives})\b", re.IGNORECASE)))
    return tuple(patterns)


_STORE_PATTERNS = _build_store_patterns()


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _children(elem: ET.Element, *names: str) -> list[ET.Element]:
    wanted = set(names)
    return [child for child in elem if _local(child.tag) in wanted]


def _find(elem: ET.Element | None, *steps: str | tuple[str, ...]) -> ET.Element | None:
    current = elem
    for step in steps:
        if current is None:
            return None
        wanted = {step} if isinstance(step, str) else set(step)
        current = next((child for child in current if _local(child.tag) in wanted), None)
    return current


def _text(elem: ET.Element | None) -> str | None:
    if elem is None or elem.text is None:
        return None
    return elem.text.strip() or None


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
    for price_tag in ("NetPriceProductTradePrice", "GrossPriceProductTradePrice"):
        price_elem = _find(agreement, price_tag)
        charge = _decimal(_find(price_elem, "ChargeAmount"))
        if charge is None:
            continue
        basis_elem = _find(price_elem, "BasisQuantity")
        if basis_elem is None:
            return charge
        basis = _decimal(basis_elem)
        if basis is not None and basis > 0:
            return charge / basis
    return None


def _vat_rate_from(settlement: ET.Element | None) -> Decimal | None:
    rate = _decimal(
        _find(settlement, "ApplicableTradeTax", ("RateApplicablePercent", "ApplicablePercent"))
    )
    return rate if rate is not None and rate >= 0 else None


def _parse_line(item: ET.Element) -> ReceiptLine | None:
    """Parse one `IncludedSupplyChainTradeLineItem`. Returns `None` for non-bought lines
    (unnamed, refund, deposit, discount), or raises `_IncompleteLine` when count or price is
    missing so visual PDF parsing takes over."""
    name = _text(_find(item, "SpecifiedTradeProduct", "Name"))
    if not name or not named(name):
        return None

    qty_elem = _find(
        item,
        ("SpecifiedLineTradeDelivery", "SpecifiedSupplyChainTradeDelivery"),
        "BilledQuantity",
    )
    qty = _decimal(qty_elem)
    if qty is None:
        raise _IncompleteLine
    if qty <= 0:
        return None

    unit_code = (qty_elem.get("unitCode") or "").strip().upper() if qty_elem is not None else ""
    weighed = unit_code in _WEIGHED_UNITS or qty != qty.to_integral_value()
    count = 1 if weighed else units(int(min(qty, MAX_UNITS)))

    agreement = _find(item, ("SpecifiedLineTradeAgreement", "SpecifiedSupplyChainTradeAgreement"))
    settlement = _find(
        item, ("SpecifiedLineTradeSettlement", "SpecifiedSupplyChainTradeSettlement")
    )
    line_total = _decimal(
        _find(
            settlement,
            (
                "SpecifiedTradeSettlementLineMonetarySummation",
                "SpecifiedTradeSettlementMonetarySummation",
            ),
            "LineTotalAmount",
        )
    )
    net_unit = _unit_price_from(agreement)

    if line_total is not None:
        if line_total <= 0 or (net_unit is not None and net_unit <= 0):
            return None
        net = line_total if weighed else line_total / qty
    elif net_unit is not None:
        if net_unit <= 0:
            return None
        net = net_unit * qty if weighed else net_unit
    else:
        raise _IncompleteLine

    key = receipt_text(name)
    if not bought(key, ""):
        return None

    price_cents = gross_unit_cents(net, _vat_rate_from(settlement))
    if price_cents is None:
        raise _IncompleteLine

    return ReceiptLine(text=key, name=name, units=count, unit_price_cents=price_cents)


def parse_zugferd(xml_bytes: bytes) -> StoreReceipt | None:
    """Parse a ZUGFeRD 1.0 / 2.x or Factur-X XML document into a `StoreReceipt`.

    Returns `None` when the XML is unsafe, malformed, not ZUGFeRD/Factur-X, a credit note or
    cancellation, uses a non-EUR currency, has no line items (e.g. MINIMUM / BASIC WL), or has
    a line item missing a valid count or price.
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

    type_code = _text(_find(root, ("ExchangedDocument", "HeaderExchangedDocument"), "TypeCode"))
    if type_code in _NON_PURCHASE_TYPE_CODES:
        return None

    transaction = _find(
        root, ("SupplyChainTradeTransaction", "SpecifiedSupplyChainTradeTransaction")
    )
    if transaction is None:
        return None

    currency = _text(
        _find(
            transaction,
            ("ApplicableHeaderTradeSettlement", "ApplicableSupplyChainTradeSettlement"),
            "InvoiceCurrencyCode",
        )
    )
    if currency is not None and currency.upper() != "EUR":
        return None

    seller_name = _text(
        _find(
            transaction,
            ("ApplicableHeaderTradeAgreement", "ApplicableSupplyChainTradeAgreement"),
            "SellerTradeParty",
            "Name",
        )
    )
    raw_items = _children(transaction, "IncludedSupplyChainTradeLineItem")
    if not raw_items:
        return None

    try:
        lines = [line for item in raw_items if (line := _parse_line(item)) is not None]
    except (_IncompleteLine, ValueError, InvalidOperation):
        return None

    if not lines:
        return None
    return StoreReceipt(merged(lines), None, store=_detect_store(seller_name))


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
