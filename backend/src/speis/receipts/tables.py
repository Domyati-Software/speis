"""Columnar invoice and order table reader using a single-pass header-led block scanner.
Pure: no database, no network, no food catalog, no store names."""

import re
from collections import Counter
from typing import Literal, NamedTuple

from speis.receipts.amounts import AMOUNT_ANY, CURR_SYM, HEADER_META, amount_cents
from speis.receipts.lines import ParsedReceipt, ReceiptLine, bought, named, receipt_text, units
from speis.receipts.verify import printed_total

type CellKind = Literal["money", "pct", "int", "tax"]

# The words a column header is made of, by the role of the column.
_ROLE_WORDS: dict[str, str] = {
    "pos": r"\bpos(?:ition)?\b\.?",
    "name": r"\b(?:artikel|bezeichnung|produkt|product|item|description|beschreibung)\b",
    "qty": r"\b(?:menge|anzahl|quantity|qty|stückzahl)\b",
    "vat": r"\b(?:mwst|ust|vat|steuersatz|tax)\b",
    "unit": (
        r"\b(?:einzelpreis|stückpreis|bruttostückpreis|unit\s+price"
        r"|netto(?:preis|betrag)?|net(?:\s+amount)?)\b"
    ),
    "total": (
        r"\b(?:gesamt(?:preis|betrag)?|betrag|brutto(?:betrag|preis|summe)?"
        r"|gross|price|preis|zwischensumme|subtotal|summe|total|amount)\b"
    ),
}
_ROLES = {role: re.compile(words, re.I) for role, words in _ROLE_WORDS.items()}
# What is left of a header that wraps: more role words, a bracketed qualifier, a unit sign.
_ROLE_WORD = re.compile(
    "|".join(_ROLE_WORDS.values()) + r"|\b(?:gross|net)\b|\([^)]*\)|[%/.]", re.I
)
# One trailing cell of a row, read from the right: an amount, a tax rate, a count or a tax code.
_CELL = re.compile(
    rf"(?:^|(?<=\s))(?:"
    rf"(?P<money>{CURR_SYM}\s?{AMOUNT_ANY}|{AMOUNT_ANY}(?:\s?{CURR_SYM})?)"
    rf"|(?P<pct>\d{{1,2}}(?:[.,]\d)?\s?%)"
    rf"|(?P<int>-?\d{{1,3}})"
    rf"|(?P<tax>[A-D](?:/[A-D])?)"
    rf")\s*$"
)
# A tax rate and a count that text extraction joined into one word: "7.0%20".
_RATE_COUNT = re.compile(r"(?:^|(?<=\s))(?P<pct>\d{1,2}(?:[.,]\d)?%)(?P<int>\d{1,3})\s*$")
_TAX_INCLUDED = r"(?:incl|inkl)\.?\s*(?:vat|mwst)\.?"
_QUALIFIER = rf"(?:in\s+{CURR_SYM}|{CURR_SYM}|brutto|{_TAX_INCLUDED}|\({_TAX_INCLUDED}\))"
_TABLE_TOTAL = re.compile(
    rf"(?i)(?:gesamt(?:summe|betrag|preis)?|summe|total|endsumme|endbetrag|rechnungsbetrag"
    rf"|zahlbetrag|zu\s+zahlen|grand\s+total|amount\s+due)"
    rf"(?:\s+{_QUALIFIER})*\s*:?\s*(?P<amount>(?:{CURR_SYM}\s?)?{AMOUNT_ANY}(?:\s?{CURR_SYM})?)"
)
# A line that sums others: never a row, never part of a name.
_SUMMARY = re.compile(
    r"(?i)^(?:zwischensumme|subtotal|übertrag|netto\w*|(?:summe|gesamt|total)\s+netto\b"
    r"|net\s+(?:total|amount)\b"
    r"|umsatzsteuer|mehrwertsteuer|mwst|ust|vat|zzgl\.?\s+\d|inkl\.?\s+\d|davon|enthaltene)"
)
# A summary line whose amount is aggregate net (without a per-rate tax percentage on the line).
_NET_SUMMARY = re.compile(
    rf"(?i)^(?:netto(?:gesamt|betrag|summe|warenwert)?|(?:summe|gesamt|total)\s+netto"
    rf"|net\s+(?:total|amount))\s*:?\s*"
    rf"(?P<amount>(?:{CURR_SYM}\s?)?{AMOUNT_ANY}(?:\s?{CURR_SYM})?)$"
)
# A summary line whose amount is tax that the rows do not yet contain.
_TAX_ADDED = re.compile(
    rf"(?i)^(?:zzgl\.?|umsatzsteuer|mehrwertsteuer|mwst|ust|vat)\b.*?"
    rf"(?P<amount>{AMOUNT_ANY})(?:\s?{CURR_SYM})?$"
)
# Page furniture between two pages of rows: never the first half of a wrapped name.
_FURNITURE = re.compile(
    r"(?i)\b(?:iban|bic|www\.|https?:|seite\s+\d|page\s+\d|hrb\s+\d)|:\s*$"
    r"|^(?:asin|sku|ean|gtin|art\.?-?nr\.?)\s*[:#]\s*\S+$"
)
# A charge or a deposit, not goods. `bought` already drops deposits and coupons by prefix.
_CHARGE = re.compile(
    r"(?i)^(?:zzgl\.?\s+)?(?:(?:einweg|mehrweg)?pfand|leergut|liefer(?:gebühr|ung|kosten|pauschale)"
    r"|delivery|service\s?fee|servicegebühr|versand(?:kosten)?|shipping|porto"
    r"|bearbeitungsgebühr|(?:klein|minder)mengenzuschlag|trinkgeld|tip)\b"
    # A packaging word starts a goods name too ("Verpackung beschädigt - ..."): only the whole name.
    r"|^(?:zzgl\.?\s+)?(?:(?:kühl|isolier)?verpackung(?:spauschale|skosten)?"
    r"|kühl(?:pauschale|versand)|packaging(?:\s+fee)?)\W*(?:\d{1,2}(?:[.,]\d)?\s?%\W*)?$"
)
_LEAD = re.compile(r"^(\d{1,3})\s+(?=\S)")
_MAX_MERGED_BLOCKS = 10


