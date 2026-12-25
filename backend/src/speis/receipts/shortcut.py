"""Structured receipt JSON posted by the iOS "Bon an Speis" shortcut. Pure: no database, no
network, no Litestar."""

import math
import re
import secrets
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

import msgspec

from speis.foods.product_text import fold
from speis.households.invites import ALPHABET
from speis.receipts.lines import (
    NotAReceipt,
    bought,
    fits_search_budget,
    receipt_text,
    units,
)
from speis.receipts.model_read import (
    Adjustment,
    Answer,
    AnswerLine,
    CompactAnswer,
    answered_receipt,
    parse_compact,
)
from speis.receipts.stores import OTHER, STORE_NAMES, ReceiptTooLarge, StoreReceipt
from speis.receipts.verify import MAX_TOTAL_CENTS

MAX_SHORTCUT_BYTES = 64 * 1024
MAX_RAW_LINES = 4_000
SHORTCUT_TOKEN_PREFIX = "sh-"
SHORTCUT_TOKEN_LENGTH = 26
SECRET_PATTERN = re.compile(
    rf"^{SHORTCUT_TOKEN_PREFIX}[0-9a-hjkmnp-tv-z]{{{SHORTCUT_TOKEN_LENGTH}}}$"
)

_FENCE = re.compile(r"```(?:[A-Za-z0-9_-]*)?\s*\n(.*?)\n?```", re.DOTALL)
_RTF_SKIP_DESTINATIONS = frozenset(
    {
        "fonttbl",
        "colortbl",
        "stylesheet",
        "info",
        "pict",
        "object",
        "header",
        "footer",
        "listtable",
        "listoverridetable",
    }
)
_CURRENCY = re.compile(r"(?i:\beur\b|€)")
_INT_STRING = re.compile(r"^[+-]?\d+$")
_SIMPLE_DECIMAL = re.compile(r"\d+(?:[.,]\d+)?")
_DE_GROUPED = re.compile(r"\d{1,3}(?:\.\d{3})+(?:,\d+)?")
_US_GROUPED = re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?")
_STORE_WORDS = {"interspar": "spar", "eurospar": "spar"}


def new_shortcut_token() -> str:
    """A personal link carries 130 random bits in Crockford base32."""
    return SHORTCUT_TOKEN_PREFIX + "".join(
        secrets.choice(ALPHABET.lower()) for _ in range(SHORTCUT_TOKEN_LENGTH)
    )


def _normalize_store(raw: object) -> str:
    if not isinstance(raw, str):
        return OTHER
    cleaned = re.sub(r"[^a-z0-9]+", " ", fold(raw)).strip()
    if cleaned in {"e center", "ecenter", "e aktiv markt"}:
        return "edeka"
    first = cleaned.partition(" ")[0]
    return first if first in STORE_NAMES else _STORE_WORDS.get(first, OTHER)


