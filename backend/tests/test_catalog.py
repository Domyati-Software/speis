from pathlib import Path
from uuid import uuid4

import msgspec
import pytest

from scripts.food_icons import icon_examples
from speis.db.models import Food, FoodHabit, Location
from speis.foods.catalog import (
    CATALOG_PATH,
    Catalog,
    CatalogCategory,
    Names,
    ShelfLife,
    active_catalog_keys,
    built_in_food_id,
    food_icon,
    load_catalog,
    match_category_tags,
    tile_label,
    valid_food_icons,
)
from speis.foods.predict import (
    Learned,
    Prediction,
    ShelfLifeLayers,
    remember_shelf_lives,
    resolve,
    shelf_life_layers,
)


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
    assert food_icon(None, "spices") == "mortar-pestle"
    assert food_icon("dropped_from_the_catalog", "spices") == "mortar-pestle"
    assert food_icon(None, "pantry") is None
    assert {"mortar-pestle", "salt-shaker"} <= valid_food_icons()


def test_every_catalog_spice_has_a_spice_icon() -> None:
    spices = [food for food in load_catalog().foods if food.category == "spices"]
    assert spices
    assert "spice-jar" not in {food.icon for food in spices}
    assert {food.icon for food in spices} <= {
        "mortar-pestle",
        "salt-shaker",
        "pepper-mill",
        "paprika-powder",
        "chili-powder",
        "curry-powder",
        "garam-masala",
        "onion-powder",
        "garlic-powder",
        "seasoning-mix",
        "sumac",
        "dried-herbs",
        "cloves",
        "nutmeg",
        "cardamom",
        "saffron",
        "cumin",
        "coriander-spice",
        "allspice",
        "cinnamon",
        "ginger",
    }


def test_packaging_and_varieties_have_food_specific_artwork() -> None:
    catalog = load_catalog()
    category_icons = {category.key: category.icon for category in catalog.categories}
    icons = {food.key: food.icon for food in catalog.foods}
    assert {"can", "cylinder", "jar"}.isdisjoint(icons.values())
    assert icons["tuna_can"] == "tuna-can"
    assert icons["cream_cheese"] == "cream-cheese"
    assert icons["pudding"] == icons["protein_pudding"] == "pudding"
    assert icons["yogurt"] == icons["protein_yogurt"] == "yogurt"
    assert icons["milk"] == icons["uht_milk"] != icons["oat_milk"]
    assert category_icons["plant_milk"] == "plant-milk"
    assert category_icons["plant_milk"] != category_icons["dairy"]
    assert {
        icons[key]
        for key in (
            "plant_drink",
            "oat_milk",
            "soy_milk",
            "plant_cream",
            "almond_milk",
            "coconut_drink",
            "rice_milk",
        )
    } == {"plant-milk"}
    assert icons["oat_milk"] != icons["buttermilk"]
    assert icons["onions"] != icons["spring_onions"]
    assert icons["chocolate"] != icons["protein_bar"]
    assert icons["grapes"] != icons["raisins"]
    assert icons["flammkuchen"] == "flammkuchen"
    assert icons["flammkuchen"] != icons["frozen_pizza"]
    assert icons["mozzarella"] == "mozzarella"
    assert icons["mozzarella"] != icons["gouda"]
    assert icons["flour"] != icons["muesli"]
    assert len({icons[key] for key in ("gouda", "cheese_sliced", "feta")}) == 3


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


def test_learned_days_are_the_lower_median_of_the_household_dates() -> None:
    fridge = Location(id=uuid4(), kind="fridge")
    milk = Food(shelf_life_days={"fridge": 14}, category="dairy")

    def layers(recent: list[int]) -> ShelfLifeLayers:
        habit = FoodHabit(recent_shelf_lives={str(fridge.id): recent}, fixed_shelf_lives={})
        return shelf_life_layers(milk, habit, fridge)

    assert layers([5, 9, 7]).learned == Learned(days=7, count=3)
    assert layers([4, 6]).learned == Learned(days=4, count=2)
    assert layers([]) == ShelfLifeLayers(fixed=None, learned=None, built_in=14)


