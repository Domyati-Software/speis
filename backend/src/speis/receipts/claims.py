"""What a text claims about diet and allergies: `Laktosefrei`, `Ohne Zucker`, `Vegan`. The same
reading goes over a receipt line and over the variety a model wrote for it, so the two compare as
sets and no word of one is held against half a claim of the other. Pure."""

import re
from typing import NamedTuple

from speis.foods.product_text import fold

# What tills cut short, by the fewest letters that still say it.
_CUT_SHORT = {
    "laktose": 3,
    "gluten": 3,
    "zucker": 4,
    "zuckerzusatz": 7,
    "koffein": 3,
    "alkohol": 3,
    "kohlensaeure": 3,
    "gentechnik": 3,
    "fett": 4,
}
# Other things a product is without. Next to `ohne X` one of them leaves open whether it is meant.
_THINGS = frozenset(
    {"ei", "eier", "eiweiss", "erdnuss", "farbstoff", "farbstoffe", "fisch", "hefe", "milch"}
    | {"milcheiweiss", "milchzucker", "nuss", "nuesse", "palmoel", "salz", "schwein", "sellerie"}
    | {"senf", "sesam", "soja", "suessstoff", "suessstoffe", "suessungsmittel", "weizen", "zusatz"}
    | _CUT_SHORT.keys()
)
_FREE_CODES = {"lf": "laktose", "lfr": "laktose", "gf": "gluten", "gfr": "gluten", "zf": "zucker"}
_DIETS = ("bio", "halal", "koscher", "vegan", "vegetarisch")
# What only a line that says it may support, in no other word and by no looser cut.
_NUTRIENTS = (
    "koffein",
    "zucker",
    "laktos",
    "gluten",
    "alkohol",
    "fett",
    "protein",
    "eiweiss",
    "salz",
)
_AMOUNT = re.compile(
    r"(?P<less>(?<![^\s(,;])[-\u2010-\u2013\u2212](?=\d))?(?P<figure>\d+(?:[.,]\d+)?)\s*%"
    r"\s*(?P<of>(?:weniger |reduziert(?:er|es)? |mehr |i\. ?)?[^\W\d_]*)"
)
_MEASURED = re.compile(
    r"fett|frucht|fruechte|kakao|saft|fleisch|fisch|vol\b|alk|anteil|gehalt|zubereitung|weniger|mehr|reduziert|"
    + "|".join(_NUTRIENTS)
)
_EXCLUDES = re.compile(
    r"\b(?:o|ohne|kein\w*|zero|sans|senza|without|non?|nicht|free|lfr?|gfr?|zf)\b|frei|free|\b0(?:[.,]0)?\s*%"
)
_ENDING = "(?:e[mnrs]?)?"
_FREE = re.compile(rf"(?:frei|free){_ENDING}")
_FREE_OF = re.compile(rf"(?P<of>.{{2,}}?)(?:(?:frei|free|los){_ENDING})")
_CUT_FREE_OF = re.compile(r"(?P<of>.{3,}?)(?:fre|fr|f)")
_LESS_OF = re.compile(rf"(?P<of>.{{2,}}?)(?P<how>arm|reduziert|red){_ENDING}")
_WITHOUT = re.compile(rf"o|ohne|kein{_ENDING}")
# `Kernlos` is no matter of diet.
_HARMLESS = re.compile(rf"(?:kern|stein|knochen|graeten|naht)los{_ENDING}")
_NEGATED = frozenset({"nicht", "nie", "weder", "not", "non", "without", "sans", "un"})
_FROM = ("von", "from", "of")
_AND = frozenset({"und", "u", "oder"})
_MARKS = frozenset("&+/,;()|")
_TOKEN = re.compile(r"[^\W\d_]+-?|[&+/,;()|]")
# A word that is no claim of a known shape but sounds like one.
_SUSPECT = re.compile(
    r"frei(?!land|lauf)|free|ohne|vegan|veget|veggie|halal|kosch|kosher|laktos|lactos|gluten"
    r"|zero|light|keto|paleo|carb|allerg|diabet|pflanzlich|haltig"
)


class Claims(NamedTuple):
    """`made` as (what it says, of what). `clear` is false when part of the text may be a claim
    but cannot be told for sure. `others` are the words that claim nothing, `left` the same with
    their diet still on: `Bio-Milch` leaves `milch` and `biomilch`."""

    made: frozenset[tuple[str, str]]
    clear: bool
    others: list[str]
    left: list[str]