class _Cell(NamedTuple):
    kind: CellKind
    raw: str
    cents: int | None = None
    number: float | None = None


class _Cells(NamedTuple):
    """The trailing cells of a line, with the text left of them. `raw` is kept so a cell that
    turns out to belong to the name can go back to it."""

    rest: str
    items: tuple[_Cell, ...]

    @property
    def kinds(self) -> tuple[CellKind, ...]:
        return tuple(cell.kind for cell in self.items)

    @property
    def last_cents(self) -> int | None:
        return next((cell.cents for cell in reversed(self.items) if cell.cents is not None), None)

    def without(self, count: int) -> "_Cells":
        name = " ".join([self.rest, *(cell.raw for cell in self.items[:count])]).strip()
        return _Cells(name, self.items[count:])


class _Summary(NamedTuple):
    rows_before: int
    cents: int
    line_index: int


class _Row(NamedTuple):
    name: str
    qty: int
    total: int
    full: bool
    net: int | None


class _Block(NamedTuple):
    roles: frozenset[str]
    entries: list[tuple[_Cells, tuple[str, ...]]]
    totals: list[_Summary]
    taxes: list[_Summary]
    nets: list[_Summary]
    text_start: int
    text_end: int


def header_roles(line: str) -> frozenset[str]:
    """The column roles a table header line names, or none when the line is no table header."""
    if re.search(AMOUNT_ANY, line):
        return frozenset()
    roles = frozenset(role for role, pattern in _ROLES.items() if pattern.search(line))
    counted = (roles & {"qty", "vat"}) and (roles & {"unit", "total"})
    return roles if counted and len(roles - {"pos"}) >= 3 else frozenset()


