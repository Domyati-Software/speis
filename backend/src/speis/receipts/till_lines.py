"""Line lexer and token patterns for store-agnostic till receipts. Pure: no database, no network,
no food catalog, no store names."""

import re
from typing import Literal, NamedTuple

from speis.barcodes.rules import is_valid_barcode
from speis.receipts.amounts import (
    CURR_SYM,
    CURR_WORD,
    HEADER_META,
    MONEY_ANY,
    NOISE,
    NUMBER_ANY,
    amount_cents,
)
from speis.receipts.lines import TAX_WORD, named

type LineRole = Literal[
    "empty",
    "void_hdr",
    "banner",
    "tax",
    "noise",
    "subtotal",
    "total",
    "payment",
    "count",
    "currency",
    "item",
    "meta",
    "discount_hdr",
    "name",
]


class LineNode(NamedTuple):
    line_index: int
    raw: str
    role: LineRole
    name: str | None = None
    cents: int | None = None
    misread_cents: int | None = None
    price_tail_digits: str | None = None
    times: int | None = None
    unit_price: int | None = None
    has_tax_marker: bool = False
    has_tax_code: bool = False
    fuzzy_total: bool = False
    has_decimal_money: bool = False
    raw_name_unstripped: str | None = None

    @property
    def percent_rate(self) -> int | None:
        if not self.name:
            return None
        if match := _PERCENT_DISCOUNT.match(self.name):
            rate = int(match[1])
            return rate if 1 <= rate <= 99 else None
        return None

    @property
    def discount_hint(self) -> bool:
        return self.percent_rate is not None or bool(
            self.name and _DISCOUNT_ROOTS.search(self.name)
        )


class GrammarPatterns(NamedTuple):
    item: re.Pattern[str]
    item_ocr3: re.Pattern[str]
    count_line: re.Pattern[str]
    lead_qty: tuple[re.Pattern[str], re.Pattern[str]]


_TIMES = r"[xX*×]"  # noqa: RUF001
_FUZZY_TARGETS = (
    "summe",
    "endsumme",
    "endbetrag",
    "gesamt",
    "gesamtbetrag",
    "gesamtsumme",
    "total",
)

_TOTAL_EXACT = re.compile(
    rf"(?i:(?P<sub>zwischen)?summe|end(?:summe|betrag)|gesamt(?:summe|betrag|preis)?|total"
    rf"|zu\s+zahlen|rechnungsbetrag)\b"
    rf"(?:\s+(?i:in\s+(?:EUR|CHF|USD|GBP)|EUR|CHF|USD|GBP|PREIS|\(incl\.?\s*VAT\)|\(inkl\.?\s*MwSt\.?\)))?"
    rf"[\s:]*?(?P<amount>{MONEY_ANY}|-?{NUMBER_ANY}){NOISE}"
)
_TOTAL_LABEL_ONLY = re.compile(
    rf"^(?i:(?P<sub>zwischen)?summe|end(?:summe|betrag)|gesamt(?:summe|betrag|preis)?|total"
    rf"|zu\s+zahlen)\b"
    rf"(?:\s+(?:{CURR_SYM}|preis))*[\s:]*$",
    re.I,
)
STANDALONE_MONEY = re.compile(rf"^(?P<amount>{MONEY_ANY}|{NUMBER_ANY}){NOISE}$")

_PAYMENT = re.compile(
    r"(?i)\b(?:mastercard|visa|ec-?karte|kartenzahlung|girocard|amex|bar|rückgeld"
    r"|geg\.|zahlung|apple\s*pay|paypal)\b"
)
_BANNER = re.compile(
    r"(?i)(?:k\W?u\W?n\W?d\W?e\W?n\W?b\W?e\W?l\W?e\W?g|cardholder\s+receipt|kundenbeleg)"
)
# Against a digit a currency belongs to a price: `3,387€`.
_CURRENCY_HDR = re.compile(rf"^(?:.*\b)?(?<!\d)(?:{CURR_SYM})\s*$")
_VOID_HDR = re.compile(r"(?i)^\s*(?:zeilenstorno|storno|stornierung)\s*$")
_VAT_TABLE_HDR = re.compile(
    r"(?i)(?:\bmw?st-?satz\b|\bnetto\b.*\bbrutto\b|\bkz\s+mwst\b|\bust\b.*\bbetrag\b)"
)
_ITEM_COUNT_FOOTER = re.compile(r"(?i)^\d{1,3}\s+(?:artikel|items?|posten)\s*$")

