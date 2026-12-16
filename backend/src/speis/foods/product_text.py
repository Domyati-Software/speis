"""Shared tokenization for product titles, barcodes and till labels."""

import re
import unicodedata

from speis.domain import normalize_variant

_UMLAUTS = str.maketrans(
    {
        "ä": "ae",
        "ö": "oe",
        "ü": "ue",
        "é": "e",
        "è": "e",
        "ê": "e",
        "á": "a",
        "à": "a",
        "â": "a",
        "í": "i",
        "ó": "o",
        "ô": "o",
        "ú": "u",
        "ñ": "n",
    }
)

# Noise stripped before matching: pack sizes, weights, fat percentages, pasta/article numbers, and
# the till's container and count words (`0,75L.FL.`, `DS`, `10 STK`). OCR reads the 0 of `0,75L`
# as an O.
_NOISE = re.compile(
    r"(?:(?:\d+\s*[x\u00d7]\s*)?(?:\d+|(?<!\w)O(?=[.,]\d))(?:[.,]\d+)?\s*(?:kg|mg|gr|g|ml|cl|ltr|l)\b"
    r"|\b(?:\d+\s*)?(?:fl|ds|stk|pck|pkg|btl|gl)\b\.?"
    r"|\b\d+(?:[.,]\d+)?\s*%"
    r"|\bfett\s*i\.?\s*tr\.?"
    r"|\bmultipack\b"
    r"|\b\d+\s*\+\s*\d+\b"
    r"|\b\d+\s*er(?:\s*pack)?\b"
    r"|\b(?:no|nr)\.?\s*\d+\b)",
    re.IGNORECASE,
)


def fold(name: str) -> str:
    # The receipt printer may spell the same umlaut as either Ü or UE, and OFF data can use NFD.
    return unicodedata.normalize("NFC", name).casefold().translate(_UMLAUTS)


def words(name: str) -> tuple[str, ...]:
    return tuple(re.findall(r"[^\W_]+", fold(name)))


def clean_words(name: str) -> tuple[str, ...]:
    return words(_NOISE.sub(" ", name))


def clean_name(name: str) -> str | None:
    return normalize_variant(_NOISE.sub(" ", name).strip(" -\u2013,·|/:."))


def raw_tokens(name: str) -> tuple[str, list[tuple[str, int]]]:
    cleaned = unicodedata.normalize("NFC", _NOISE.sub(" ", name))
    tokens = [(fold(match.group(0)), match.start()) for match in re.finditer(r"[^\W_]+", cleaned)]
    return cleaned, tokens
