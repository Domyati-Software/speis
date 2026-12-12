from datetime import date

import msgspec
import pytest

from speis.foods.catalog import (
    Catalog,
    CatalogCategory,
    Names,
    ShelfLife,
    active_catalog_keys,
    food_icon,
    load_catalog,
    match_category_tags,
    tile_label,
)
from speis.foods.predict import predict_expiry, predicted_shelf_life, remember_shelf_life


def test_the_catalog_file_is_valid() -> None:
    catalog = load_catalog()

    assert len(catalog.foods) >= 150
    assert {food.category for food in catalog.foods} == {c.key for c in catalog.categories}
    assert all(food.shelf_life_days.__getattribute__(food.location) for food in catalog.foods)
    assert all(
        category.shelf_life_days.__getattribute__(category.location)
        for category in catalog.categories
    )


def test_fresh_meat_fish_and_cream_default_to_use_by() -> None:
    kinds = {food.key: food.date_kind for food in load_catalog().foods}

    assert kinds["minced_meat"] == kinds["salmon"] == kinds["cream"] == "use_by"
    assert kinds["milk"] == kinds["pasta"] == "best_before"


def test_only_a_built_in_food_has_an_icon() -> None:
    assert food_icon("cream") == "jug"
    assert food_icon(None) is None
    assert food_icon("dropped_from_the_catalog") is None


def test_a_catalog_with_duplicate_keys_is_rejected() -> None:
    raw = msgspec.yaml.encode(load_catalog())
    data = msgspec.yaml.decode(raw)
    data["foods"].append(data["foods"][0])

    with pytest.raises(msgspec.ValidationError, match="unique"):
        msgspec.convert(data, Catalog)


def test_a_catalog_with_unknown_or_duplicate_categories_is_rejected() -> None:
    raw = msgspec.yaml.encode(load_catalog())

    dup = msgspec.yaml.decode(raw)
    dup["categories"].append(dup["categories"][0])
    with pytest.raises(msgspec.ValidationError, match="category keys must be unique"):
        msgspec.convert(dup, Catalog)

    unknown = msgspec.yaml.decode(raw)
    unknown["foods"][0]["category"] = "nonexistent"
    with pytest.raises(msgspec.ValidationError, match="unknown categories"):
        msgspec.convert(unknown, Catalog)


@pytest.mark.parametrize(
    ("name", "label"), [("Milch", "Mi"), ("Hähnchenbrust", "Hä"), ("TK-Gemüse", "Tk"), ("", "?")]
)
def test_tile_label(name: str, label: str) -> None:
    assert tile_label(name) == label


def test_prediction_prefers_the_household_median() -> None:
    assert predicted_shelf_life([5, 9, 7], 14) == 7
    assert predicted_shelf_life([4, 6], 14) == 4
    assert predicted_shelf_life([], 14) == 14
    assert predicted_shelf_life([], None) is None
    assert predict_expiry(date(2026, 12, 4), [], 7) == date(2026, 12, 11)
    assert predict_expiry(date(2026, 12, 4), [], None) is None


def test_only_the_last_five_shelf_lives_are_remembered() -> None:
    assert remember_shelf_life([1, 2, 3, 4, 5], 6) == [2, 3, 4, 5, 6]


def test_category_off_categories_parse_and_match_by_specificity() -> None:
    raw = msgspec.yaml.encode(load_catalog())
    data = msgspec.yaml.decode(raw)
    data["categories"][0]["off_categories"] = ["en:dairies", "en:yogurts"]
    parsed = msgspec.convert(data, Catalog)
    assert parsed.categories[0].off_categories == ["en:dairies", "en:yogurts"]
    assert parsed.categories[1].off_categories == []
    assert "milk" in active_catalog_keys()

    cats = [
        CatalogCategory(
            key="pantry",
            name=Names(de="Vorrat", en="Pantry"),
            tile="cream",
            icon="wheat",
            location="pantry",
            shelf_life_days=ShelfLife(pantry=180),
            off_categories=["en:plant-based-foods", "en:beverages"],
        ),
        CatalogCategory(
            key="spices",
            name=Names(de="Gewürze", en="Spices"),
            tile="amber",
            icon="mortar-pestle",
            location="pantry",
            shelf_life_days=ShelfLife(pantry=730),
            off_categories=["en:condiments", "en:spices"],
        ),
        CatalogCategory(
            key="coffee_tea",
            name=Names(de="Kaffee & Tee", en="Coffee & tea"),
            tile="cream",
            icon="coffee",
            location="pantry",
            shelf_life_days=ShelfLife(pantry=180),
            off_categories=["en:beverages", "en:teas"],
        ),
    ]

    tags = ["en:plant-based-foods", "en:condiments", "en:spices"]
    assert match_category_tags(tags, cats) == "spices"
    # Tie on the same tag position breaks by catalog order (pantry before coffee_tea).
    assert match_category_tags(["en:plant-based-foods", "en:beverages"], cats) == "pantry"
    assert match_category_tags(["en:beverages", "en:teas"], cats) == "coffee_tea"
    assert match_category_tags(["en:unknown-tag"], cats) is None
    assert match_category_tags([], cats) is None