_DISCOUNT_ROOTS = re.compile(
    r"(?i)(?<![^\W\d_])(?:coupon|rabatt|discount|gutschein|aktion|nachlass"
    r"|abzug|ersparnis|sparen|reduziert|sale|promo|sonderpreis|skonto)"
)
_PERCENT_DISCOUNT = re.compile(
    r"^(\d{1,2})\s*%\s+(?:ausverkauf|rabatt|discount|nachlass|abzug"
    r"|reduziert|sale|aktion|sparen|skonto)\b",
    re.I,
)
_BARCODE_LEAD = re.compile(r"^(\d{13}|\d{12}|\d{8})\s+(?!(?:\d+[.,]\d\d)(?:\s|$))(?=\S)")
_LEAD_COUNT = re.compile(rf"(?P<count>[1-9]\d?)\s*{_TIMES}\s+(?P<name>[^\W\d_]{{2}}.*)")
_TAX_LINE = re.compile(
    rf"{TAX_WORD.pattern}|(?:[A-Z]\s*)?\d{{1,2}}(?:[.,]\d)?\s*%\s*:|.*\d(?:[.,]\d)?\s?%\s+\d"
)
_TAX_CODE_TAIL = re.compile(r"(?:\s*\*?[A-E]|\s*[*-]\d|(?<=[€$£])\d)$")
# A deposit label may carry its unit deposit (`Pfand MW 1x0,15`) ahead of the line amount.
_TRAILING_NOISE_DIGITS = re.compile(r"^(?P<base>.+?)\s{2,}(?P<junk>[1-9]{3,4})$")
_TRAILING_TWO_DIGITS = re.compile(r"^(?P<name>.+?)\s{2,}(?P<tail>\d{2})$")
# A crease over a price drops its comma or draws a stroke before the currency: `209 €`, `1 99 €`,
# `3,38/€`, `3,387€`.
_CREASED_PRICE = re.compile(
    rf"^(?P<name>.+?)\s{{2,}}(?P<amount>\d{{1,3}}[.,]\d\d(?=[\d/|\\]\s*{CURR_SYM}$)"
    rf"|\d{{1,3}} ?\d\d(?=\s*{CURR_SYM}$))"
)
# `Pfand` whose `f` OCR misread or lost, alone or with its count: `Prand  Ax`. At the amount of
# one deposit its last letter may be misread too: `Prana  Ax`.
_MISREAD_DEPOSIT = re.compile(r"(?i)P\w?AN(?:(?P<d>D)|\w)(?:\s+\w?[x×*]\W?)?")  # noqa: RUF001
_ONE_DEPOSIT = (8, 15, 25)
_NET = re.compile(r"(?i)\bnetto(?:betrag|summe)?\b")
_PAYMENT_AMOUNT = re.compile(rf"(?P<amount>{MONEY_ANY}|-?{NUMBER_ANY})")


def strip_barcode(text: str) -> str:
    """Drop a leading valid EAN/UPC barcode when OCR printed it before the product name."""
    if (barcode := _BARCODE_LEAD.match(text)) and is_valid_barcode(barcode[1]):
        return text[barcode.end() :]
    return text


def clean_name(text: str) -> str | None:
    """Return `text` without any leading barcode when it still names a product, else None."""
    stripped_name = strip_barcode(text)
    return stripped_name if named(stripped_name) else None


def lead_count(name: str, cents: int) -> tuple[int, str] | None:
    """The count and the name of `5 x Brunch`, printed without the price of one, when the count
    divides the amount. A digit after the count makes it a pack: `4 x 100g Joghurt`."""
    if (match := _LEAD_COUNT.fullmatch(name)) and cents % int(match["count"]) == 0:
        return int(match["count"]), match["name"]
    return None