def sounds_like_a_claim(word: str) -> bool:
    return _SUSPECT.search(word) is not None


def amounts(text: str) -> set[tuple[str, str]]:
    """The percentages with what they measure: `12 % Frucht` is no `12 % Fett`, and `-30 % Zucker`
    or `30 % weniger Zucker` no `30 % Zucker`. A flavour or brand after one is not measured."""
    found: set[tuple[str, str]] = set()
    for amount in _AMOUNT.finditer(fold(text)):
        of = amount["of"].strip()
        less = "weniger " if amount["less"] else ""
        # `1,5% fettarm`, `40% Vol` and `75% gesalzen` measure what the food is known by.
        plain = re.search(r"(?:frei|arm)\w{0,2}$|^ge|^vol$", of)
        measured = of if _MEASURED.search(of) and not plain else ""
        found.add((amount["figure"].replace(",", "."), less + measured))
    return found


def unsupported_nutrients(line: str, variety: str, others: list[str]) -> list[str]:
    """The words of a variety that name a nutrient the line does not clearly contain. Beside
    anything it is without, only `mit` says so: `ZERO SUGAR ZERO KOFFEIN` is not `Mit Koffein`."""
    printed = fold(line)
    excluding = _EXCLUDES.search(printed) is not None

    def contained(word: str) -> bool:
        if excluding:
            return re.search(rf"\bmit {re.escape(word)}", printed) is not None
        return any(
            word in token or (len(token) > 3 and word.startswith(token)) for token in _tokens(line)
        )

    return [
        word
        for word in others
        # `Gesalzen` is about the taste and has a check of its own.
        if (any(nutrient in word for nutrient in _NUTRIENTS) and "gesalz" not in word)
        or (excluding and _thing(word) in _THINGS)
        if not contained(word)
    ]


def _thing(word: str) -> str:
    """`word` in full where a till cuts it in one way only."""
    word = word.replace("lactose", "laktose").replace("sugar", "zucker")
    if word in _THINGS:
        return word
    full = [
        name for name, least in _CUT_SHORT.items() if len(word) >= least and name.startswith(word)
    ]
    return full[0] if len(full) == 1 else word


def excludes(claims: Claims, word: str) -> bool:
    return ("frei", _thing(word)) in claims.made


def _tokens(text: str) -> list[str]:
    text = fold(text)
    # `0 % Zucker` and `Zero Zucker` are without. No other figure is part of a claim.
    text = re.sub(r"(?<![\d.,])0(?:[.,]0+)?\s*%\s*(?!\w*frei)(?=[^\W\d_]{3})", " ohne ", text)
    text = re.sub(rf"\bzero (?=sugar|(?:{'|'.join(sorted(_THINGS))})\b)", "zero ohne ", text)
    text = re.sub(r"\d+(?:[.,]\d+)*\s*(?:%(?:\s*fett\b)?)?", " ", text)
    text = re.sub(r"\b(nicht|non|un)-", r"\1 ", text)
    text = re.sub(r"[-\u2010-\u2013]ohne\b", " ohne", text)
    text = re.sub(r"\bzuck(?:er)?[\s.-]+zus\w*", "zuckerzusatz", text)
    # The dots tell `L.F.` from two brand initials.
    text = re.sub(r"\b([lgz])\.\s?f\b\.?", r" \1f ", text)
    # A compound is one word: `ZUCKER-ZUSATZ` is not about sugar. `Gluten- und` keeps its hyphen.
    text = re.sub(r"(?<=[^\W\d_])[-\u2010-\u2013](?=[^\W\d_])", "", text)
    return _TOKEN.findall(re.sub(r"[\u2010-\u2013]", "-", text))


