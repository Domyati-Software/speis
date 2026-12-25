"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words
from speis.receipts.claims import evidence, is_sensitive, leaves_out_a_qualifier, unsupported_claims

# Words that claim nothing about the product, also in a brand's name: "Dr. Oetker", "Ritter Sport".
_LITTLE_WORDS = frozenset(
    {"alla", "am", "auf", "aus", "im", "in", "mit", "und", "vom", "von", "zum"}
    | {"dr", "edition", "sport"}
)
# On a line, short for no word of a variety either: "Rispentomaten ca. 500g".
_FILLERS = frozenset({"al", "ca", "din", "go", "la", "to"})
# Short for the store: `K.SALAMI` names no `Käse`.
_STORE_LETTERS = frozenset({("kaufland", "k")})
_ABBREVIATED = re.compile(r"\b(?!(?:Dr|Nr|No)\.)[^\W\d_]+\.(?!\w*\d)")
_SHOUTED = re.compile(r"\b[A-ZÄÖÜ]{5,}\b")
# With the count of a multipack: the 2 of `2x1L` is no 2 %.
_SIZE = re.compile(
    r"(?:\d+\s*[x\u00d7*]\s*)?\d+(?:[.,]\d+)?\s*(?:kg|g|gr|mg|ml|cl|l|ltr|stk|stück|er)\b",
    re.IGNORECASE,
)


# What a line may print instead of the word our catalog has.
_SYNONYMS = (
    ("halbbitter", "zartbitter"),
    ("blaubeer", "heidelbeere"),
    ("heidelbeer", "blaubeere"),
    ("mix", "gemischt"),
)
# An article code such as `M22S`, and a letter that is not short for a word: the `H` of `H-MILCH`,
# but not the `R` of `R.-HACKFL.`.
_NO_WORD = re.compile(r"\b(?:[a-z]+\d+[a-z]+\b|[a-z]\b(?!\.))")


def letters(text: str) -> str:
    return re.sub(r"[\W\d_]", "", fold(text))


def stands_for(printed: str, word: str) -> bool:
    """Whether the till may have cut `word` to `printed`: `KERNL`, but also `Roma` in
    `ROMATOMATEN`."""
    if not printed or not word:
        return False
    rest = iter(word)
    cut = printed[0] == word[0] and all(letter in rest for letter in printed)
    # The last part of a longer word says too little: `MILCH` is no `Magermilch`.
    only_its_end = word != printed and len(printed) > 2 and word.endswith(printed)
    # Nor is `BUCHWEIZEN` any `Weizen`: a longer printed word only stands for what it begins with.
    return not only_its_end and (cut or (len(word) > 2 and printed.startswith(word)))


def _explains(token: str, first: str, second: str) -> bool:
    """Whether a token is short for two words at once, as `GAT` is for `Guten Appetit`. One that
    already stands for either word says nothing about the other."""
    return stands_for(token, first + second) and not (
        stands_for(token, first) or stands_for(token, second)
    )


def _parts(word: str) -> list[str]:
    """Both nuts of `Haselnuss-Mandel`, but `K-Gold` in one."""
    parts = [part for part in words(word) if not is_sensitive(part)]
    return ["".join(parts)] if parts and len(parts[0]) == 1 else parts


def _figures(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text.replace(",", ".")))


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
    if not variety.isprintable():
        faults.append("has a control character")
    # A size's unit is no word: the `G` of `500G` does not stand for `Glutenfrei`.
    unsized = _SIZE.sub(" ", printed)
    if not _figures(variety) <= _figures(unsized):
        faults.append("has a figure that is not the one the line names")
    if variety and leaves_out_a_qualifier(printed, food_name, variety):
        faults.append("leaves out what makes it another food")
    unsaid = unsupported_claims(unsized, usual, variety)
    # `OHNE GRAETEN` is no sign of `Mit Gräten`, and `HEFEFREI` none of `Mit Hefe`.
    tokens = [
        letters(token)
        for token in words(_NO_WORD.sub(" ", evidence(unsized)))
        if not is_sensitive(token)
        and token not in _LITTLE_WORDS | _FILLERS
        and (store, token) not in _STORE_LETTERS
    ]
    tokens += [other for token in tokens for name, other in _SYNONYMS if token.startswith(name)]
    known = _LITTLE_WORDS | {letters(store)}
    # Without the claims, which are checked above: `Bio-Haselnuss` still has to name the nut.
    others = [letters(part) for word in variety.split() for part in _parts(word)]
    pairs = list(pairwise(others))
    for index, word in enumerate(others):
        near = pairs[max(index - 1, 0) : index + 1]
        if (
            word
            and word not in known
            and not any(
                stands_for(token, word) or any(_explains(token, *pair) for pair in near)
                for token in tokens
            )
        ):
            unsaid.append(word)
    return faults + [f"adds {word!r}, which the line does not say" for word in unsaid]