def is_currency_header(node: LineNode) -> bool:
    """True for a standalone currency column header such as `EUR` above the price column."""
    return node.role == "currency" or (
        node.role == "meta"
        and bool(CURR_WORD.search(node.raw))
        and not re.search(NUMBER_ANY, node.raw)
    )


def standalone_total(nodes: list[LineNode], index: int) -> int | None:
    """Read a total amount printed on the line right after a bare `Summe` label."""
    if index + 1 < len(nodes) and (match := STANDALONE_MONEY.fullmatch(nodes[index + 1].raw)):
        return amount_cents(match["amount"])
    return None


def total_of_net_and_tax(nodes: list[LineNode], index: int) -> int | None:
    """The total of a bare `Gesamt` label whose amount OCR lost, from the VAT amount and the net
    amount below it. A receipt with several VAT rates prints several, none of them its total."""
    below = [node for node in nodes[index + 1 :] if node.cents is not None]
    tax = [node.cents for node in below if TAX_WORD.search(node.raw)]
    net = [node.cents for node in below if _NET.search(node.raw) and not TAX_WORD.search(node.raw)]
    match tax, net:
        case [int(vat)], [int(before_tax)] if 0 < vat < before_tax:
            return before_tax + vat
    return None


def _edit_distance_1(a: str, b: str) -> bool:
    if a == b:
        return True
    la, lb = len(a), len(b)
    if abs(la - lb) > 1:
        return False
    if la == lb:
        diffs = [i for i in range(la) if a[i] != b[i]]
        if len(diffs) == 1:
            return True
        return (
            len(diffs) == 2
            and diffs[1] == diffs[0] + 1
            and a[diffs[0]] == b[diffs[1]]
            and a[diffs[1]] == b[diffs[0]]
        )
    short, long_ = (a, b) if la < lb else (b, a)
    i = j = skipped = 0
    while i < len(short) and j < len(long_):
        if short[i] == long_[j]:
            i += 1
            j += 1
        elif skipped == 0:
            skipped = 1
            j += 1
        else:
            return False
    return True


def _match_fuzzy_total(raw: str) -> tuple[int, bool] | None:
    match = re.match(
        rf"^(?P<label>[A-Za-zÄÖÜäöüß ]{{3,18}}?)\s+(?:{CURR_SYM}\s+)?"
        rf"(?P<amount>{MONEY_ANY}|{NUMBER_ANY}){NOISE}$",
        raw,
    )
    if not match:
        return None
    raw_label = " ".join(match["label"].split()).casefold()
    compact = re.sub(r"\s+", "", raw_label)
    for suf in ("eur", "chf", "usd", "gbp", "preis"):
        if compact.endswith(suf) and len(compact) - len(suf) >= 4:
            compact = compact[: -len(suf)]
            if raw_label.endswith(f" {suf}"):
                raw_label = raw_label[: -(len(suf) + 1)].rstrip()
            elif raw_label.endswith(suf):
                raw_label = raw_label[: -len(suf)].rstrip()
    if len(compact) < 4:
        return None
    for target in _FUZZY_TARGETS:
        if compact == target:
            return amount_cents(match["amount"]), raw_label != target
        if _edit_distance_1(compact, target):
            return amount_cents(match["amount"]), True
    return None


