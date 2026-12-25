"""Wholesale net-price table reader whose rows reconcile per VAT rate and against the gross total.
Pure: no database, no network, no food catalog, no store names."""

import re
from collections import defaultdict
from decimal import Decimal
from typing import NamedTuple

from speis.receipts.amounts import NOISE, NUMBER_ANY, amount_cents
from speis.receipts.lines import (
    AMOUNT,
    ParsedReceipt,
    ReceiptLine,
    bought,
    gross_unit_cents,
    named,
    receipt_text,
    units,
)
from speis.receipts.verify import printed_total

_EURO = r"(?:€|EUR\b)"
_MONEY = rf"(?:-\s*{_EURO}\s*|{_EURO}\s*-?\s*){NUMBER_ANY}|-?{NUMBER_ANY}\s*{_EURO}"
_NET_TOTAL = re.compile(
    rf"(?i:(?P<sub>zwischen)?summe|endsumme|gesamt\w*|total|zu\s+zahlen)\b"
    rf"[^\d-]*?(?P<amount>{_MONEY}|-?{NUMBER_ANY}){NOISE}"
)
_TABLE_HEADER_PARTS = (
    re.compile(r"\b(?:bezeichnung|artikel)\b", re.I),
    re.compile(r"\b(?:gtin|ean|art\.?-?nr\.?)\b", re.I),
    re.compile(r"\b(?:menge|anzahl)\b", re.I),
    re.compile(r"\b(?:einzel\w*preis|einzel\b.*\bpreis|warenwert|gesamt\w*)\b", re.I),
    re.compile(r"\b(?:vp|vpe|pack|inhalt)\b", re.I),
)
_NET_DEC = r"\d+,\d{2,3}"
_RATE = r"\d+(?:,\d+)?"
# `2 1 GL 4,190 8,38 7,0 %`: qty, content, pack unit, net unit price, net total, VAT rate.
_QTY_PACK_METRICS = re.compile(
    rf"(?P<qty>\d+)\s+(?P<content>\d+)\s+[A-Z]{{2,3}}(?:\s+[A-Z])?\s+"
    rf"(?P<unit>{_NET_DEC})\s+(?P<total>{AMOUNT})\s+(?P<vat>{_RATE})\s*%$"
)
# `ST 1,690 1 1,69 2 3,38 B 1,690`: unit, unit price, content, pack price, qty, net total, tax code.
_PACK_PRICE_METRICS = re.compile(
    rf"[A-Z]{{2,3}}\s+{_NET_DEC}\s+\d+\s+"
    rf"(?P<pack_price>{AMOUNT})\s+(?P<qty>\d+)\s+(?P<total>{AMOUNT})\s+"
    rf"(?P<tax>[A-D])\s+{_NET_DEC}(?:\s+[A-Z*])?$"
)
_ROW_PREFIX = re.compile(
    r"^(?:(?:\+\s*)?\d{4,8}\.\d\s+(?:\d{6,14}\s+)?|\d{1,3}\s+\d{6,14}\s+)(?=\S)"
)
_DIVIDER = re.compile(r"^(?:[-=_*]{3,}.*|\*+\s+\S.*)$")
_VAT_RATE_ROW = re.compile(
    rf"^(?P<rate>{_RATE})\s*%\s+(?:{AMOUNT}\s+)*"
    rf"(?P<net>{AMOUNT})\s+(?P<vat>{AMOUNT})\s+(?P<gross>{AMOUNT})$"
)
_VAT_CODE_ROW = re.compile(
    rf"^(?:[A-ZÄÖÜa-zäöüß]+:\s+)?(?P<net>{AMOUNT})\s+"
    rf"(?P<code>[A-D])\s*=\s*(?P<rate>{_RATE})\s*%\s+"
    rf"(?P<vat>{AMOUNT})\s+(?P<gross>{AMOUNT})$"
)
_BARE_TOTAL = re.compile(rf"(?i:eur|€)\s*(?P<amount>{NUMBER_ANY})")


class _NetRow(NamedTuple):
    name: str
    qty: int
    total_cents: int
    tax_key: str


class _VatEntry(NamedTuple):
    tax_key: str
    rate: Decimal
    net_cents: int
    gross_cents: int


def _table_header_span(texts: list[str], index: int) -> int:
    """Return 1 or 2 when `texts[index:]` forms a wholesale table header, else 0."""
    for span in (1, 2):
        if index + span > len(texts):
            continue
        joined = " ".join(texts[index : index + span])
        if all(part.search(joined) for part in _TABLE_HEADER_PARTS):
            return span
    return 0


def _strip_row_prefix(text: str) -> tuple[str, bool]:
    if match := _ROW_PREFIX.match(text):
        return text[match.end() :].strip(), True
    return text, False


