"""Letters that OCR misreads on a till's small print, put right where no till prints what it
read, or where a second model reads them better. Pure: no database, no network."""

import re
from difflib import SequenceMatcher

# Where two models read the same letter differently, the letter of these pairs that counts. Small
# print loses the dots of an umlaut, the last stroke of an `m` and the inner strokes of an `M`
# more often than a smudge adds them. The dots of an `Ä` can run together, so one of the models
# reads an `Á`.
_PRINTED_OF = {
    ("a", "ä"): "ä",
    ("u", "ü"): "ü",
    ("A", "Ä"): "Ä",
    ("A", "Á"): "Ä",
    ("Á", "A"): "Ä",
    ("Á", "Ä"): "Ä",
    ("n", "m"): "m",
    ("H", "M"): "M",
}
# A digit within a word that the other model reads as a letter: `Räucher1.`, `BI0`.
_LETTER_FOR = {"1": "li", "0": "O"}
# A word that starts with a letter, unlike `2in1Shampoo`.
_WORD = re.compile(r"(?<![^\W_])[^\W\d_][^\W_]*")
# What makes the digit before it a size or a count, whatever comes after it, as a till or OCR can
# leave out the spaces: `Milch1l`, `Bio1kgRoggenmehl`, `Orangen1kgimNetz`.
_UNIT = r"(?i:[mcd]?l|liter|k?g|kcal|x|er|pcs|st(?:k|ck|ück)?|bund)"
# A `1` is an `l` where a word goes on with one and a number does not stand: after a vowel and
# before a small consonant (`Mü11s`), after the first `l` of two (`Mul1s`, `RedBul1Winter`) and in
# `Bruzz1kracher`. Elsewhere it can be a number without its spaces: `ab1Jahr`, `Salami1a`. After a
# capital it stays, as a capital `L` has a foot and does not look like a `1`.
_ONES = re.compile(
    r"(?:(?<=[^\W\d_][aeiouyäöü]|zz)1+(?=[b-df-hj-np-tv-xzß])|(?<=[aeiouyäöü]l)1+(?=[^\W\d_]))"
    rf"(?!{_UNIT})"
)
# A till prints `10x200` with the letter, as every receipt we have as exact text does.
_TIMES = re.compile(r"(?<=\d)\u00d7(?=\d)")
# Nothing is sold by the `m1`: after a number it is `ml`.
_MILLILITRES = re.compile(r"(?<=\d)(\s?)m1\b")
# After a name, three decimals that end a common volume in a `1` are that volume in `l`. A weight
# has its `kg` behind it: `Wasser 0,751`, not `Bananen 0,751 kg`.
_LITRES = re.compile(r"(?<=[^\W\d_] )(0[.,](?:25|33|75))1$")
# What keeps a digit after a letter a digit: another one, a decimal or a unit.
_NUMBER_GOES_ON = re.compile(rf"[.,]?\d|{_UNIT}")
# A name ends in a digit after a single letter, `K1`, or after the `No` or `Nr` that announces a
# number, `No1`. After more letters, `Räucher1.`, a till prints none.
_NUMBERED = re.compile(r"(?<![^\W\d_])(?:[^\W\d_]|n[or])$", re.IGNORECASE)
# An abbreviation ends in a period, a size such as `120L` and the lone letter of `MINUS L` do not.
_WORD_END = re.compile(r"(?<!\w)[^\W\d_]{2,}$")


def printed(text: str) -> str:
    """The text of a box as the till printed it: `Mülls.` for `Mü11s.`, `10x200` for a
    multiplication sign, `250ml` for `250m1`, `0,75l` for `0,751`."""
    text = _WORD.sub(lambda word: _ONES.sub(lambda ones: "l" * len(ones[0]), word[0]), text)
    return _LITRES.sub(r"\1l", _MILLILITRES.sub(r"\1ml", _TIMES.sub("x", text)))


def settled(first: str, second: str) -> str:
    """The text of one box, from what two models read on it, their letters lined up. It is
    `first`, with a letter of `second` only for the pairs in `_PRINTED_OF`, for a digit within a
    word, the comma of a decimal and the period after a word, and with a period that only `second`
    sees at the end of the box, after the word it ends with."""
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
    if (
        second.endswith(".")
        and _WORD_END.search(first)
        and second[-3:-1].lower() == first[-2:].lower()
    ):
        letters.append(".")
    return "".join(letters)


def _seen(first: str, place: int, other: str) -> str:
    """The letter printed at `place` of `first`, where the other model reads `other`."""
    letter, before, after = first[place], first[:place][-1:], first[place + 1 :][:1]
    if printed_one := _PRINTED_OF.get((letter, other)):
        return printed_one
    if other in _LETTER_FOR.get(letter, "") and _in_word(first, place):
        return other
    if {letter, other} == {".", ","}:
        if before.isdigit() and after.isdigit():
            return ","
        if before.isalpha():
            return "."
    return letter


def _in_word(text: str, place: int) -> bool:
    """Whether the digit at `place` is a misread letter of a word, and not that of a size, a count
    or a name such as `2in1`, `K1` or `No1`: a letter starts the word and stands before the digit,
    the number does not go on after it, and at the word's end more than a letter or `No` comes
    before it."""
    return (
        any(word.start() < place < word.end() for word in _WORD.finditer(text))
        and text[place - 1].isalpha()
        and not _NUMBER_GOES_ON.match(text, place + 1)
        and (text[place + 1 : place + 2].isalpha() or not _NUMBERED.search(text[:place]))
    )