def _grammar_patterns(point: str) -> GrammarPatterns:
    amount = rf"(?<![\d.,])(?:{MONEY_ANY}|-?\d+{point}\d\d(?!\d))"
    count = (
        rf"(?P<count>\d+)\s*(?:Stk|St)?\.?\s*{_TIMES}\s*\.?\s*(?P<price>{amount})"
        rf"|(?P<price2>{amount})\s*{_TIMES}\s*(?P<count2>\d*)"
    )
    weight = rf"\d+{point}\d{{3}}\s*kg(?:\(N\))?(?:\s*{_TIMES}\s*{amount}/kg)?"
    price_token = rf"(?<![\d.,])(?<!\d[xX])(?:{MONEY_ANY}|-?{NUMBER_ANY})(?=[A-E]?[.,*:|]?(?:\s|$))"
    name = rf"(?P<name>(?:(?i:pfand)\s+{NUMBER_ANY})?(?:(?!{price_token}).)*?)"
    tax_tail = r"(?:\s*\*?[A-E]|\s*[A-Z]{2}|(?:\s+|\s*[*-]|(?<=[€$£]))\d)?"
    item = rf"{name}(?:(?:^|\s+)(?:{count}|{weight}))?\s*(?P<amount>{amount}){tax_tail}{NOISE}"
    item_ocr3 = rf"(?P<name>.+?)\s+(?P<base>-?\d+{point}\d\d)[860]{NOISE}"
    lead_qty_price = (
        rf"^(?P<count>\d{{1,3}})\s*{_TIMES}\s*(?P<unit>{amount})\s+(?P<name>.+?)"
        rf"\s+(?P<amount>{amount}){tax_tail}{NOISE}"
    )
    lead_qty_twocol = (
        rf"^(?P<count>\d{{1,3}})\s*{_TIMES}\s+(?P<name>.+?)"
        rf"\s+(?P<unit>{amount})\s+(?P<amount>{amount}){tax_tail}{NOISE}"
    )
    return GrammarPatterns(
        item=re.compile(item),
        item_ocr3=re.compile(item_ocr3),
        count_line=re.compile(count),
        lead_qty=(re.compile(lead_qty_price), re.compile(lead_qty_twocol)),
    )


# German decimal comma first: `0.33` in `SPEZI 0.33L` is a size. Mixed mark last for OCR.
GRAMMAR_SETS = (
    _grammar_patterns(","),
    _grammar_patterns(r"\."),
    _grammar_patterns(r"[.,]"),
)


def _lex_lead_qty(index: int, raw: str, pat: GrammarPatterns) -> LineNode | None:
    for pattern in pat.lead_qty:
        if not (match := pattern.fullmatch(raw)):
            continue
        cnt = int(match["count"])
        unit_p = amount_cents(match["unit"])
        total_c = amount_cents(match["amount"])
        raw_nm = match["name"]
        if cnt > 0 and total_c > 0 and cnt * unit_p == total_c and not _TAX_LINE.match(raw_nm):
            return LineNode(
                index,
                raw,
                "item",
                name=clean_name(raw_nm),
                raw_name_unstripped=raw_nm,
                cents=total_c,
                times=cnt,
                unit_price=unit_p,
                has_tax_code=bool(_TAX_CODE_TAIL.search(raw)),
                has_decimal_money=True,
            )
    return None


def _lex_item(index: int, raw: str, pat: GrammarPatterns) -> LineNode | None:
    if not (match := pat.item.fullmatch(raw)):
        return None
    raw_nm = match["name"]
    amt = amount_cents(match["amount"])
    if (deposit := _MISREAD_DEPOSIT.fullmatch(raw_nm)) and (deposit["d"] or amt in _ONE_DEPOSIT):
        raw_nm = "Pfand"
    cnt_s = match["count"] or match["count2"]
    prc_s = match["price"] or match["price2"]
    cnt = int(cnt_s) if cnt_s else None
    unit_p = amount_cents(prc_s) if prc_s else None
    if cnt is None and unit_p and amt > 0 and amt % unit_p == 0:
        cnt = amt // unit_p
    tax_mark = bool(_TAX_LINE.match(raw_nm))
    return LineNode(
        index,
        raw,
        "tax" if tax_mark else "item",
        name=clean_name(raw_nm),
        raw_name_unstripped=raw_nm,
        cents=amt,
        times=cnt,
        unit_price=unit_p,
        has_tax_marker=tax_mark,
        has_tax_code=bool(_TAX_CODE_TAIL.search(raw)),
        has_decimal_money=True,
    )


