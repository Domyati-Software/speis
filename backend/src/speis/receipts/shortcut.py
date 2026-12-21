"""Structured receipt JSON posted by the iOS "Bon an Speis" shortcut. Pure: no database, no
network, no Litestar."""

import math
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from uuid import UUID

import msgspec
from msgspec import Struct

from speis.receipts.lines import (
    AmountMissing,
    NotAReceipt,
    bought,
    fits_search_budget,
    receipt_text,
    units,
)
from speis.receipts.mail import ADDRESS_LENGTH, ADDRESS_PREFIX
from speis.receipts.model_read import (
    Answer,
    AnswerLine,
    CompactAnswer,
    answered_receipt,
    parse_compact,
)
from speis.receipts.stores import OTHER, STORE_NAMES, ReceiptTooLarge, StoreReceipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS

MAX_SHORTCUT_BYTES = 64 * 1024
MAX_DAILY_SHORTCUT_RECEIPTS = 30
MAX_RAW_LINES = 4_000
MAX_TOTAL_CENTS = MAX_UNIT_PRICE_CENTS * MAX_UNITS
SECRET_PATTERN = re.compile(rf"^{ADDRESS_PREFIX}[0-9a-hjkmnp-tv-z]{{{ADDRESS_LENGTH}}}$")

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
_DE_THOUSANDS_DEC = re.compile(r"^\d{1,3}(?:\.\d{3})+,\d+$")
_US_THOUSANDS_DEC = re.compile(r"^\d{1,3}(?:,\d{3})+\.\d+$")
_DE_THOUSANDS_INT = re.compile(r"^\d{1,3}(?:\.\d{3})+$")
_US_THOUSANDS_INT = re.compile(r"^\d{1,3}(?:,\d{3})+$")
_SIMPLE_DECIMAL = re.compile(r"^\d+(?:[.,]\d+)?$")

_UMLAUTS = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})
_STORE_ALIASES: dict[str, str] = {
    **{key: key for key in STORE_NAMES},
    **{
        re.sub(r"[^a-z0-9]+", " ", name.lower().translate(_UMLAUTS)).strip(): key
        for key, name in STORE_NAMES.items()
    },
    "e center": "edeka",
    "ecenter": "edeka",
    "e aktiv markt": "edeka",
    "edeka center": "edeka",
    "interspar": "spar",
    "eurospar": "spar",
    "dm drogerie": "dm",
    "dm drogerie markt": "dm",
    "dm drogeriemarkt": "dm",
    "aldi sued": "aldi",
    "aldi nord": "aldi",
    "netto marken discount": "netto",
    "billa plus": "billa",
    "penny markt": "penny",
    "rewe markt": "rewe",
    "rewe city": "rewe",
    "rewe to go": "rewe",
    "mueller drogerie": "mueller",
    "mueller drogeriemarkt": "mueller",
}
_STORE_WORDS: dict[str, str] = {
    **{key: key for key in STORE_NAMES},
    "interspar": "spar",
    "eurospar": "spar",
}

_ERROR_MESSAGES: dict[str, tuple[str, str]] = {
    "unreadable_receipt": (
        "Couldn't read this receipt, try a sharper photo.",
        "Der Kassenbon konnte nicht gelesen werden. Versuch ein schärferes Foto.",
    ),
    "receipt_too_large": (
        "This receipt is too large.",
        "Dieser Kassenbon ist zu groß.",
    ),
    "daily_limit_reached": (
        "Daily receipt limit reached. Try again tomorrow.",
        "Tageslimit für Kassenbons erreicht. Versuch es morgen wieder.",
    ),
}


class ShortcutReceiptResult(Struct):
    id: UUID
    store: str
    lines: int
    message: str


class ShortcutError(Struct):
    detail: str
    message: str


def is_german(accept_language: str | None) -> bool:
    """True when the primary language tag in `Accept-Language` starts with `de`."""
    if not accept_language:
        return False
    primary = accept_language.split(",", 1)[0].split(";", 1)[0].strip().lower()
    return primary == "de" or primary.startswith(("de-", "de_"))


def accepted_message(lines: int, *, german: bool) -> str:
    if german:
        if lines == 1:
            return "1 Zeile wartet in Speis zur Prüfung."
        return f"{lines} Zeilen warten in Speis zur Prüfung."
    if lines == 1:
        return "1 line is waiting in Speis for review."
    return f"{lines} lines are waiting in Speis for review."


def error_message(code: str, *, german: bool) -> str:
    en, de = _ERROR_MESSAGES.get(code, _ERROR_MESSAGES["unreadable_receipt"])
    return de if german else en


