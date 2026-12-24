"""Whether the variety a model gave a receipt line, such as `Dunkel kernlos` for
`TRAUB.DUN.KERNL.`, says what the line says. Pure."""

import re
from collections.abc import Sequence
from itertools import pairwise

from speis.domain import VARIANT_LENGTH
from speis.foods.product_text import fold, words

# Words that claim nothing about the product, also in a brand's name: "Dr. Oetker", "Ritter Sport".
_LITTLE_WORDS = frozenset(
    {"alla", "am", "auf", "aus", "im", "in", "mit", "und", "vom", "von", "zum"}
    | {"dr", "edition", "sport"}
)
_ABBREVIATED = re.compile(r"\b(?!(?:Dr|Nr|No)\.)[^\W\d_]+\.(?!\w*\d)")
_SHOUTED = re.compile(r"\b[A-ZÄÖÜ]{5,}\b")
_SIZE = re.compile(r"\d+(?:[.,]\d+)?\s*(?:kg|g|gr|mg|ml|cl|l|ltr|stk|stück|er)\b", re.IGNORECASE)


# A wrong one of these misleads someone with an allergy or a diet, so the line has to say it.
_FREE_OF = re.compile(r"(?P<of>.*)(?P<how>frei|arm|reduziert)(?:e[mnrs]?)?")
_DIETS = ("bio", "halal", "koscher", "vegan", "vegetarisch")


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


def _is_claim(word: str) -> bool:
    return word.startswith("ohne") or word in _DIETS or _FREE_OF.fullmatch(word) is not None


def _claimed(tokens: Sequence[str], word: str) -> bool:
    """Whether the line itself says the claim, spelled out or cut as tills cut it: `LF`, `LAKT.FR`
    and `GLUTENFR` but not the `G` or `GUT` of a brand, `O.ZUCKER` but no `BOHNE`."""
    if word.startswith("ohne"):
        return any(token == "o" or token.startswith("ohne") for token in tokens)
    if word in _DIETS:
        return any(word in token or (len(token) > 2 and word.startswith(token)) for token in tokens)
    if (claim := _FREE_OF.fullmatch(word)) is None:
        return False

    of, how = claim["of"], claim["how"]

    def cut(token: str) -> bool:
        return any(
            of.startswith(token[:at]) and (how.startswith(token[at:]) or token[at:].startswith(how))
            for at in range(1, len(token))
        )

    together = [first + second for first, second in pairwise(tokens)]
    return any(of + how in token or cut(token) for token in [*tokens, *together])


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
    parts = [letters(part) for part in variety.split()]
    pairs = list(pairwise(parts))
    for index, part in enumerate(parts):
        known = not part or part in _LITTLE_WORDS | given_words | {letters(store)}
        if _is_claim(part):
            if not _claimed(tokens, part):
                faults.append(f"adds {variety.split()[index]!r}, which the line does not say")
            continue
        near = pairs[max(index - 1, 0) : index + 1]
        if not known and not any(
            stands_for(token, part) or any(_explains(token, *pair) for pair in near)
            for token in tokens
        ):
            faults.append(f"adds {variety.split()[index]!r}, which the line does not say")
    return faults
