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

# The till's container and count words: Flasche, Dose, Stück, Packung, Beutel, Glas.
_UNIT = r"(?:fl|ds|stk|pck|pkg|btl|gl)\b\.?"
# Noise stripped before matching: pack sizes with the unit the till prints after them
# (`0,75L.FL.`), counts (`2 x 10 STK`), a unit that ends the name, fat percentages, and
# pasta/article numbers. Before a name, `FL.` is Fleisch, so a unit counts only in those places.
# OCR reads the 0 of `0,75L` as an O.
_NOISE = re.compile(
    r"(?:(?:\d+\s*[x\u00d7]\s*)?(?:\d+|(?<!\w)O(?=[.,]\d))(?:[.,]\d+)?\s*(?:kg|mg|gr|g|ml|cl|ltr|l)\b"
    rf"(?:[\s.]*{_UNIT})?"
    rf"|\b(?:\d+\s*[x\u00d7]\s*)?\d+\s*{_UNIT}"
    rf"|\b{_UNIT}\s*$"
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