def _norm_rate(raw: str) -> Decimal:
    return Decimal(raw.replace(",", ".")).normalize()


def _parse_net_metrics(line: str) -> _NetRow | None:
    """Parse trailing wholesale metrics when pack or piece multiplication matches the net total."""
    if match := _PACK_PRICE_METRICS.search(line):
        qty = int(match["qty"])
        pack_cents = amount_cents(match["pack_price"])
        total_cents = amount_cents(match["total"])
        if qty <= 0 or abs(qty * pack_cents - total_cents) > 1:
            return None
        return _NetRow(line[: match.start()].strip(), qty, total_cents, match["tax"])
    if match := _QTY_PACK_METRICS.search(line):
        qty = int(match["qty"])
        content = int(match["content"])
        unit = Decimal(match["unit"].replace(",", "."))
        total_cents = amount_cents(match["total"])
        per_pack = round(qty * unit * 100)
        per_piece = round(qty * content * unit * 100)
        if qty <= 0 or (abs(per_pack - total_cents) > 1 and abs(per_piece - total_cents) > 1):
            return None
        return _NetRow(
            line[: match.start()].strip(), qty, total_cents, str(_norm_rate(match["vat"]))
        )
    return None


def _parse_vat_entry(line: str) -> _VatEntry | None:
    match = _VAT_RATE_ROW.fullmatch(line) or _VAT_CODE_ROW.fullmatch(line)
    if match is None:
        return None
    net, vat, gross = (
        amount_cents(match["net"]),
        amount_cents(match["vat"]),
        amount_cents(match["gross"]),
    )
    if net + vat != gross:
        return None
    rate = _norm_rate(match["rate"])
    key = match["code"] if "code" in match.re.groupindex else str(rate)
    return _VatEntry(key, rate, net, gross)


def _gross_total_cents(line: str) -> int | None:
    if (match := _NET_TOTAL.fullmatch(line)) and not match["sub"]:
        return amount_cents(match["amount"])
    if match := _BARE_TOTAL.fullmatch(line):
        return amount_cents(match["amount"])
    return None


def _reconcile_net_table(
    rows: list[_NetRow], vat_entries: list[_VatEntry], gross: int
) -> ParsedReceipt | None:
    if len(rows) < 2:
        return None
    row_nets: dict[str, int] = defaultdict(int)
    for row in rows:
        row_nets[row.tax_key] += row.total_cents
    vat_nets: dict[str, int] = defaultdict(int)
    rates: dict[str, Decimal] = {}
    for entry in vat_entries:
        vat_nets[entry.tax_key] += entry.net_cents
        rates[entry.tax_key] = entry.rate
    if row_nets != vat_nets:
        return None
    items: list[ReceiptLine] = []
    for row in rows:
        if row.total_cents <= 0 or not bought(row.name, ""):
            continue
        net_unit = Decimal(row.total_cents) / Decimal(100 * row.qty)
        price = gross_unit_cents(net_unit, rates[row.tax_key])
        items.append(ReceiptLine(row.name, row.name, units(row.qty), price))
    return ParsedReceipt(items, total_cents=printed_total(gross)) if items else None


def parse_net_table(texts: list[str]) -> ParsedReceipt | None:
    """Wholesale net-price table whose rows reconcile per VAT rate and against the gross total."""
    header_end = next(
        (i + span for i in range(len(texts)) if (span := _table_header_span(texts, i))),
        None,
    )
    if header_end is None:
        return None

    rows: list[_NetRow] = []
    vat_entries: list[_VatEntry] = []
    pending: list[str] = []
    idx = header_end
    while idx < len(texts):
        line = texts[idx]
        idx += 1
        if not line or _DIVIDER.fullmatch(line):
            pending.clear()
            continue
        if span := _table_header_span(texts, idx - 1):
            pending.clear()
            idx += span - 1
            continue
        if vat_entries and (gross := _gross_total_cents(line)) is not None:
            if gross == sum(entry.gross_cents for entry in vat_entries):
                return _reconcile_net_table(rows, vat_entries, gross)
            continue
        if entry := _parse_vat_entry(line):
            pending.clear()
            vat_entries.append(entry)
            continue
        if parsed := _parse_net_metrics(line):
            raw_label = parsed.name
            if raw_label:
                pending.clear()
                label, _ = _strip_row_prefix(raw_label)
            elif pending:
                label = " ".join(pending)
                pending.clear()
            else:
                continue
            name = receipt_text(label)
            if named(name):
                rows.append(_NetRow(name, parsed.qty, parsed.total_cents, parsed.tax_key))
            continue
        stripped_label, has_prefix = _strip_row_prefix(line)
        if has_prefix and named(stripped_label):
            pending = [stripped_label]
        elif pending and named(line):
            pending.append(line)
    return None