def test_fixed_days_win_then_learned_then_built_in() -> None:
    learned = Learned(days=7, count=3)
    fixed = ShelfLifeLayers(fixed=10, learned=learned, built_in=14)
    assert resolve(fixed) == Prediction(days=10, source="fixed")
    assert resolve(ShelfLifeLayers(fixed=None, learned=learned, built_in=14)) == Prediction(
        days=7, source="learned"
    )
    assert resolve(ShelfLifeLayers(fixed=None, learned=None, built_in=14)) == Prediction(
        days=14, source="built_in"
    )
    assert resolve(ShelfLifeLayers(fixed=None, learned=None, built_in=None)) is None


def test_only_the_last_five_shelf_lives_are_remembered() -> None:
    assert remember_shelf_lives([1, 2, 3, 4, 5], [6]) == [2, 3, 4, 5, 6]


def test_category_off_categories_parse_and_match_by_specificity() -> None:
    raw = msgspec.yaml.encode(load_catalog())
    data = msgspec.yaml.decode(raw)
    data["categories"][0]["off_categories"] = ["en:dairies", "en:yogurts"]
    parsed = msgspec.convert(data, Catalog)
    assert parsed.categories[0].off_categories == ["en:dairies", "en:yogurts"]
    assert "en:plant-based-milk-alternatives" in parsed.categories[1].off_categories
    assert "en:egg-substitutes" in parsed.categories[1].off_categories
    assert next(c for c in parsed.categories if c.key == "leftovers").off_categories == []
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


def test_split_catalog_foods_and_category_fallback_tags() -> None:
    catalog = load_catalog()
    foods = {food.key: food for food in catalog.foods}
    categories = {category.key: category for category in catalog.categories}

    assert foods["salt"].category == "spices"
    assert foods["fresh_yeast"].location == "fridge"
    drink_ids = {
        built_in_food_id("coca_cola"),
        built_in_food_id("pepsi"),
        built_in_food_id("fanta"),
    }
    assert len(drink_ids) == 3
    assert foods["coca_cola"].off_name_words == ["coca", "coke"]
    assert foods["pepsi"].off_name_words == ["pepsi"]
    assert foods["fanta"].off_name_words == ["fanta"]
    assert foods["puff_pastry"].name == Names(de="Blätterteig", en="Puff pastry")
    assert foods["puff_pastry"].variants == []
    assert foods["flammkuchen_dough"].category == "fresh_pasta"

    assert match_category_tags(["en:spices", "en:dried-herbs"]) == "spices"
    assert match_category_tags(["en:beverages", "en:energy-drinks"]) == "drinks"
    assert match_category_tags(["en:alcoholic-beverages", "en:spirits"]) == "alcohol"
    assert "en:sodas" in categories["drinks"].off_categories
    assert "en:spices" in categories["spices"].off_categories


def test_icon_manifest_uses_decoded_catalog_keys(tmp_path: Path) -> None:
    path = tmp_path / "foods.yaml"
    source = CATALOG_PATH.read_text()
    path.write_text(source.replace("icon: tuna-can", 'icon: "tuna-can"') + "\n# icon: ghost\n")
    catalog = load_catalog()
    expected = {entry.icon for entry in [*catalog.categories, *catalog.foods]}
    assert set(icon_examples(path)) == expected
    assert icon_examples(path)["flour"] == ["405", "550", "630", "1050", "Tipo 00"]
    path = tmp_path / "unknown.yaml"
    path.write_text(source.replace("icon: tuna-can", 'icon: "unassigned-artwork"'))
    assert "unassigned-artwork" in icon_examples(path)


@pytest.mark.parametrize(
    ("key", "category"),
    [
        ("fennel", "vegetables"),
        ("parsnips", "vegetables"),
        ("jerusalem_artichoke", "vegetables"),
        ("chard", "vegetables"),
        ("pak_choi", "vegetables"),
        ("sprouts", "vegetables"),
        ("cress", "fresh_herbs"),
        ("lemongrass", "fresh_herbs"),
        ("grapefruit", "fruit"),
        ("squid", "fish"),
        ("surimi", "fish"),
        ("truffles", "vegetables"),
        ("bamboo_shoots", "canned"),
        ("mashed_potatoes", "ready_meals"),
    ],
)
def test_foods_added_for_austrian_titles_sit_on_their_shelf(key: str, category: str) -> None:
    foods = {food.key: food for food in load_catalog().foods}
    assert foods[key].category == category
