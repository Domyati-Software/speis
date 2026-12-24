from collections.abc import Sequence
from functools import cache
from pathlib import Path
from uuid import UUID, uuid5

import msgspec

from speis.domain import Category, DateKind, StockKind, TileHue, Variant

SPEIS_NAMESPACE = UUID("6f1c7a52-3d0e-4b8e-9a51-0c8f2e7d4b19")
CATALOG_PATH = Path(__file__).with_name("foods.yaml")


class Names(msgspec.Struct, frozen=True):
    de: str
    en: str


class ShelfLife(msgspec.Struct, frozen=True, omit_defaults=True, forbid_unknown_fields=True):
    fridge: int | None = None
    freezer: int | None = None
    pantry: int | None = None


class CatalogCategory(msgspec.Struct, frozen=True, forbid_unknown_fields=True):
    key: Category
    name: Names
    tile: TileHue
    icon: str
    location: StockKind
    shelf_life_days: ShelfLife
    opened_days: int | None = None
    date_kind: DateKind = "best_before"
    avg_price_cents: int = 200
    off_categories: list[str] = msgspec.field(default_factory=list)


class CatalogFood(msgspec.Struct, frozen=True, forbid_unknown_fields=True):
    key: str
    name: Names
    aliases: list[str]
    category: Category
    icon: str
    location: StockKind
    shelf_life_days: ShelfLife
    off_categories: list[str]
    off_name_words: list[str] = msgspec.field(default_factory=list)
    variants: list[Variant] = msgspec.field(default_factory=list)
    needs_variant: bool = False
    opened_days: int | None = None
    date_kind: DateKind = "best_before"
    short: Names | None = None
    pack_size: int | None = None
    avg_price_cents: int | None = None

    @property
    def id(self) -> UUID:
        return built_in_food_id(self.key)


class Catalog(msgspec.Struct, frozen=True, forbid_unknown_fields=True):
    categories: list[CatalogCategory]
    starter: list[str]
    foods: list[CatalogFood]

    def __post_init__(self) -> None:
        category_keys = [c.key for c in self.categories]
        if len(set(category_keys)) != len(category_keys):
            raise ValueError("category keys must be unique")
        keys = [food.key for food in self.foods]
        if len(set(keys)) != len(keys):
            raise ValueError("food keys must be unique")
        if missing := set(self.starter) - set(keys):
            raise ValueError(f"starter foods not in the catalog: {sorted(missing)}")
        if unknown := {food.category for food in self.foods} - set(category_keys):
            raise ValueError(f"foods reference unknown categories: {sorted(unknown)}")


def built_in_food_id(key: str) -> UUID:
    return uuid5(SPEIS_NAMESPACE, key)


def tile_label(name: str) -> str:
    letters = [char for char in name if char.isalpha()]
    return "".join(letters[:2]).capitalize() if letters else "?"


@cache
def load_catalog(path: Path = CATALOG_PATH) -> Catalog:
    return msgspec.yaml.decode(path.read_bytes(), type=Catalog)


@cache
def _food_icons() -> dict[str, str]:
    return {food.key: food.icon for food in load_catalog().foods}


@cache
def valid_food_icons() -> frozenset[str]:
    """All icon keys bundled in the catalog (categories and foods)."""
    catalog = load_catalog()
    return frozenset(
        [
            *(category.icon for category in catalog.categories),
            *(food.icon for food in catalog.foods),
        ]
    )


def food_icon(key: str | None, category: Category | None = None) -> str | None:
    """A food's default icon: the catalog entry's icon, or the spice icon for any food in the
    spices category. Other custom foods have none and show their letters."""
    if key is not None and (icon := _food_icons().get(key)) is not None:
        return icon
    if category == "spices" and (spices := built_in_categories().get("spices")) is not None:
        return spices.icon
    return None


RETIRED_CATEGORIES: dict[str, Category] = {
    "mushrooms": "vegetables",
    "cake": "bread",
    "frozen_produce": "frozen",
    "ice_cream": "frozen",
    "soups": "ready_meals",
    "mixes": "sauces",
    "pantry": "baking",
    "snacks": "sweets",
}


@cache
def built_in_categories() -> dict[str, CatalogCategory]:
    return {category.key: category for category in load_catalog().categories}


def catalog_shelf_life(food_days: dict[str, int], category: Category, kind: str) -> int | None:
    """Use the food's own shelf life or the defaults from its built-in category."""
    if food_days:
        return food_days.get(kind)
    defaults = built_in_categories().get(category)
    return getattr(defaults.shelf_life_days, kind, None) if defaults else None


@cache
def active_catalog_keys() -> frozenset[str]:
    return frozenset(food.key for food in load_catalog().foods)


@cache
def catalog_food_ids() -> frozenset[UUID]:
    return frozenset(food.id for food in load_catalog().foods)


def normalized_food_name(name: str) -> str:
    """Case- and whitespace-normalized food name used for exact catalog and duplicate matching."""
    return " ".join(name.casefold().split())


@cache
def _catalog_names() -> dict[str, UUID]:
    return {
        normalized_food_name(name): food.id
        for food in load_catalog().foods
        for name in (food.name.de, food.name.en)
    }


def catalog_match(name: str) -> UUID | None:
    return _catalog_names().get(normalized_food_name(name))


def match_category_tags(
    tags: Sequence[str],
    categories: Sequence[CatalogCategory] | None = None,
) -> Category | None:
    """The most specific catalog category whose `off_categories` appear in `tags`."""
    if not tags:
        return None
    position = {tag: i for i, tag in enumerate(tags)}
    catalog_categories = load_catalog().categories if categories is None else categories
    best = min(
        (
            (
                -max(position[tag] for tag in category.off_categories if tag in position),
                i,
                category.key,
            )
            for i, category in enumerate(catalog_categories)
            if any(tag in position for tag in category.off_categories)
        ),
        default=None,
    )
    return best[2] if best is not None else None


@cache
def _catalog_foods() -> dict[str, CatalogFood]:
    return {food.key: food for food in load_catalog().foods}


def catalog_price_cents(food_key: str | None, category: Category) -> int:
    """German fallback reference price for a food or category."""
    if (
        food_key is not None
        and (food := _catalog_foods().get(food_key)) is not None
        and food.avg_price_cents is not None
    ):
        return food.avg_price_cents
    defaults = built_in_categories().get(category)
    return defaults.avg_price_cents if defaults else 200