def _lex_control_line(index: int, raw: str, pat: GrammarPatterns) -> LineNode | None:
    """Recognize structural headers, totals, payment rows, and count-only lines."""
    if _VOID_HDR.fullmatch(raw):
        return LineNode(index, raw, "void_hdr")
    if _BANNER.search(raw):
        return LineNode(index, raw, "banner")
    if _VAT_TABLE_HDR.search(raw):
        return LineNode(index, raw, "tax", has_tax_marker=True)
    if _ITEM_COUNT_FOOTER.fullmatch(raw):
        return LineNode(index, raw, "noise")
    if match := _TOTAL_EXACT.fullmatch(raw):
        return LineNode(
            index, raw, "subtotal" if match["sub"] else "total", cents=amount_cents(match["amount"])
        )
    if match := _TOTAL_LABEL_ONLY.fullmatch(raw):
        return LineNode(index, raw, "subtotal" if match["sub"] else "total")
    if _PAYMENT.search(raw):
        pm = _PAYMENT_AMOUNT.search(raw)
        return LineNode(
            index, raw, "payment", cents=abs(amount_cents(pm["amount"])) if pm else None
        )
    if fuzzy := _match_fuzzy_total(raw):
        amt, is_fuzzy = fuzzy
        return LineNode(index, raw, "total", cents=amt, fuzzy_total=is_fuzzy)
    if match := pat.count_line.fullmatch(raw):
        cnt = match["count"] or match["count2"]
        prc = match["price"] or match["price2"]
        if cnt:
            return LineNode(
                index,
                raw,
                "count",
                times=int(cnt),
                unit_price=amount_cents(prc) if prc else None,
            )
        return LineNode(index, raw, "noise")
    if _CURRENCY_HDR.fullmatch(raw) and not re.search(NUMBER_ANY, raw):
        return LineNode(index, raw, "currency")
    return None


def _mended(raw: str) -> str | None:
    """The priced row without the stray digits after its price or the crease over it."""
    if match := _TRAILING_NOISE_DIGITS.fullmatch(raw):
        return match["base"].rstrip()
    if TAX_WORD.search(raw) or _TAX_LINE.match(raw):
        return None
    if match := _CREASED_PRICE.match(raw):
        cents = amount_cents(match["amount"])
        return f"{match['name']}  {cents // 100},{cents % 100:02d} €"
    return None


def _lex_fallback(index: int, raw: str, pat: GrammarPatterns, *, allow_ocr3: bool) -> LineNode:
    """Recognize OCR-damaged priced lines, metadata, tax lines, and bare product names."""
    if (mended := _mended(raw)) is not None:
        inner = lex_line(index, mended, pat, allow_ocr3=allow_ocr3)
        if inner.role == "count":
            return inner._replace(raw=raw)
        if inner.role == "item" and inner.cents is not None:
            return inner._replace(
                raw=raw,
                role="name",
                cents=None,
                misread_cents=inner.cents,
                has_tax_code=False,
            )
    if allow_ocr3 and (match := pat.item_ocr3.fullmatch(raw)):
        base_nm = clean_name(match["name"])
        if base_nm and not _TAX_LINE.match(match["name"]):
            return LineNode(
                index,
                raw,
                "name",
                name=base_nm,
                raw_name_unstripped=match["name"],
                misread_cents=amount_cents(match["base"]),
            )
    if HEADER_META.search(raw):
        return LineNode(index, raw, "meta", name=raw)
    if _TAX_LINE.match(raw):
        return LineNode(index, raw, "tax", has_tax_marker=True)
    if (match := _TRAILING_TWO_DIGITS.fullmatch(raw)) and (base_nm := clean_name(match["name"])):
        return LineNode(
            index,
            raw,
            "name",
            name=base_nm,
            raw_name_unstripped=match["name"],
            price_tail_digits=match["tail"],
        )
    if re.search(r"(?i)coupon-?ersparnis|insgesamt.*gespart", raw):
        return LineNode(index, raw, "discount_hdr")
    if nm := clean_name(raw):
        return LineNode(index, raw, "name", name=nm, raw_name_unstripped=raw)
    return LineNode(index, raw, "noise")


def lex_line(index: int, raw: str, pat: GrammarPatterns, *, allow_ocr3: bool) -> LineNode:
    """Classify one line in precedence order: control markers -> lead-qty items -> priced items ->
    OCR-damaged/name fallbacks."""
    if not raw:
        return LineNode(index, raw, "empty")
    return (
        _lex_control_line(index, raw, pat)
        or _lex_lead_qty(index, raw, pat)
        or _lex_item(index, raw, pat)
        or _lex_fallback(index, raw, pat, allow_ocr3=allow_ocr3)
    )
