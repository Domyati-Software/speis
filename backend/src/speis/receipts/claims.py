"""Words about diet, allergies and nutrients in the variety a model wrote for a receipt line. A
wrong one can hurt someone, so the model's wording never counts: a word has to stand on the line
itself, whole, or as one of a few till codes. Anything else costs the variety, and the member sees
the printed name. Pure."""

import re
from collections.abc import Sequence

from speis.foods.product_text import fold, words

_NUTRIENT = (
    r"koffein|coffein|zucker|sugar|la[kc]tos|gluten|alkohol|fett|protein|eiweiss|salz|suess|schwef"
)
_SENSITIVE = re.compile(
    rf"{_NUTRIENT}|frei(?!land|lauf)|free|reduz|wenig|zero|light|keto|paleo|carb|allerg|diabet"
    r"|haltig|(?<!oester)(?<!frank)reich(?:e[mnrs]?)?$|pflanz|vitamin|^milch$|vollmilch|mager|vega|vege|veggi"
    r"|halal|kosch|kosher|^bio|bio$|^gezuck|^ohne|^kein|^nicht"
    r"|^un(?!d|gar|ser|ter)|^ent(?!en)|^sans$|^(?!(?:w|f|d|al|ch|schw)arm)\w+arm(?:e[mnrs]?)?$"
    r"|(?<!kern)(?<!stein)(?<!knochen)(?<!graeten)los(?:e[mnrs]?)?$"
)
# Says all of its claim in one word, wherever it stands on the line.
_WHOLE_CLAIM = re.compile(
    r"\w{2,}(?:frei|arm|reduziert)(?:e[mnrs]?)?|(?:bio|halal|koscher|vegan|vegetarisch)(?:e[mnrs]?)?"
)
_ENDING = re.compile(r"(?<=frei|.arm|iert|egan|isch)e[mnrs]?$")
_CODES = {
    "laktosefrei": r"\b(?:lfr?|l\.\s?f|lak(?:t(?:ose?)?)?[.\s-]*fr(?:ei\w*)?)\b",
    "glutenfrei": r"\b(?:gfr?|g\.\s?f|glut(?:en)?[.\s-]*fr(?:ei\w*)?)\b",
    "alkoholfrei": r"\balk(?:ohol)?[.\s-]*fr(?:ei\w*)?\b",
    "zuckerfrei": r"\bzf\b",
    "fettreduziert": r"\bfett?[.\s-]*red\b",
    "entkoffeiniert": r"\bentkoff\b",
    "vollmilch": r"\bvollm(?:ilch\w*)?\b",
}
# From here on a line may say what the food is without, or has less of.
_LIMITS = re.compile(
    r"\b\w+[\s.-]+(?:frei(?:e[mnrs]?)?\b(?!\s+von)|free\b(?!\s+from)|reduz)"
    r"|\b(?:o\b|ohne|kein|nicht|non\b|no\b|sans|senza|without|zero|free|frei\b|weniger|unter|max|bis"
    r"|mind|reduz)|%|(?<!\w)[-\u2212]\s?\d"
)
# Words that turn a food into something else. A variety that leaves one out says the opposite:
# "Mit Fleisch" for `FLEISCHALTERNATIVE`, "Salami" for `VEGANE SALAMI PIZZA`.
_QUALIFIERS = tuple(
    re.compile(stems)
    for stems in (
        r"\bveg(?:an|et|gi|\b)|pflanz|plant\W?based",
        r"alternativ|altern\b|ersatz|imitat|\blike\b|\btype?\b(?!\W*\d)",
        r"seitan|tofu|linsen|erbsen|soja(?!\W?so(?:ss|sauc))",
        r"geschm|aroma\b|flavou?r|note\b|taste\b",
        # `SCHNITZEL WIENER ART` is not from veal.
        r"\bart\b|\bnach \w+art\b|\bstyle\b|\bwie\b",
    )
)
_NEGATED = re.compile(r"\b(?:nicht|non|not|un|praktisch|nahezu|fast|beinahe)\b")
_PERCENT = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")
_JOINED = re.compile(r"\b(?:und|oder|mit)\b|[&+,;/]|-(?!\w)")


def _plain(word: str) -> str:
    return _ENDING.sub("", word)


def evidence(printed: str) -> str:
    """The part of a line whose words say what the food is."""
    limit = _LIMITS.search(fold(printed))
    return fold(printed)[: limit.start()] if limit else fold(printed)


def unsupported_claims(printed: str, usual: Sequence[str], variety: str) -> list[str]:
    """What the variety says about diet, allergies or nutrients that the line does not say in the
    same word. A percentage has to be one of the food's `usual` varieties."""
    line, text = fold(printed), fold(variety)
    said = [word for word in words(variety) if is_sensitive(word)]
    percentages = {figure.replace(",", ".") for figure in _PERCENT.findall(text)}
    listed = {figure.replace(",", ".") for kind in usual for figure in _PERCENT.findall(fold(kind))}
    faults = [f"{figure} %" for figure in sorted(percentages - listed)]
    # `Gluten & laktosefrei` and `Vegan mit Zucker` say more than their words do.
    if said and _JOINED.search(_PERCENT.sub(" ", text)):
        return [*faults, variety]
    # `VEGGIE/VEGAN WURST` does not say which.
    if "vegan" in map(_plain, said) and re.search(r"\bveg(?:gie|etarisch)", line):
        return [*faults, variety]
    codes = {claim for claim, code in _CODES.items() if re.search(code, line)}
    claims = set() if _NEGATED.search(line) else {_plain(word) for word in words(line)} | codes
    before = set(words(evidence(printed)))
    return faults + [
        word
        for word in said
        if (_plain(word) not in claims if _WHOLE_CLAIM.fullmatch(word) else word not in before)
        and not (word in _CODES and word in claims)
        and not (word == "zero" and "zero" in words(line))
    ]


def leaves_out_a_qualifier(printed: str, food_name: str, variety: str) -> bool:
    """The food's own name may keep the word: `Veggie-Wurst` with the variety "Salami"."""
    label = fold(f"{food_name} {variety}")
    return any(stems.search(fold(printed)) and not stems.search(label) for stems in _QUALIFIERS)


def is_sensitive(word: str) -> bool:
    return _SENSITIVE.search(word) is not None