def _decimal_to_cents(value: Decimal) -> int | None:
    if not value.is_finite():
        return None
    cents = int((value * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return cents if abs(cents) <= MAX_TOTAL_CENTS else None


def _parse_eur_string(raw: str) -> int | None:
    text = _CURRENCY.sub("", raw).replace("\u2212", "-").strip()
    sign = text[:1] if text.startswith(("+", "-")) else ""
    text = text.removeprefix(sign).strip()
    if _SIMPLE_DECIMAL.fullmatch(text):
        normalized = text.replace(",", ".")
    elif _DE_GROUPED.fullmatch(text):
        normalized = text.replace(".", "").replace(",", ".")
    elif _US_GROUPED.fullmatch(text):
        normalized = text.replace(",", "")
    else:
        return None
    try:
        return _decimal_to_cents(Decimal(f"{sign}{normalized}"))
    except InvalidOperation:
        return None


def _parse_eur_cents(raw: object) -> int | None:
    """Parse a EUR amount (int, float, or string) into integer cents using Decimal."""
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        cents = raw * 100
        return cents if abs(cents) <= MAX_TOTAL_CENTS else None
    if isinstance(raw, float):
        if not math.isfinite(raw):
            return None
        try:
            return _decimal_to_cents(Decimal(str(raw)))
        except InvalidOperation:
            return None
    if isinstance(raw, str):
        return _parse_eur_string(raw)
    return None


def _parse_quantity(entry: dict[str, object]) -> int:
    raw: object = None
    for key in ("units", "quantity", "count"):
        if entry.get(key) is not None:
            raw = entry[key]
            break
    if isinstance(raw, bool) or raw is None:
        return 1
    if isinstance(raw, int):
        return units(raw) if raw >= 1 else 1
    if isinstance(raw, float):
        if math.isfinite(raw) and raw >= 1 and raw.is_integer():
            return units(int(raw))
        return 1
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.isascii() and stripped.isdigit() and len(stripped) <= 6:
            return units(int(stripped))
    return 1


def _parse_int_cents(raw: object) -> int | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if abs(raw) <= MAX_TOTAL_CENTS else None
    if isinstance(raw, str):
        stripped = raw.strip()
        if len(stripped) <= 15 and _INT_STRING.fullmatch(stripped):
            val = int(stripped)
            return val if abs(val) <= MAX_TOTAL_CENTS else None
    return None


def _search_name(entry: dict[str, object], printed: str) -> str | None:
    for key in ("english", "search_name", "translation", "name"):
        value = entry.get(key)
        if isinstance(value, str) and (candidate := value.strip()):
            return candidate if candidate.casefold() != printed.casefold() else None
    return None


_RTF_TOKEN = re.compile(
    r"\\([a-zA-Z]+)([+-]?[0-9]+)? ?|\\'([0-9a-fA-F]{2})|\\(\r\n|.)|([{}])|([^{}\\\r\n]+)",
    re.DOTALL,
)
_RTF_SYMBOLS = {
    "{": "{",
    "}": "}",
    "\\": "\\",
    "~": " ",
    "_": "-",
    "\r": "\n",
    "\n": "\n",
    "\r\n": "\n",
}
_RTF_WORDS = {"par": "\n", "line": "\n", "tab": "\t"}


def _unwrap_rtf(text: str) -> str:
    """Read Shortcuts' RTF, respecting group-local destinations and Unicode fallback lengths."""
    if not text.startswith("{\\rtf"):
        return text
    out: list[str] = []
    stack: list[tuple[int, bool]] = []
    uc, skip = 1, False
    fallback = 0
    for token in _RTF_TOKEN.finditer(text):
        word, param, byte, symbol, brace, run = token.groups()
        if brace:
            fallback = 0
            if brace == "{":
                stack.append((uc, skip))
            elif stack:
                uc, skip = stack.pop()
        elif word in _RTF_SKIP_DESTINATIONS or symbol == "*":
            skip = True
        elif skip:
            continue
        elif word in ("uc", "u") and param is not None:
            if len(param) > 10:
                raise NotAReceipt
            code = int(param)
            if word == "uc":
                uc = max(0, code)
                continue
            fallback = uc
            if code < 0:
                code += 65536
            if 0 <= code <= 0x10FFFF:
                out.append(chr(code))
        elif word:
            out.append(_RTF_WORDS.get(word, ""))
        else:
            if byte:
                run = bytes.fromhex(byte).decode("cp1252", errors="replace")
            elif symbol:
                run = _RTF_SYMBOLS.get(symbol, "")
            out.append(run[fallback:])
            fallback = max(0, fallback - len(run))
    # RTF emits one signed or unsigned UTF-16 code unit per Unicode control word.
    # Combine adjacent pairs and discard isolated surrogates.
    return "".join(out).encode("utf-16-le", "surrogatepass").decode("utf-16-le", "ignore").strip()


def _line_total(entry: dict[str, object], count: int) -> int | None:
    if entry.get("unit_price_cents") is not None:
        cents = _parse_int_cents(entry["unit_price_cents"])
        return cents * count if cents is not None else None
    amount = entry.get("amount")
    return _parse_eur_cents(amount if amount is not None else entry.get("price"))


def _dictionary_answer(payload: dict[str, object]) -> Answer:
    raw_lines = payload.get("lines")
    if payload.get("is_receipt", True) is not True or not isinstance(raw_lines, list):
        raise NotAReceipt
    if len(raw_lines) > MAX_RAW_LINES:
        raise ReceiptTooLarge

    lines: list[AnswerLine] = []
    adjustments: list[Adjustment] = []
    for entry in raw_lines:
        if not isinstance(entry, dict):
            continue
        name = entry["text"] if entry.get("text") is not None else entry.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        count = _parse_quantity(entry)
        amount = _line_total(entry, count)
        # Reconcile the printed total before discarding discounts or deposits.
        if amount is not None and amount < 0:
            adjustments.append(Adjustment("adjustment", name, amount))
            continue
        lines.append(
            AnswerLine(name, count, None, _search_name(entry, name.strip()), amount or None)
        )

    total = _parse_eur_cents(payload.get("total"))
    check_total = total if (total is not None and total > 0) else None
    store = payload.get("store")
    return Answer(
        store if isinstance(store, str) else OTHER,
        lines,
        total_cents=check_total,
        adjustments=adjustments,
    )


def _decode_answer(raw: bytes) -> Answer:
    text = _unwrap_rtf(raw.decode("utf-8-sig").strip())
    fence = _FENCE.search(text)
    payload = msgspec.json.decode(fence.group(1).strip() if fence else text)
    if not isinstance(payload, dict):
        raise NotAReceipt
    if "r" in payload and "l" in payload:
        compact = msgspec.convert(payload, CompactAnswer)
        if len(compact.lines) > MAX_RAW_LINES:
            raise ReceiptTooLarge
        return parse_compact(compact)
    return _dictionary_answer(payload)


def parse_shortcut_receipt(raw: bytes) -> StoreReceipt:
    """Parse structured receipt JSON posted by the iOS shortcut into a StoreReceipt."""
    try:
        answer = _decode_answer(raw)
        answer.store = _normalize_store(answer.store)
        stock_lines = []
        for line in answer.lines:
            if bought(receipt_text(line.name), ""):
                stock_lines.append(line)
            else:
                amount = line.amount_cents or (line.unit_price_cents or 0) * units(line.units)
                answer.adjustments.append(Adjustment("adjustment", line.name, amount))
        answer.lines = stock_lines
        # PostgreSQL JSONB cannot represent a NUL in a waiting line.
        if any("\0" in line.name or "\0" in (line.search_name or "") for line in stock_lines):
            raise NotAReceipt
        parsed = answered_receipt(answer)
    except (msgspec.DecodeError, ValueError, OverflowError, RecursionError) as error:
        raise NotAReceipt from error
    if not parsed.lines:
        raise NotAReceipt
    if not fits_search_budget(parsed):
        raise ReceiptTooLarge
    return parsed