def _split_cells(line: str, *, joined_count: bool = False) -> _Cells:
    """`joined_count` reads a rate and a count joined into one word, for a table with a count
    and a rate column, as long as no other rate, count or tax code was read to the right of it."""
    parsed: list[_Cell] = []
    seen_kinds: set[CellKind] = set()
    rest = line
    while True:
        found = _CELL.search(rest)
        if found is None:
            joined = _RATE_COUNT.search(rest) if joined_count else None
            if joined is None or seen_kinds & {"pct", "int", "tax"}:
                break
            rate, count = joined["pct"], joined["int"]
            parsed[:0] = [
                _Cell("pct", rate, number=float(rate.rstrip("%").replace(",", "."))),
                _Cell("int", count, cents=int(count)),
            ]
            seen_kinds |= {"pct", "int"}
            rest = rest[: joined.start()].rstrip()
            continue
        kind = found.lastgroup
        if kind not in ("money", "pct", "int", "tax"):
            break
        # A table has one count, one rate and one tax code per row. A second one to the left
        # is the end of the name: "Cola Zero 6", "Type 550", a fee "- 7.0%".
        if kind != "money" and kind in seen_kinds:
            break
        raw = found[kind]
        if kind == "money":
            cell = _Cell("money", raw, cents=amount_cents(raw))
        elif kind == "pct":
            cell = _Cell("pct", raw, number=float(raw.rstrip("% ").replace(",", ".")))
        elif kind == "int":
            cell = _Cell("int", raw, cents=int(raw))
        else:
            cell = _Cell("tax", raw)
        seen_kinds.add(kind)
        parsed.insert(0, cell)
        rest = rest[: found.start()].rstrip()
    return _Cells(rest, tuple(parsed))


def _is_subsequence(short: tuple[CellKind, ...], full: tuple[CellKind, ...]) -> bool:
    remaining = iter(full)
    return all(kind in remaining for kind in short)


def _row_amounts(cells: _Cells, lead: int | None) -> tuple[int, int, int | None] | None:
    """`(count, line total, optional line net)` of a row whose own arithmetic holds, or None."""
    moneys: list[int] = []
    count: int | None = None
    rate: float | None = None
    for cell in cells.items:
        if cell.kind == "money" and cell.cents is not None:
            moneys.append(cell.cents)
        elif cell.kind == "int" and cell.cents is not None:
            count = cell.cents
        elif cell.kind == "pct" and cell.number is not None:
            rate = cell.number
    total = moneys[-1]
    # None of something costs nothing: the count was misread, and dropping the row would hide it.
    if count == 0 and total > 0:
        return None
    if len(moneys) == 1:
        return (count if count is not None else lead or 1), total, None
    if count is None and all(amount == 0 for amount in moneys):
        return 1, 0, None
    one = moneys[-2]
    is_net_gross = rate is not None and abs(one * (100 + rate) - total * 100) <= 100 + rate
    if count is not None and count * one == total:
        return count, total, (one if is_net_gross else None)
    if lead is not None and lead * one == total:
        return lead, total, (one if is_net_gross else None)
    # A net amount beside its gross: the net is the gross without tax, rounded to the cent.
    if is_net_gross:
        return (count if count is not None else 1), total, one
    if count is None and one * total > 0 and total % one == 0:
        return total // one, total, None
    return None


def _parse_table_rows(
    entries: list[tuple[_Cells, tuple[str, ...]]], roles: frozenset[str]
) -> list[_Row] | None:
    if not entries:
        return None
    goods = [
        cells
        for cells, _ in entries
        if not _CHARGE.match(cells.rest) and (cells.last_cents is None or cells.last_cents >= 0)
    ]
    modal = Counter(c.kinds for c in (goods or [c for c, _ in entries])).most_common(1)[0][0]
    # A name may end in something that reads as a cell ("... Type 550", "Vitamin C", a fee
    # "- 7.0%"): what is left of the table's own columns goes back to the name. A row may
    # leave a column empty, as a fee without a count does.
    trimmed: list[tuple[_Cells, tuple[str, ...]]] = []
    for cells, above in entries:
        extra = next(
            (
                n
                for n in range(len(cells.items))
                if any(cell.kind == "money" for cell in cells.items[n:])
                and _is_subsequence(cells.kinds[n:], modal)
            ),
            None,
        )
        if extra is None:
            return None
        trimmed.append((cells.without(extra), above))

    def lead_of(cells: _Cells, above: tuple[str, ...]) -> int | None:
        found = _LEAD.match(above[0] if above else cells.rest)
        return int(found[1]) if found else None

    leads = [lead_of(cells, above) for cells, above in trimmed]
    numbered = "pos" in roles or (
        len(leads) >= 3 and all(lead == n for n, lead in enumerate(leads, start=1))
    )
    lead_counts = not numbered and "int" not in modal and "qty" in roles

    rows: list[_Row] = []
    for (cells, above), lead in zip(trimmed, leads, strict=True):
        amounts = _row_amounts(cells, lead if lead_counts else None)
        if amounts is None:
            return None
        parts = [*above, cells.rest]
        if lead is not None and (numbered or lead_counts):
            parts[0] = _LEAD.sub("", parts[0], count=1)
        name = " ".join(" ".join(parts).split())
        rows.append(_Row(name, amounts[0], amounts[1], cells.kinds == modal, amounts[2]))
    return rows


