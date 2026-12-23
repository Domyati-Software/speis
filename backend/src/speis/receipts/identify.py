"""What a language model is asked about receipt lines our own matching is unsure of, and what its
answer means. Pure: no network and no database."""

import re
from collections import defaultdict
from collections.abc import Sequence
from typing import Any

import msgspec
from msgspec import Struct

from speis.domain import VARIANT_LENGTH, Category, Variant
from speis.foods.catalog import Catalog, normalized_food_name

# Kept apart from the catalog and the wire format, so `scripts/optimize_identify.py` can rewrite it.
INSTRUCTIONS = (
    "You match lines printed on German and Austrian shop receipts to a household food catalog. "
    "Names are abbreviated by the till; decode brand and product, then choose the food a shopper "
    "would file it under. Do not deliberate."
)
ANSWER_FORMAT = (
    "Answer one string per input line, in order, in `l`:\n"
    "- `<n>|<food key>|<variety>` when a catalog food fits the product.\n"
    "- `<n>|new|<category key>|<short German food name>|<variety>` when it belongs to a "
    "catalog category but no catalog food fits.\n"
    "- `<n>|none` when the catalog does not cover it, such as household goods or cosmetics.\n"
    "`<variety>` is what the line says beyond the food's name, written out in German as on a shelf "
    f"label: brand, kind, flavour, colour or cut. At most {VARIANT_LENGTH} characters, normal "
    "capitals, no abbreviation, size, count or price. Leave out a word you cannot decode, and "
    "never add what the line does not say. Leave it empty when nothing is left."
)
SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"l": {"type": "array", "items": {"type": "string"}}},
    "required": ["l"],
    "additionalProperties": False,
}
# Every household can see the name of a new food, and a receipt someone made up can talk the model
# into any name. So only up to four plain words pass: no number, web address, sentence or markup.
_FOOD_NAME = re.compile(
    r"(?=.{2,48}$)[^\W\d_](?:[^\W\d_]|[&'\u2019/-])*(?: (?:[^\W\d_]|[&'\u2019/-])+){0,3}"
)


class CatalogFoodAnswer(Struct, frozen=True):
    """`variant` is empty when the line says no more than the food, and None without an answer."""

    key: str
    variant: Variant | None = None


class NewFoodAnswer(Struct, frozen=True):
    """A food the catalog lacks, in one of its categories."""

    category: Category
    name: str
    variant: Variant | None = None


class NotCovered(Struct, frozen=True):
    """Not food, or nothing the catalog has a category for."""


type Identified = CatalogFoodAnswer | NewFoodAnswer | NotCovered


class _Answer(Struct):
    lines: list[str] = msgspec.field(name="l")


def system_text(catalog: Catalog, instructions: str = INSTRUCTIONS) -> str:
    foods: dict[str, list[str]] = defaultdict(list)
    for food in catalog.foods:
        foods[food.category].append(f"{food.key}={food.name.de}")
    listed = "\n".join(
        f"[{c.key}] {c.name.de}: {', '.join(foods[c.key])}" for c in catalog.categories
    )
    varieties = "; ".join(
        f"{food.key}: {', '.join(food.variants)}" for food in catalog.foods if food.variants
    )
    return (
        f"{instructions}\n{ANSWER_FORMAT}\n"
        "Where one of these usual varieties fits, use exactly its spelling, also when the line has "
        "another word for it, such as `Halbbitter` for `Zartbitter`. Beside it leave out the "
        "brand, but keep what sets the product apart, such as `Bio` or `Laktosefrei`: "
        f"{varieties}.\n"
        f"Catalog, as `[category key] category: food key=name, ...`:\n{listed}"
    )


def lines_text(store: str, names: Sequence[str]) -> str:
    listed = "\n".join(f"{n}|{' '.join(name.split())}" for n, name in enumerate(names, 1))
    return f"Store: {store}\n{listed}"


def _variant(rest: list[str]) -> str | None:
    return " ".join("|".join(rest).split()) if rest else None


def _identified(parts: list[str], catalog: Catalog) -> Identified | None:
    match parts:
        case ["none", *_]:
            return NotCovered()
        case ["new", category, name, *rest] if _FOOD_NAME.fullmatch(name):
            # The catalog may have the food after all, under the name the model gave.
            wanted = normalized_food_name(name)
            for food in catalog.foods:
                if wanted in (
                    normalized_food_name(food.name.de),
                    normalized_food_name(food.name.en),
                ):
                    return CatalogFoodAnswer(food.key, _variant(rest))
            if any(c.key == category for c in catalog.categories):
                return NewFoodAnswer(category, name, _variant(rest))
        case [key, *rest] if any(food.key == key for food in catalog.foods):
            return CatalogFoodAnswer(key, _variant(rest))
    return None


def parse_answer(text: str, names: Sequence[str], catalog: Catalog) -> dict[str, Identified]:
    """The usable answers by printed name. A line the model skipped, or answered with a food or
    category that does not exist, is left out. Raises `msgspec.DecodeError` for no JSON answer."""
    found: dict[str, Identified] = {}
    for row in msgspec.json.decode(text, type=_Answer).lines:
        number, *parts = (part.strip() for part in row.split("|"))
        if not number.isdecimal() or not 0 < int(number) <= len(names):
            continue
        if (answer := _identified(parts, catalog)) is not None:
            found.setdefault(names[int(number) - 1], answer)
    return found
