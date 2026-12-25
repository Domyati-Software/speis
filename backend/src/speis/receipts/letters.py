"""Letters that OCR misreads on a till's small print, put right where no till prints what it
read. Pure: no database, no network."""

import re

# A word that starts with a letter, unlike `2in1Shampoo`.
_WORD = re.compile(r"(?<![^\W_])[^\W\d_][^\W_]*")
# What makes the digit before it a size or a count, also where the till leaves out the spaces:
# `Milch1l`, `Bio1kgRoggenmehl`.
_UNIT = r"(?i:[mcd]?l|liter|k?g|kcal|x|er|pcs|st(?:k|ck|ück)?)(?![a-zäöüß])"
# A `1` after two letters and before another is an `l`: `Mü11s`. After a capital it stays, as a
# capital `L` has a foot and does not look like a `1`.
_ONES = re.compile(rf"(?<=[^\W\d_][a-zäöüß])1+(?=[^\W\d_])(?!{_UNIT})")
# A till prints `10x200` with the letter, as every receipt we have as exact text does.
_TIMES = re.compile(r"(?<=\d)\u00d7(?=\d)")
# Nothing is sold by the `m1`: after a number it is `ml`.
_MILLILITRES = re.compile(r"(?<=\d)(\s?)m1\b")


def printed(text: str) -> str:
    """The text of a box as the till printed it: `Mülls.` for `Mü11s.`, `10x200` for a
    multiplication sign, `250ml` for `250m1`."""
    text = _WORD.sub(lambda word: _ONES.sub(lambda ones: "l" * len(ones[0]), word[0]), text)
    return _MILLILITRES.sub(r"\1ml", _TIMES.sub("x", text))