def _table_items(rows: list[_Row], *, gross: bool) -> list[ReceiptLine]:
    items: list[ReceiptLine] = []
    for row in rows:
        if row.qty <= 0 or row.total < 0 or not named(row.name) or _CHARGE.match(row.name):
            continue
        text = receipt_text(row.name)
        if not bought(text, ""):
            continue
        # A net row's gross price is not printed, so none is claimed.
        price = (round(row.total / row.qty) or None) if gross else None
        items.append(ReceiptLine(text, row.name, units(row.qty), price))
    return items


def _has_joined_counts(header: str, lines: list[str]) -> bool:
    """Whether the rows below `header` print their count joined to their tax rate ("7.0%20"),
    rather than before a name that ends in the same form: "2 Schokolade 70%100"."""
    if not {"qty", "vat"} <= header_roles(header):
        return False
    joined = [line for line in lines if _split_cells(line) != _split_cells(line, joined_count=True)]
    leads = [int(found[1]) if (found := _LEAD.match(line)) else None for line in joined]
    if not joined or None in leads or _ROLES["pos"].search(header):
        return bool(joined)
    # Numbers that start every row count it, unless they number the rows below a header that does
    # not start with the count.
    firsts = {role: m.start() for role, words in _ROLES.items() if (m := words.search(header))}
    numbered = [int(found[1]) for line in lines if (found := _LEAD.match(line))]
    return min(firsts, key=lambda role: firsts[role]) != "qty" and numbered == list(
        range(1, len(numbered) + 1)
    )


def has_unread_counts(lines: list[str]) -> bool:
    """Whether a table that did not reconcile prints counts joined to their rates. A reader of
    single lines takes them for a part of the name."""
    return any(_has_joined_counts(line, lines[i + 1 :]) for i, line in enumerate(lines))


def _scan_block(lines: list[str], start: int, end: int, text_start: int) -> _Block:
    roles = header_roles(lines[start])
    joined_count = _has_joined_counts(lines[start], lines[start + 1 : end])
    entries: list[tuple[_Cells, tuple[str, ...]]] = []
    totals: list[_Summary] = []
    taxes: list[_Summary] = []
    nets: list[_Summary] = []
    pending: list[str] = []
    in_header = True
    for idx in range(start + 1, end):
        line = lines[idx]
        if in_header and line and _ROLE_WORD.sub("", line).strip() == "":
            continue
        in_header = False
        if not line:
            pending.clear()
            continue
        if found := _TABLE_TOTAL.fullmatch(line):
            totals.append(_Summary(len(entries), amount_cents(found["amount"]), idx))
            pending.clear()
            continue
        if _SUMMARY.match(line):
            if added := _TAX_ADDED.fullmatch(line):
                taxes.append(_Summary(len(entries), amount_cents(added["amount"]), idx))
            elif not re.search(r"\d\s*%", line) and (net_m := _NET_SUMMARY.fullmatch(line)):
                nets.append(_Summary(len(entries), amount_cents(net_m["amount"]), idx))
            pending.clear()
            continue
        cells = _split_cells(line, joined_count=joined_count)
        if any(cell.kind == "money" for cell in cells.items):
            entries.append((cells, tuple(pending)))
            pending.clear()
        elif _FURNITURE.search(line) or HEADER_META.search(line) or not named(line):
            pending.clear()
        else:
            pending.append(line)
            del pending[:-3]
    return _Block(roles, entries, totals, taxes, nets, text_start, end)


