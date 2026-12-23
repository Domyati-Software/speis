"""The variety of an identified line, such as `Dunkel kernlos` for `TRAUB.DUN.KERNL.`: how a model
is asked for it beside the food, and what is wrong with one. Nobody has labelled varieties, so the
checks compare the words with the printed line. Pure: no network and no dspy."""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from itertools import pairwise
from typing import Any

from speis.domain import VARIANT_LENGTH
from speis.foods.catalog import Catalog, CatalogFood
from speis.foods.product_text import clean_words, fold, words

# Ends production's answer format, so it stands between that format and the catalog.
_VARIETY = (
    "`<variety>` is what the line says beyond the food's name, written out in German as on a shelf "
    f"label: brand, kind, flavour, colour or cut. At most {VARIANT_LENGTH} characters, normal "
    "capitals, no abbreviation, size, count or price. Leave out a word you cannot decode, and "
    "never add what the line does not say. Leave it empty when nothing is left.\n"
    "Where one of these varieties fits, use its spelling: "
)
_LITTLE_WORDS = frozenset(
    re.findall(r"\w+", "alla am an auf aus der die das im in mit nach ohne und von vom zum zur")
)
_ABBREVIATED = re.compile(r"\b(?!(?:Nr|No)\.)[^\W\d_]+\.(?!\w*\d)")
_SHOUTED = re.compile(r"\b[A-ZÄÖÜ]{5,}\b")
_SIZE = re.compile(r"\d\s*(?:kg|g|gr|mg|ml|cl|l|ltr|stk|stück|er)\b", re.IGNORECASE)


def variety_format(answer_format: str, catalog: Catalog) -> str:
    """`answer_format` with a variety after each food."""
    asked = answer_format.replace("<food key>`", "<food key>|<variety>`").replace(
        "<short German food name>`", "<short German food name>|<variety>`"
    )
    if asked.count("<variety>") != 2:
        raise ValueError("The answer format has no place for the variety.")
    known = "; ".join(
        f"{food.key}: {', '.join(food.variants)}" for food in catalog.foods if food.variants
    )
    return f"{asked}\n{_VARIETY}{known}."


def split_varieties(text: str, names: Sequence[str]) -> tuple[str, dict[str, str]]:
    """The answer as production reads it, and the varieties by printed name."""
    try:
        rows: Any = json.loads(text)["l"]
    except (ValueError, KeyError, TypeError):
        return text, {}
    plain: list[str] = []
    varieties: dict[str, str] = {}
    for row in rows:
        number, *parts = (part.strip() for part in str(row).split("|"))
        length = 3 if parts[:1] == ["new"] else 1
        plain.append("|".join([number, *parts[:length]]))
        if number.isdecimal() and 0 < int(number) <= len(names):
            varieties.setdefault(names[int(number) - 1], "|".join(parts[length:]))
    return json.dumps({"l": plain}, ensure_ascii=False), varieties


def _letters(text: str) -> str:
    return re.sub(r"[\W\d_]", "", fold(text))


def _stands_for(printed: str, word: str) -> bool:
    """Whether the till may have cut `word` to `printed`: `KERNL` and `LF`, but also `ROMA` in one
    word with another."""
    if not printed or not word:
        return False
    rest = iter(word)
    cut = printed[0] == word[0] and all(letter in rest for letter in printed)
    return cut or printed in word or (len(word) > 2 and word in printed)


def variety_faults(printed: str, store: str, food: CatalogFood, variety: str) -> list[str]:
    """What a shopper would have to correct in `variety`, none for a good one."""
    faults: list[str] = []
    if len(variety) > VARIANT_LENGTH:
        faults.append(f"is longer than {VARIANT_LENGTH} characters")
    if "|" in variety:
        faults.append("has a stray |")
    if _ABBREVIATED.search(variety) or _SHOUTED.search(variety):
        faults.append("is till text, not written out")
    if _SIZE.search(variety):
        faults.append("names a size")
    if variety and fold(variety) == fold(food.name.de):
        faults.append("only repeats the food")
    if variety in food.variants:
        return faults
    tokens = [_letters(token) for token in words(printed)]
    parts = [_letters(part) for part in variety.split()]
    # `GAT` is one token for the two words `Guten Appetit`.
    pairs = [first + second for first, second in pairwise(parts)]
    for index, part in enumerate(parts):
        near = [part, *pairs[max(index - 1, 0) : index + 1]]
        known = not part or part in _LITTLE_WORDS or part == _letters(store)
        if not known and not any(_stands_for(token, word) for token in tokens for word in near):
            faults.append(f"adds {variety.split()[index]!r}, which the line does not say")
    return faults


def unsaid_words(printed: str, food: CatalogFood) -> list[str]:
    """Words of the line that the food's own names leave unsaid, so an empty variety loses them."""
    names = [_letters(name) for name in (food.name.de, *food.aliases)]
    return [
        word
        for word in clean_words(printed)
        if len(_letters(word)) > 3 and not any(_stands_for(_letters(word), name) for name in names)
    ]
