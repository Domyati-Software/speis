"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words

_LITTLE_WORDS = frozenset(
    {"alla", "am", "auf", "aus", "im", "in", "mit", "ohne", "und", "vom", "von", "zum"}
)
_ABBREVIATED = re.compile(r"\b(?!(?:Dr|Nr|No)\.)[^\W\d_]+\.(?!\w*\d)")
_SHOUTED = re.compile(r"\b[A-ZÄÖÜ]{5,}\b")
_SIZE = re.compile(r"\d\s*(?:kg|g|gr|mg|ml|cl|l|ltr|stk|stück|er)\b", re.IGNORECASE)


def letters(text: str) -> str:
    return re.sub(r"[\W\d_]", "", fold(text))


def stands_for(printed: str, word: str) -> bool:
    """Whether the till may have cut `word` to `printed`: `KERNL` and `LF`, but also `ROMA` in one
    word with another."""
    if not printed or not word:
        return False
    rest = iter(word)
    cut = printed[0] == word[0] and all(letter in rest for letter in printed)
    return cut or printed in word or (len(word) > 2 and word in printed)


def variety_faults(
    printed: str, store: str, food_name: str, usual: Sequence[str], variety: str
) -> list[str]:
    """What a shopper would have to correct in the `variety` of a food with these `usual` ones, none
    for a good one."""
    faults: list[str] = []
    if len(variety) > VARIANT_LENGTH:
        faults.append(f"is longer than {VARIANT_LENGTH} characters")
    if "|" in variety:
        faults.append("has a stray |")
    if _ABBREVIATED.search(variety) or _SHOUTED.search(variety):
        faults.append("is till text, not written out")
    if _SIZE.search(variety):
        faults.append("names a size")
    if variety and fold(variety) == fold(food_name):
        faults.append("only repeats the food")
    if variety in usual:
        return faults
    tokens = [letters(token) for token in words(printed)]
    parts = [letters(part) for part in variety.split()]
    # `GAT` is one token for the two words `Guten Appetit`.
    pairs = [first + second for first, second in pairwise(parts)]
    for index, part in enumerate(parts):
        near = [part, *pairs[max(index - 1, 0) : index + 1]]
        known = not part or part in _LITTLE_WORDS or part == letters(store)
        if not known and not any(stands_for(token, word) for token in tokens for word in near):
            faults.append(f"adds {variety.split()[index]!r}, which the line does not say")
    return faults