def _reconcile_blocks(blocks: list[_Block]) -> ParsedReceipt | None:
    entries: list[tuple[_Cells, tuple[str, ...]]] = []
    totals: list[_Summary] = []
    taxes: list[_Summary] = []
    nets: list[_Summary] = []
    totals_from_last = 0
    for block in blocks:
        offset = len(entries)
        totals_from_last = len(totals)
        entries.extend(block.entries)
        totals.extend(_Summary(offset + s.rows_before, s.cents, s.line_index) for s in block.totals)
        taxes.extend(_Summary(offset + s.rows_before, s.cents, s.line_index) for s in block.taxes)
        nets.extend(_Summary(offset + s.rows_before, s.cents, s.line_index) for s in block.nets)
    if not entries or not totals:
        return None
    # A multi-block merge must reconcile on a total printed in the final block so an earlier
    # standalone invoice cannot swallow an unreconciled block after it.
    if len(blocks) > 1:
        totals = totals[totals_from_last:]
        if not totals:
            return None
    roles = blocks[0].roles
    rows_by_end: dict[int, list[_Row] | None] = {}
    # Prefer the largest reconciling prefix so a multi-page invoice's grand total beats a subtotal.
    for total in sorted(totals, key=lambda s: (-s.rows_before, s.line_index)):
        if total.cents <= 0 or total.rows_before == 0:
            continue
        if total.rows_before not in rows_by_end:
            rows_by_end[total.rows_before] = _parse_table_rows(entries[: total.rows_before], roles)
        seen = rows_by_end[total.rows_before]
        if seen is None:
            continue
        tax_lines = [s.cents for s in taxes if s.rows_before <= total.rows_before]
        tax = sum(tax_lines)
        net_lines = [s.cents for s in nets if s.rows_before <= total.rows_before]
        net_summary = net_lines[-1] if net_lines else None
        for used in ([row for row in seen if row.full], seen):
            listed = sum(row.total for row in used)
            if not (used and (listed == total.cents or (tax and listed + tax == total.cents))):
                continue
            gross = listed == total.cents
            if net_summary is not None:
                if tax_lines and abs(net_summary + tax - total.cents) > 1:
                    continue
                if gross:
                    if (
                        all(row.net is not None for row in used)
                        and abs(sum(row.net for row in used if row.net is not None) - net_summary)
                        > 1
                    ):
                        continue
                elif abs(listed - net_summary) > 1:
                    continue
            if items := _table_items(used, gross=gross):
                return ParsedReceipt(items, total_cents=printed_total(total.cents))
    return None


def parse_table_sections(lines: list[str]) -> tuple[list[tuple[ParsedReceipt, str]], bool]:
    """Parse header-led blocks once in linear time, returning `(sections, had_unreconciled)`.
    Every line belongs to exactly one section, including lines printed below a total."""
    headers = [i for i, line in enumerate(lines) if header_roles(line)]
    if not headers:
        return [], False
    blocks = [
        _scan_block(
            lines,
            headers[k],
            headers[k + 1] if k + 1 < len(headers) else len(lines),
            0 if k == 0 else headers[k],
        )
        for k in range(len(headers))
    ]
    self_reads = [_reconcile_blocks([block]) for block in blocks]
    sections: list[tuple[ParsedReceipt, str]] = []
    had_unreconciled = False
    i = 0
    while i < len(blocks):
        matched: tuple[ParsedReceipt, int] | None = None
        limit = min(len(blocks), i + _MAX_MERGED_BLOCKS)
        # Only attempt multi-block merges across blocks that do not reconcile on their own.
        merge_ends = [j for j in range(i + 1, limit) if self_reads[j] is None and blocks[j].totals]
        for j in reversed(merge_ends):
            if (receipt := _reconcile_blocks(blocks[i : j + 1])) is not None:
                matched = (receipt, j)
                break
        if matched is None and (self_read := self_reads[i]) is not None:
            matched = (self_read, i)
        if matched is not None:
            receipt, end_block = matched
            section_text = "\n".join(lines[blocks[i].text_start : blocks[end_block].text_end])
            sections.append((receipt, section_text))
            i = end_block + 1
            continue
        if blocks[i].entries:
            had_unreconciled = True
        i += 1
    return sections, had_unreconciled
