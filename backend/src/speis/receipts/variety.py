"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words
from speis.receipts.claims import (
    amounts,
    excludes,
    read_claims,
    sounds_like_a_claim,
    unsupported_nutrients,
)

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
    # One letter only stands for the word it begins: the `H` of `H-MILCH` is not in `Ohne`.
    inside = len(printed) > 1 and printed in word
    return cut or inside or (len(word) > 2 and word in printed) or ends_in_it


# Told apart by few letters: `GES.` can be gesalzen and gesüßt.
_SEASONED = ("gesalzen", "gesuesst", "gezuckert", "geschwefelt")
_OPPOSITE = re.compile(r"un|ent(?!en)")


def _supports(token: str, word: str) -> bool:
    """`stands_for`, but `GESALZEN` is no `Ungesalzen` and `ENTKOFFEINIERT` no `Koffein`."""
    if not stands_for(token, word):
        return False
    printed, meant = _OPPOSITE.match(token), _OPPOSITE.match(word)
    if (printed and printed[0]) != (meant and meant[0]):
        return False
    core = _OPPOSITE.sub("", word, count=1) if meant else word
    if not any(core.startswith(seasoned) for seasoned in _SEASONED):
        return True
    cut = _OPPOSITE.sub("", token, count=1) if printed else token
    return [other for other in _SEASONED if other.startswith(cut) or cut.startswith(other)] == [
        other for other in _SEASONED if core.startswith(other)
    ]


def _unsaid_claims(printed: str, variety: str) -> list[str]:
    """The claims about diet or allergies in the variety that the line does not make. A wrong one
    misleads someone who must avoid the food, so what cannot be read for sure counts as unsaid."""
    line, said = read_claims(printed), read_claims(variety)
    whole = {letters(word) for word in printed.split()} | set(line.others)
    unsaid = [word for word in said.others if sounds_like_a_claim(word) and word not in whole]
    if not said.clear or (said.made and not line.clear):
        unsaid.append(variety)
    return unsaid + [f"{of} {how}" for how, of in sorted(said.made - line.made)]


def _explains(token: str, first: str, second: str) -> bool:
    """Whether a token is short for two words at once, as `GAT` is for `Guten Appetit`. One that
    already stands for either word says nothing about the other."""
    return stands_for(token, first + second) and not (
        stands_for(token, first) or stands_for(token, second)
    )


def _figures(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text.replace(",", ".")))


def _same_amounts(printed: str, variety: str) -> bool:
    """A percentage has to measure what the line's does. One the line prints bare stays bare, and a
    till may leave out the sign: `H-MILCH 1,5` is `1,5 %`."""
    line = amounts(printed)
    signed = {figure for figure, _ in line}

    def bare(figure: str) -> bool:
        return figure not in signed or (figure, "fett") in line or figure == "100"

    return all((figure, of) in line or (not of and bare(figure)) for figure, of in amounts(variety))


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
    if not _same_amounts(unsized, variety):
        faults.append("measures something the line does not")
    unsaid = _unsaid_claims(unsized, variety)
    others = read_claims(variety).others
    # What the line says it is without is no sign of it: `OHNE KOFFEIN` is not `Mit Koffein`.
    line = read_claims(unsized)
    tokens = [token for token in tokens if any(token in word for word in line.left)]
    unsaid += unsupported_nutrients(unsized, variety, others)
    known = _LITTLE_WORDS | given_words | {letters(store)}
    pairs = list(pairwise(others))
    for index, word in enumerate(others):
        near = pairs[max(index - 1, 0) : index + 1]
        if excludes(line, word) or (
            word not in known
            and not any(
                _supports(token, word) or any(_explains(token, *pair) for pair in near)
                for token in tokens
            )
        ):
            unsaid.append(word)
    return faults + [f"adds {word!r}, which the line does not say" for word in unsaid]