def _normalize_store(raw: object) -> str:
    if not isinstance(raw, str):
        return OTHER
    cleaned = re.sub(r"[^a-z0-9]+", " ", raw.lower().translate(_UMLAUTS)).strip()
    if not cleaned:
        return OTHER
    if store := _STORE_ALIASES.get(cleaned):
        return store
    first_word = cleaned.split(" ", 1)[0]
    return _STORE_WORDS.get(first_word, OTHER)


def _decimal_to_cents(value: Decimal) -> int | None:
    if not value.is_finite():
        return None
    cents = int((value * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return cents if abs(cents) <= MAX_TOTAL_CENTS else None


def _parse_eur_string(raw: str) -> int | None:
    text = _CURRENCY.sub("", raw).replace("\u2212", "-").strip()
    if not text:
        return None
    sign = ""
    if text[0] in "+-":
        sign = text[0]
        text = text[1:].strip()
    if not text:
        return None
    if "." in text and "," in text:
        if text.rfind(",") > text.rfind("."):
            if not _DE_THOUSANDS_DEC.fullmatch(text):
                return None
            normalized = text.replace(".", "").replace(",", ".")
        else:
            if not _US_THOUSANDS_DEC.fullmatch(text):
                return None
            normalized = text.replace(",", "")
    elif text.count(",") > 1:
        if not _US_THOUSANDS_INT.fullmatch(text):
            return None
        normalized = text.replace(",", "")
    elif text.count(".") > 1:
        if not _DE_THOUSANDS_INT.fullmatch(text):
            return None
        normalized = text.replace(".", "")
    elif _SIMPLE_DECIMAL.fullmatch(text):
        normalized = text.replace(",", ".")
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
        if stripped.isdigit() and int(stripped) >= 1:
            return units(int(stripped))
    return 1


def _parse_int_cents(raw: object) -> int | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if abs(raw) <= MAX_TOTAL_CENTS else None
    if isinstance(raw, str):
        stripped = raw.strip()
        if _INT_STRING.fullmatch(stripped):
            val = int(stripped)
            return val if abs(val) <= MAX_TOTAL_CENTS else None
    return None


def _parse_search_name(entry: dict[str, object], printed: str) -> str | None:
    candidate: str | None = None
    for key in ("english", "search_name", "translation"):
        raw = entry.get(key)
        if isinstance(raw, str) and raw.strip():
            candidate = raw.strip()
            break
    if candidate is None:
        raw_text, raw_name = entry.get("text"), entry.get("name")
        if (
            isinstance(raw_text, str)
            and raw_text.strip()
            and isinstance(raw_name, str)
            and raw_name.strip()
        ):
            candidate = raw_name.strip()
    if candidate is None or candidate.casefold() == printed.casefold():
        return None
    return candidate


def _unwrap_rtf(text: str) -> str:
    """Extract plain text from RTF (such as Apple Shortcuts' `text/rtf` output of Use Model)."""
    if not text.startswith("{\\rtf"):
        return text
    out: list[str] = []
    stack: list[tuple[int, bool]] = []
    uc = 1
    skip = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "{":
            stack.append((uc, skip))
            i += 1
            if i + 1 < n and text[i : i + 2] == "\\*":
                skip = True
                i += 2
        elif ch == "}":
            if stack:
                uc, skip = stack.pop()
            i += 1
        elif ch == "\\":
            i += 1
            if i >= n:
                break
            nxt = text[i]
            if nxt in "{}\\":
                if not skip:
                    out.append(nxt)
                i += 1
            elif nxt in "\r\n":
                if not skip:
                    out.append("\n")
                i += 2 if nxt == "\r" and i + 1 < n and text[i + 1] == "\n" else 1
            elif nxt == "'" and i + 2 < n:
                hex_part = text[i + 1 : i + 3]
                try:
                    byte_val = int(hex_part, 16)
                except ValueError:
                    i += 1
                else:
                    if not skip:
                        out.append(bytes([byte_val]).decode("cp1252", errors="replace"))
                    i += 3
            elif nxt == "~":
                if not skip:
                    out.append(" ")
                i += 1
            elif nxt == "_":
                if not skip:
                    out.append("-")
                i += 1
            elif nxt.isalpha():
                start = i
                while i < n and text[i].isalpha():
                    i += 1
                word = text[start:i]
                param_start = i
                if i < n and text[i] in "+-":
                    i += 1
                while i < n and text[i].isdigit():
                    i += 1
                param = (
                    text[param_start:i]
                    if i > param_start and text[param_start:i] not in "+-"
                    else None
                )
                if i < n and text[i] == " ":
                    i += 1
                if word in _RTF_SKIP_DESTINATIONS:
                    skip = True
                elif word == "uc" and param is not None:
                    uc = max(0, int(param))
                elif word == "u" and param is not None:
                    code = int(param)
                    if code < 0:
                        code += 65536
                    if not skip and 0 <= code <= 0x10FFFF:
                        out.append(chr(code))
                    for _ in range(uc):
                        if i >= n or text[i] in "{}":
                            break
                        if text[i : i + 2] == "\\'" and i + 3 < n:
                            i += 4
                        else:
                            i += 1
                elif word in ("par", "line") and not skip:
                    out.append("\n")
                elif word == "tab" and not skip:
                    out.append("\t")
            else:
                i += 1
        elif ch in "\r\n":
            i += 1
        else:
            if not skip:
                out.append(ch)
            i += 1
    return "".join(out).strip()


def _unwrap_fence(text: str) -> str:
    match = _FENCE.search(text)
    return match.group(1).strip() if match else text


def parse_shortcut_receipt(raw: bytes) -> StoreReceipt:
    """Parse structured receipt JSON posted by the iOS shortcut into a `StoreReceipt`."""
    try:
        decoded = raw.decode("utf-8-sig").strip()
    except UnicodeDecodeError as error:
        raise NotAReceipt from error
    text = _unwrap_fence(_unwrap_rtf(decoded))
    try:
        payload = msgspec.json.decode(text)
    except (msgspec.DecodeError, ValueError) as error:
        raise NotAReceipt from error
    if not isinstance(payload, dict):
        raise NotAReceipt

    if "r" in payload and "l" in payload:
        try:
            compact = msgspec.convert(payload, CompactAnswer)
        except msgspec.ValidationError as error:
            raise NotAReceipt from error
        if len(compact.lines) > MAX_RAW_LINES:
            raise ReceiptTooLarge
        receipt = answered_receipt(parse_compact(compact))
        if not receipt.lines:
            raise NotAReceipt
        if not fits_search_budget(receipt):
            raise ReceiptTooLarge
        return receipt

    is_receipt = payload.get("is_receipt", True)
    if not isinstance(is_receipt, bool) or not is_receipt:
        raise NotAReceipt
    raw_lines = payload.get("lines")
    if not isinstance(raw_lines, list):
        raise NotAReceipt
    if len(raw_lines) > MAX_RAW_LINES:
        raise ReceiptTooLarge

    store = _normalize_store(payload.get("store"))
    read_cents = 0
    all_priced = True
    answer_lines: list[AnswerLine] = []

    for entry in raw_lines:
        if not isinstance(entry, dict):
            continue
        raw_name = entry["text"] if entry.get("text") is not None else entry.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            continue
        name = raw_name.strip()
        qty = _parse_quantity(entry)
        is_negative = False
        price_cents: int | None = None

        if entry.get("unit_price_cents") is not None:
            val = _parse_int_cents(entry["unit_price_cents"])
            if val is None:
                all_priced = False
            elif val < 0:
                read_cents += val * qty
                is_negative = True
            else:
                read_cents += val * qty
                price_cents = val if 1 <= val <= MAX_UNIT_PRICE_CENTS else None
        elif entry.get("amount") is not None or entry.get("price") is not None:
            raw_amount = entry["amount"] if entry.get("amount") is not None else entry.get("price")
            line_total_cents = _parse_eur_cents(raw_amount)
            if line_total_cents is None:
                all_priced = False
            else:
                read_cents += line_total_cents
                if line_total_cents <= 0:
                    is_negative = True
                elif line_total_cents <= MAX_UNIT_PRICE_CENTS * qty:
                    price_cents = max(1, round(line_total_cents / qty))
        else:
            all_priced = False

        if bought(receipt_text(name), "-1,00" if is_negative else "1,00"):
            answer_lines.append(
                AnswerLine(
                    name=name,
                    units=qty,
                    unit_price_cents=price_cents,
                    search_name=_parse_search_name(entry, name),
                )
            )

    parsed = answered_receipt(Answer(store=store, lines=answer_lines, is_receipt=True))

    missing: AmountMissing | None = None
    if payload.get("total") is not None:
        total_cents = _parse_eur_cents(payload["total"])
        if total_cents is not None and total_cents > 0 and all_priced:
            short = total_cents - read_cents
            if short > 0:
                missing = AmountMissing(short)

    receipt = StoreReceipt(parsed.lines, missing, store=parsed.store)
    if not receipt.lines:
        raise NotAReceipt
    if not fits_search_budget(receipt):
        raise ReceiptTooLarge
    return receipt
