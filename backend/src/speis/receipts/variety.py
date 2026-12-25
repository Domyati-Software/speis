"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise
from typing import NamedTuple

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words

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


# A wrong claim misleads someone with an allergy or a diet, so the line has to make the whole one.
_ENDING = r"(?:e[mnrs]?)?"
_HOW = re.compile(rf"(?P<how>frei|arm|reduziert){_ENDING}")
_LESS = re.compile(rf"(?P<of>.+?){_HOW.pattern}")
_WITHOUT = re.compile(rf"ohne(?P<of>.*)|kein{_ENDING}")
_DIET = re.compile(r"(?P<diet>bio|halal|koscher|vegan|vegetarisch)(?P<rest>.*)")
_DIETS = ("bio", "halal", "koscher", "vegan", "vegetarisch")
_CLAUSE = re.compile(r"[,;/()+&|]")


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


def _says_less(tokens: Sequence[str], of: str, how: str) -> bool:
    """Whether the line says `Laktosefrei` or `Fettarm`, spelled out or cut as tills cut it: `LF`,
    `LAKT.FR` and `GLUTENFR`, but not the `G` or `GUT` of a brand nor the `FARM` of another."""

    def cut(token: str) -> bool:
        for at in range(1, len(token)):
            start, end = token[:at], token[at:]
            if not of.startswith(start):
                return False
            if at == 1:
                if how == "frei" and end in ("f", "fr"):
                    return True
            elif how.startswith(end) or re.fullmatch(how + _ENDING, end):
                return True
        return False

    pairs = [first + second for first, second in pairwise(tokens) if len(first) > 1]
    return any(token.startswith(of + how) or cut(token) for token in tokens) or any(map(cut, pairs))


def _says_without(tokens: Sequence[str], of: str) -> bool:
    """Whether the line says it has none `of` it: `O.ZUCKER`, but not `MIT ZUCKER OHNE KOFFEIN`."""

    def names(token: str) -> bool:
        return len(token) > 2 and of.startswith(token)

    for index, token in enumerate(tokens):
        following = [*tokens[index + 1 : index + 3], "", ""]
        if token == "o" or _WITHOUT.fullmatch(token):
            if names(token.removeprefix("ohne")) or names(following[0]):
                return True
        elif token == "frei" and following[0] == "von" and names(following[1]):
            return True
    return _says_less(tokens, of, "frei")


def _says_diet(tokens: Sequence[str], diet: str) -> bool:
    """`VEG.` can be vegan and vegetarian, so it says neither."""

    def short(token: str) -> bool:
        return len(token) > 2 and [name for name in _DIETS if name.startswith(token)] == [diet]

    return any(token.startswith(diet) or token.endswith(diet) or short(token) for token in tokens)


class _Said(NamedTuple):
    """A variety taken apart: the claims the line does not make, and its other words."""

    unsaid: list[str]
    others: list[str]


def _check_claims(tokens: Sequence[str], variety: str) -> _Said:
    said = _Said([], [])
    for clause in _CLAUSE.split(variety):
        parts: list[str] = []
        for word in clause.split():
            pieces = [letters(piece) for piece in words(word)]
            claims = any(
                any(claim.fullmatch(piece) for claim in (_HOW, _LESS, _WITHOUT, _DIET))
                for piece in pieces
            )
            parts += pieces if claims else [letters(word)]
        parts = [part for part in parts if part]
        while parts:
            part = parts.pop(0)
            without = _WITHOUT.fullmatch(part)
            if without or (part == "frei" and parts[:1] == ["von"]):
                # All that follows is what it is without. A line that lists several is rare.
                rest = [(without and without["of"]) or "", *parts]
                things = [thing for thing in rest if thing and thing not in _LITTLE_WORDS]
                if not things or not all(_says_without(tokens, thing) for thing in things):
                    said.unsaid.append(" ".join([part, *parts]))
                break
            if parts and _HOW.fullmatch(parts[0]):
                part += parts.pop(0)
            if less := _LESS.fullmatch(part):
                of, how = less["of"], less["how"]
                if not (
                    _says_without(tokens, of) if how == "frei" else _says_less(tokens, of, how)
                ):
                    said.unsaid.append(part)
            elif diet := _DIET.fullmatch(part):
                if not _says_diet(tokens, diet["diet"]):
                    said.unsaid.append(part)
                elif not re.fullmatch(_ENDING, diet["rest"]):
                    # `BIOL.` is `Bioland` whole, but the `BIO` of a yogurt is no `Biomilch`.
                    whole = any(
                        diet["diet"] in token[:-1] and part.startswith(token) for token in tokens
                    )
                    said.others.append(diet["diet"] if whole else diet["rest"])
            else:
                said.others.append(part)
    return said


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
    unsaid, others = _check_claims(tokens, variety)
    known = _LITTLE_WORDS | given_words | {letters(store)}
    pairs = list(pairwise(others))
    for index, word in enumerate(others):
        near = pairs[max(index - 1, 0) : index + 1]
        if word not in known and not any(
            stands_for(token, word) or any(_explains(token, *pair) for pair in near)
            for token in tokens
        ):
            unsaid.append(word)
    return faults + [f"adds {word!r}, which the line does not say" for word in unsaid]
