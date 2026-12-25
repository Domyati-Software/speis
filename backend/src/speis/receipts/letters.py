"""Single letters that OCR misreads on a till's small print. Pure: no database, no network."""

import re
from difflib import SequenceMatcher

# Where two models read the same letter differently, the letter of these pairs that counts. Small
# print loses the dots of an umlaut, the last stroke of an `m` and the inner strokes of an `M`
# more often than a smudge adds them. The dots of an `Ä` can run together, so one of the models
# reads an `Á`, and the dot of an `i` can run into its stem, which then reads as a `t`. Each rule
# is here because a saved photo shows it.
_PRINTED_OF = {
    ("a", "ä"): "ä",
    ("u", "ü"): "ü",
    ("A", "Ä"): "Ä",
    ("A", "Á"): "Ä",
    ("Á", "A"): "Ä",
    ("Á", "Ä"): "Ä",
    ("n", "m"): "m",
    ("H", "M"): "M",
    ("t", "i"): "i",
}
# A digit within a word that the other model reads as a letter: `Bruzz1kracher`, `BI0`.
_LETTER_FOR = {"1": "li", "0": "O"}
# The rest of a word after a digit that belongs to a size or a count: `Milch1l`, `Eier1Stk`.
_UNIT = re.compile(r"(?:[mcd]?l|liter|k?g|kcal|x|er|pcs|st(?:k|ck|ück)?)(?![^\W_])", re.IGNORECASE)
_WORD = re.compile(r"[^\W_]+")
# A `1` after two letters and before another is an `l`: `Mü11s`.
_ONES = re.compile(r"(?<=[^\W\d_][a-zäöüß])1+(?=[^\W\d_])")
# A till prints `10x200` with the letter, as every receipt we have as exact text does.
_TIMES = re.compile(r"(?<=\d)\u00d7(?=\d)")
# A name ends in a digit after a single letter, `K1`, or after the `No` or `Nr` that announces a
# number, `No1`. After more letters, `Räucher1.`, a till prints none.
_NUMBERED = re.compile(r"(?<![^\W\d_])(?:[^\W\d_]|n[or])$", re.IGNORECASE)
# An abbreviation ends in a period, a size such as `120L` and the lone letter of `MINUS L` do not.
_WORD_END = re.compile(r"(?<!\w)[^\W\d_]{2,}$")
# Nothing is sold by the `m1`: after a number it is `ml`.
_MILLILITRES = re.compile(r"(?<=\d)(\s?)m1\b")


def settled(first: str, second: str) -> str:
    """The text of one box, from what two models read on it, their letters lined up. It is
    `first`, with a letter of `second` only for the pairs in `_PRINTED_OF`, for a digit within a
    word, the comma of a decimal and the period after a word, and with a period that ends the
    box, see `adds_period`."""
    letters = list(first)
    places = [i for i, letter in enumerate(letters) if letter != " "]
    one = "".join(first.split())
    two = "".join(second.split())
    pairs = SequenceMatcher(None, one, two, autojunk=False).get_opcodes()
    for kind, start, end, other_start, other_end in pairs:
        if kind != "replace" or end - start != other_end - other_start:
            continue
        for place, other in zip(places[start:end], two[other_start:other_end], strict=True):
            letters[place] = _seen(first, place, other)
    if adds_period(first, second):
        letters.append(".")
    return "".join(letters)


def adds_period(first: str, second: str) -> bool:
    """Whether only `second` sees a period at the end of the box, after the word it ends with."""
    return (
        second.endswith(".")
        and bool(_WORD_END.search(first))
        and second[-3:-1].lower() == first[-2:].lower()
    )


def _seen(first: str, place: int, other: str) -> str:
    """The letter printed at `place` of `first`, where the other model reads `other`."""
    letter, before, after = first[place], first[:place][-1:], first[place + 1 :][:1]
    if printed_one := _PRINTED_OF.get((letter, other)):
        return printed_one
    if other in _LETTER_FOR.get(letter, "") and _in_word(first, place, place + 1):
        return other
    if {letter, other} == {".", ","}:
        if before.isdigit() and after.isdigit():
            return ","
        if before.isalpha():
            return "."
    return letter


def _in_word(text: str, start: int, end: int) -> bool:
    """Whether the digits from `start` to `end` are misread letters of a word, and not those of a
    size, a count or a name such as `2in1`, `K1` or `No1`: a letter starts the word and stands
    before them, after them comes no digit, decimal or unit, and at the word's end more than a
    letter or `No` comes before them."""
    word = next(word for word in _WORD.finditer(text) if word.start() <= start < word.end())
    return (
        text[word.start()].isalpha()
        and text[start - 1].isalpha()
        and not re.match(r"[.,]?\d", text[end:])
        and not _UNIT.match(text, end)
        and (text[end : end + 1].isalpha() or not _NUMBERED.search(text[:start]))
    )


def printed(text: str) -> str:
    """The text with what no till prints put right, where both models can misread it."""

    def letters(ones: re.Match[str]) -> str:
        return "l" * len(ones[0]) if _in_word(text, *ones.span()) else ones[0]

    return _MILLILITRES.sub(r"\1ml", _TIMES.sub("x", _ONES.sub(letters, text)))
