"""Whether a product title names a substitute for meat, fish or dairy, so that the food it imitates
is ruled out whoever suggests it: "Aufschnitt Typ Lyoner", "No Milk 3,5%". Pure."""

import re

from speis.foods.product_text import fold

_MEAT = (
    r"(?:fleisch|haehnchen|huhn|chicken|pute|rind|beef|schwein|speck|bacon|schinken|salami|lyoner"
    r"|wurst|mortadella|hack|mett|lachs|thunfisch|tuna|fisch|fish)"
)
_SUBSTITUTE = re.compile(
    # "Type 550" is a flour's grade, and "Typ grob" a texture.
    rf"\btype? (?:\w+[ -])?\w*{_MEAT}|\w{_MEAT}art\b|\b{_MEAT}art\b|\bwie{_MEAT}"
    rf"|\b(?:no|not) (?:milk|cheese|meat|egg|{_MEAT})|\bohne (?:muh|fleisch)\b"
    rf"|{_MEAT}\w*[ -]?(?:ersatz|alternative)|(?:milch|kaese)[ -]?(?:ersatz|alternative)"
    r"|\baus (?:seitan|soja|tofu|linsen|erbsen)\b|\b(?:erbsen|soja|linsen)[ -]?hack"
    r"|\bvegi\b|(?<!mit )\bpf?l?an[tz]z?lich|\b(?:gouda|cheese|chicken) taste\b"
)


def names_substitute(name: str) -> bool:
    return _SUBSTITUTE.search(fold(name)) is not None
