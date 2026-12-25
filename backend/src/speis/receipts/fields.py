"""What a printed receipt row holds beside the product's name: numbers, quantities, prices with
their sign and tax letters, a deposit. Pure: no database, no network."""

import re
from functools import lru_cache

_TIMES = r"[xX×]"  # noqa: RUF001
# An amount of money. `1,25l` and `0,33 L` are how much a pack holds.
_AMOUNT = r"\d+[,.]\d\d(?!\d|\s?(?i:g|ml|cl|l)\b)"
# `-1,99 A`, `1,99BB`, `3,98- D`, `1,58 €`. No two capitals after an amount are print of a name.
_PRICE = re.compile(rf"-?{_AMOUNT}-?\s*(?:\*?[A-Z]{{0,2}}|€|EUR)(?:\s*\*)?")
# How much a pack holds, which belongs to its name: `150g`, `0,33 L`, `6x1,25l`, `24%`. Kilograms
# with decimals are what the till weighed.
_SIZE = re.compile(
    rf"(?:(?:\d{{1,3}}\s?)?{_TIMES}\s?)?(?:\d+(?:[,.]\d+)?\s?(?:%|(?i:g|ml|cl|l))|\d+\s?(?i:kg))"
)
_FIELDS = (
    _PRICE,
    # A number, a count, or a price that OCR garbled: `191940`, `2`, `279 A`, `0A`, `l,99 A`.
    re.compile(r"[-\d.,\s]*\d[-\d.,\s]*\*?[A-E8]{0,2}W?"),
    re.compile(r"(?=.*\d)[\dlIoO|]{1,3}[,.]\s?[\dlIoO|]{2}\s*[A-E8]{0,2}"),
    # A tax letter, or those of several rows in one box, and the head of the price column.
    re.compile(r"\*?[A-E8]W?|[A-E8]{2,}\*?"),
    re.compile(r"(?i:(?:euro?|€)(?:/kg)?|/?kg)|/.*"),
    # A quantity: `2 x 0,79`, `2 Stk x`, `x 6`, `1,69 x 6`, `0,55 € x 4`, `0,512 kg x 1,99`.
    # The `10x200` of a bin bag is no quantity: nothing apart from it and no price follows its x.
    re.compile(rf"\d{{1,3}}\s*{_TIMES}(?:\s.*|\s*-?{_AMOUNT}.*)?"),
    re.compile(r"\d{0,3}\s*(?i:stk(?![a-wyzäöüß])).*"),
    re.compile(rf"{_TIMES}(?:\s.*|\d.*)?"),
    re.compile(rf"{_AMOUNT}\s*(?:€|EUR)?\s*{_TIMES}.*"),
    re.compile(r"\d+[,.]\d+\s*(?i:kg)\b.*"),
    # A deposit, alone or after the 8-digit number HOFER gives it.
    re.compile(r"\d{8}(?!\d).*|\+?\s*(?i:(?:(?:ein|mehr)weg)?[\s-]*(?:pfand|leergut)).*"),
)
# A price that OCR read into a name's box: `500ml 1,29 A`.
_PRICE_AFTER_NAME = re.compile(rf"\s+(?:-{_AMOUNT}|{_AMOUNT}-?\s*\*?[A-E]{{1,2}}$)")
# The same with an amount that has no tax letter: `Wein 0,75` may be the size of a bottle.
_AMOUNT_AFTER_NAME = re.compile(rf"\s+(?:{_AMOUNT}|\d{{8}}\b)")
# A number or letter that a name can end with as well: `Basis 71`, `Vitamin C`.
_SHORT = re.compile(r"\d{1,3}|[A-Z]")
_ARTICLE_NUMBER = re.compile(r"\d{6}(?!\d)")
_NUMBER_AT_END = re.compile(r"(?:^|\s)\d+(?:[,.]\d+)?$")
_UNIT_AT_START = re.compile(r"(?i:g|kg|ml|cl|l)\b(?!/)")
_TAXED_PRICE = re.compile(rf"-?{_AMOUNT}-?\s*\*?[A-E]{{1,2}}")
_BARE_NUMBER = re.compile(r"\d{1,3}")


