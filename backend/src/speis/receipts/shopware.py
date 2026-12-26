"""Shopware 6 PDF invoice rules. Pure: no database, no network."""

import re
from decimal import Decimal

from speis.receipts.lines import (
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    bought,
    gross_unit_cents,
    named,
    receipt_text,
    stripped,
    units,
)

_CANCELLATION = re.compile(
    r"^(?:Storno(?:-Nr\.?)?|Gutschrift(?:-Nr\.?)?|Credit\s+note|Cancellation)\b",
    re.I,
)
_HEADER = re.compile(
    r"^(?P<pos>Pos\.\s+)?"
    r"(?:"
    r"Prod\.-Nr\.\s+Produkt\s*/\s*Dienst\s+Anzahl\s+USt\.\s+Stückpreis"
    r"|Product\s+no\.\s+Product\s*/\s*Service\s+Quantity\s+Tax\s+Unit\s+price"
    r")\b"
)
_SUBHEADER = re.compile(
    r"^(?:(?:Gesamt|Total)\s+)?(?:Exkl\.\s*MwSt\.|Inkl\.\s*MwSt\.|Excl\.\s*VAT|Incl\.\s*VAT)$"
    r"|^(?:Gesamt|Total)$",
    re.I,
)
_NET_MARKER = re.compile(r"\b(?:Exkl\.\s*MwSt\.|Excl\.\s*VAT)", re.I)
_FOOTER = re.compile(
    r"^(?:"
    r"Gewählte\s+Zahlungsart:"
    r"|Gewählte\s+Versandart:"
    r"|Selected\s+payment\s+method:"
    r"|Selected\s+shipping\s+method:"
    r"|Die\s+Ware\s+bleibt"
    r"|Leistungsdatum\b"
    r"|Gesamtsumme\b"
    r"|Zwischensumme\b"
    r"|Lieferadresse\b"
    r"|Kunden-Nr\."
    r"|Bestell-Nr\."
    r"|Net\s+total\b"
    r"|Subtotal\b"
    r"|Total\s*(?:\(net\)\s*)?:"
    r")",
    re.I,
)
_PAGE_NUMBER = re.compile(r"^(?:Seite|Page)\s+\d+\s*/\s*\d+$", re.I)
_TAX_ONLY = re.compile(r"^\d+(?:[.,]\d+)?\s*%$")
_CURRENCY = r"(?:€|EUR\b)"
_DECIMAL = r"(?:\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})"
_MONEY = rf"(?:-?{_DECIMAL}\s*{_CURRENCY}|(?:-\s*{_CURRENCY}\s*|{_CURRENCY}\s*-?\s*){_DECIMAL})"
_METRICS = re.compile(
    rf"(?P<qty>\d+)\s+(?P<vat>\d+(?:[.,]\d+)?)\s*%\s+"
    rf"(?P<unit>{_MONEY})\s+(?P<total>{_MONEY})"
)
_SINGLE_ROW = re.compile(rf"(?P<label>.+?)\s+{_METRICS.pattern}")
_PRICES_ONLY = re.compile(rf"(?P<unit>{_MONEY})\s+(?P<total>{_MONEY})")
_POS_PREFIX = re.compile(r"^\d+\s+")
_VARIANT = re.compile(r"^[^:]{1,40}:\s+\S")
_SHIPPING_OR_FEE = (
    "versandkosten",
    "shipping",
    "liefergebühr",
    "servicegebühr",
    "mindestbestellwert",
)


def parse_shopware(text: str) -> ParsedReceipt:
    """The bought items of a standard Shopware 6 PDF invoice."""
    lines = stripped(text)
    if any(_CANCELLATION.match(line) for line in lines):
        raise NotAReceipt

    header_idx: int | None = None
    has_pos = False
    for i, line in enumerate(lines):
        if match := _HEADER.match(line):
            header_idx = i
            has_pos = bool(match["pos"])
            break
    if header_idx is None:
        raise NotAReceipt

    prices_are_net = bool(_NET_MARKER.search(lines[header_idx]))
    idx = header_idx + 1
    while idx < len(lines) and (not lines[idx] or _SUBHEADER.fullmatch(lines[idx])):
        if _NET_MARKER.search(lines[idx]):
            prices_are_net = True
        idx += 1

    rows: list[ReceiptLine] = []
    pending: list[str] = []
    in_page_break = False
    for line in lines[idx:]:
        if not line:
            continue
        if _HEADER.match(line):
            in_page_break = False
            pending = []
            continue
        if in_page_break:
            continue
        if _PAGE_NUMBER.fullmatch(line):
            in_page_break = True
            pending = []
            continue
        if _FOOTER.match(line):
            break
        if _SUBHEADER.fullmatch(line) or _TAX_ONLY.fullmatch(line):
            continue
        if match := _METRICS.fullmatch(line):
            if pending:
                label = _join_pending(pending)
                pending = []
                if item := _build_line(
                    label, match, has_pos=has_pos, prices_are_net=prices_are_net
                ):
                    rows.append(item)
        elif match := _SINGLE_ROW.fullmatch(line):
            pending = []
            if item := _build_line(
                match["label"], match, has_pos=has_pos, prices_are_net=prices_are_net
            ):
                rows.append(item)
        elif _PRICES_ONLY.fullmatch(line):
            pending = []
        else:
            pending.append(line)

    if not rows:
        raise NotAReceipt
    return ParsedReceipt(rows)


def _join_pending(parts: list[str]) -> str:
    kept = [parts[0], *(part for part in parts[1:] if not _VARIANT.match(part))]
    return " ".join(kept)


def _build_line(
    raw_label: str,
    metrics: re.Match[str],
    *,
    has_pos: bool,
    prices_are_net: bool,
) -> ReceiptLine | None:
    label = " ".join(raw_label.split())
    if has_pos:
        label = _POS_PREFIX.sub("", label, count=1)

    tokens = label.split(None, 1)
    if len(tokens) == 2 and any(char.isdigit() for char in tokens[0]) and named(tokens[1]):
        label = tokens[1]

    if not named(label) or label.lower().startswith(_SHIPPING_OR_FEE):
        return None

    qty = int(metrics["qty"])
    if qty <= 0:
        return None

    unit_price = _parse_decimal(metrics["unit"])
    total_price = _parse_decimal(metrics["total"])
    if unit_price < 0 or total_price <= 0:
        return None

    key = receipt_text(label)
    if not bought(key, metrics["total"].lstrip()):
        return None

    vat = Decimal(metrics["vat"].replace(",", ".")) if prices_are_net else None
    clamped_price = gross_unit_cents(unit_price, vat)
    item = ReceiptLine(key, label, units(qty), clamped_price)
    return item if prices_are_net else item.priced(int(total_price * 100))


def _parse_decimal(raw: str) -> Decimal:
    cleaned = re.sub(r"EUR|[€\s]", "", raw)
    if "." in cleaned and "," in cleaned:
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        cleaned = cleaned.replace(",", ".")
    return Decimal(cleaned)