class _Reader:
    def __init__(self, text: str) -> None:
        self.tokens = _tokens(text)
        self.at = 0
        self.made: set[tuple[str, str]] = set()
        self.clear = True
        self.others: list[str] = []
        self.left: list[str] = []

    def peek(self, ahead: int = 0) -> str:
        at = self.at + ahead
        return self.tokens[at].rstrip("-") if at < len(self.tokens) else ""

    def _without_list(self) -> None:
        """What follows `ohne` or `frei von`: `Zucker und Koffein`."""
        things = [_thing(self.peek())]
        self.at += 1
        while (
            self.peek() in _AND
            and self.peek(1) not in ("mit", "")
            and not _WITHOUT.fullmatch(self.peek(1))
        ):
            things.append(_thing(self.peek(1)))
            self.at += 2
        # `ohne Milch Zucker` and `ohne Laktose & Eiweiss` do not say where the list ends.
        after = self.peek()
        starts_anew = after in _AND and _WITHOUT.fullmatch(self.peek(1))
        if starts_anew or (after in {",", ";", "(", ")"} and _thing(self.peek(1)) not in _THINGS):
            after = ""
        if after in _MARKS or after in _AND or _thing(after) in _THINGS or len(things[0]) < 2:
            self.clear = False
            return
        self.made |= {("frei", thing) for thing in things}

    def _ending(self, word: str, following: str) -> tuple[str, str, int] | None:
        """How the word ends in a claim, as (what it says, of what, tokens used)."""
        if code := _FREE_CODES.get(word):
            return "frei", code, 1
        if _FREE.fullmatch(following) and self.peek(2) not in _FROM and word not in _DIETS:
            return "frei", _thing(word), 2
        if _thing(word) in ("laktose", "gluten") and following == "fr":
            return "frei", _thing(word), 2
        if _HARMLESS.fullmatch(word):
            return None
        if free := _FREE_OF.fullmatch(word):
            return "frei", _thing(free["of"]), 1
        if (cut := _CUT_FREE_OF.fullmatch(word)) and _thing(cut["of"]) in _CUT_SHORT:
            return "frei", _thing(cut["of"]), 1
        if less := _LESS_OF.fullmatch(word):
            how = "reduziert" if less["how"].startswith("red") else "arm"
            if how == "arm" or less["how"] != "red" or _thing(less["of"]) in _CUT_SHORT:
                return how, _thing(less["of"]), 1
        return None

    def _suspended(self) -> bool:
        """`Gluten- und laktosefrei` says both. Whether there was such a list."""
        shared: list[str] = []
        at = self.at
        while self.tokens[at].endswith("-"):
            shared.append(_thing(self.tokens[at].rstrip("-")))
            at += 1
            while at < len(self.tokens) and self.tokens[at] in _AND | _MARKS:
                at += 1
            if at == len(self.tokens):
                return False
        before, self.at = self.at, at
        if (claim := self._ending(self.peek(), self.peek(1))) is None:
            self.at = before
            return False
        how, of, used = claim
        self.made |= {(how, thing) for thing in [*shared, of]}
        self.at += used
        return True

    def _diet(self, word: str) -> bool:
        """`VEG.` can be vegan and vegetarian, so it says neither."""
        for diet in _DIETS:
            if word.startswith(diet) and not word.startswith(("biot", "bion")):
                self.made.add(("diet", diet))
                # The growers' association: `BIOL.` on a till.
                rest = word if word == "bioland" else word.removeprefix(diet)
                if not re.fullmatch(_ENDING, rest):
                    self.others.append(rest)
                    self.left.append(word)
                return True
            if word in (f"dm{diet}", f"ener{diet}", f"rewe{diet}"):
                self.made.add(("diet", diet))
                self.others.append(word.removesuffix(diet))
                self.left.append(word)
                return True
        if (
            len(word) > 2
            and word not in ("vegeta", "biot")
            and len(full := [diet for diet in _DIETS if diet.startswith(word)]) == 1
        ):
            self.made.add(("diet", full[0]))
            return True
        return False

    def read(self) -> Claims:
        while word := self.peek():
            if word in _MARKS:
                self.at += 1
            elif word in _NEGATED:
                self.clear = False
                self.at += 1
            elif self.tokens[self.at].endswith("-") and self._suspended():
                continue
            elif _WITHOUT.fullmatch(word):
                self.at += 1
                self._without_list()
            elif _FREE.fullmatch(word) and self.peek(1) in _FROM:
                self.at += 2
                self._without_list()
            elif word.startswith("ohne"):
                self.made.add(("frei", _thing(word.removeprefix("ohne"))))
                self.at += 1
            elif claim := self._ending(word, self.peek(1)):
                # `Gluten & laktosefrei` leaves open whether it is free of both.
                listed = self.at > 1 and self.tokens[self.at - 1] in _MARKS | _AND
                if listed and _thing(self.tokens[self.at - 2]) in _THINGS:
                    self.clear = False
                self.made.add(claim[:2])
                self.at += claim[2]
            else:
                if not self._diet(word):
                    self.others.append(word)
                    self.left.append(word)
                self.at += 1
        return Claims(frozenset(self.made), self.clear, self.others, self.left)


def read_claims(text: str) -> Claims:
    return _Reader(text).read()
