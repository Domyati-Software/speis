"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words
from speis.receipts.claims import evidence, is_sensitive, unsupported_claims

# Words that claim nothing about the product, also in a brand's name: "Dr. Oetker", "Ritter Sport".
_LITTLE_WORDS = frozenset(
    {"alla", "am", "auf", "aus", "im", "in", "mit", "und", "vom", "von", "zum"}
    | {"dr", "edition", "sport"}
)
_ABBREVIATED = re.compile(r"\b(?!(?:Dr|Nr|No)\.)[^\W\d_]+\.(?!\w*\d)")
_SHOUTED = re.compile(r"\b[A-ZÄÖÜ]{5,}\b")
# With the count of a multipack: the 2 of `2x1L` is no 2 %.
_SIZE = re.compile(
    r"(?:\d+\s*[x\u00d7*]\s*)?\d+(?:[.,]\d+)?\s*(?:kg|g|gr|mg|ml|cl|l|ltr|stk|stück|er)\b",
    re.IGNORECASE,
)


def letters(text: str) -> str:
    return re.sub(r"[\W\d_]", "", fold(text))


def stands_for(printed: str, word: str) -> bool:
    """Whether the till may have cut `word` to `printed`: `KERNL` and `LF`, but also `ROMA` in one
    word with another."""
    if not printed or not word:
        return False
    rest = iter(word)
    cut = printed[0] == word[0] and all(letter in rest for letter in printed)
    # `SCHAFKAESEWUERFE` ends in a cut `Wuerfel`.
    ends_in_it = any(printed.endswith(word[:length]) for length in range(4, len(word)))
    # The last part of a longer word says too little: `MILCH` is no `Magermilch`.
    only_its_end = word != printed and len(printed) > 2 and word.endswith(printed)
    return not only_its_end and (cut or (len(word) > 2 and word in printed) or ends_in_it)


def _explains(token: str, first: str, second: str) -> bool:
    """Whether a token is short for two words at once, as `GAT` is for `Guten Appetit`. One that
    already stands for either word says nothing about the other."""
    return stands_for(token, first + second) and not (
        stands_for(token, first) or stands_for(token, second)
    )


def _figures(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text.replace(",", ".")))


def _names_another(tokens: Sequence[str], usual: Sequence[str], variety: str) -> bool:
    """Whether the line names a `usual` variety, but not this one. It may name none at all:
    `HALBBITTER` is `Zartbitter`."""

    def named(kind: str) -> bool:
        return any(len(token) > 2 and stands_for(token, letters(kind)) for token in tokens)

    return not named(variety) and any(named(kind) for kind in usual)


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
    tokens = [letters(token) for token in words(unsized)]
    if not _figures(variety) <= _figures(unsized):
        faults.append("has a figure that is not the one the line names")
    given = [kind for kind in usual if re.search(rf"(?<!\w){re.escape(kind)}(?!\w)", variety)]
    if any(letters(kind) and _names_another(tokens, usual, kind) for kind in given):
        faults.append("is not the one the line names")
    given_words = {letters(word) for kind in given for word in kind.split()}
    unsaid = unsupported_claims(unsized, usual, variety)
    # `OHNE GRAETEN` is no sign of `Mit Gräten`, and `HEFEFREI` none of `Mit Hefe`.
    tokens = [letters(token) for token in words(evidence(unsized)) if not is_sensitive(token)]
    known = _LITTLE_WORDS | given_words | {letters(store)}
    # Without the claims, which are checked above: `Bio-Haselnuss` still has to name the nut.
    others = [
        letters("".join(piece for piece in words(word) if not is_sensitive(piece)))
        for word in variety.split()
    ]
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