@lru_cache(maxsize=4096)
def is_field(box: str) -> bool:
    """Whether a box holds only fields of the row other than the product's name, one or, as in
    `BB 1,99 A`, several."""
    if _SIZE.fullmatch(box):
        return False
    return any(field.fullmatch(box) for field in _FIELDS) or any(
        is_field(box[: gap.start()]) and is_field(box[gap.end() :])
        for gap in re.finditer(r"\s+", box)
    )


def _before_price(box: str) -> str:
    """What `box` holds before a price read into its end."""
    found = _PRICE_AFTER_NAME.search(box)
    return box[: found.start()] if found else box


def _before_field(box: str) -> str:
    """What `box` holds before anything that can be a field."""
    starts = [m.start() for p in (_PRICE_AFTER_NAME, _AMOUNT_AFTER_NAME) if (m := p.search(box))]
    starts += [
        gap.start()
        for gap in re.finditer(r"\s+", box)
        if is_field(box[gap.end() :]) and not _SHORT.fullmatch(box[gap.end() :])
    ]
    return box[: min(starts, default=len(box))]


def starts_numbered(box: str) -> bool:
    """Whether a row that starts with `box` starts with a 6-digit article number."""
    return _ARTICLE_NUMBER.match(box) is not None


def names_on(left: str, right: str) -> bool:
    """Whether the box `right` can go on with the name in the box `left`, or start the name after
    its article number: neither is a field of the row, nor holds one."""
    return (
        any(map(str.isalpha, right))
        and _is_all_name(right)
        and (_ARTICLE_NUMBER.fullmatch(left) is not None or _is_all_name(left))
    )


def _is_all_name(box: str) -> bool:
    return not is_field(box) and _before_field(box) == box


def name_and_rest(boxes: list[str]) -> tuple[str, list[str]]:
    """The name in a row's `boxes` after its number, and the boxes from the first field after
    it. OCR can split a name, `Grana P. ger.`  `150g`  `2,99 A`, so every box up to that field is
    name. The name is empty when OCR lost it. The first box is where the name is printed, so
    letters there are name even where they could be a field, as in `CD` or `Pfand`."""
    boxes = _sizes_whole(boxes)
    name: list[str] = []
    for i, box in enumerate(boxes):
        if not name:
            if _PRICE.fullmatch(box):
                return "", boxes[i:]
            if is_field(box) and (i or sum(map(str.isalpha, box)) < 2):
                continue
            kept = _before_price(box)
        elif is_field(box) and not _ends_name(boxes[i:]):
            return " ".join(name), boxes[i:]
        else:
            kept = _before_field(box)
        name.append(kept)
        if kept != box:
            return " ".join(name), [box[len(kept) :].strip(), *boxes[i + 1 :]]
    return " ".join(name), [] if name else boxes


def _sizes_whole(boxes: list[str]) -> list[str]:
    """The boxes with a size that OCR cut at its unit, `0,33`  `L Cola`, in one."""
    whole: list[str] = []
    for box in boxes:
        if whole and _NUMBER_AT_END.search(whole[-1]) and _UNIT_AT_START.match(box):
            whole[-1] += " " + box
        else:
            whole.append(box)
    return whole


def _ends_name(boxes: list[str]) -> bool:
    """Whether the first of `boxes` is a number that ends the name before it, the `71` of `Lenor
    WSP Basis 71`: only the item's price with its tax letter follows it. A count is followed by
    its `x` or by the price of one, which has no tax letter."""
    number, *rest = boxes
    return (
        _BARE_NUMBER.fullmatch(number) is not None
        and _TAXED_PRICE.fullmatch("  ".join(rest)) is not None
    )
