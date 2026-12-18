import csv
import subprocess
import sys
from importlib.resources import files
from pathlib import Path

import pytest
from litestar.testing import AsyncTestClient

from speis.foods.catalog import built_in_food_id, load_catalog
from speis.foods.product_names import (
    ProductMatch,
    barcode_prediction,
    is_non_food_product,
    receipt_match,
)
from speis.foods.product_text import clean_name
from tests.conftest import MakeUser, main_household

# A wine of no one colour or a juice of no one fruit has no food: it suggests its shelf.
_SHELVES = {"alcohol shelf": "alcohol", "drinks shelf": "drinks"}


def _assert_suggests(name: str, store: str, expected: str | None) -> None:
    match = receipt_match(name, store)
    assert match is not None
    if expected in _SHELVES:
        assert (match.preferred, match.suggested_category) == (None, _SHELVES[expected])
    else:
        assert match.preferred == (built_in_food_id(expected) if expected else None)


def test_default_brand_rebuild_matches_the_shipped_table(tmp_path: Path) -> None:
    script = Path(__file__).parents[1] / "scripts/build_retail_brands.py"
    output = tmp_path / "brands.tsv"
    subprocess.run([sys.executable, str(script), "--output", str(output)], check=True)
    assert output.read_bytes() == files("speis.foods").joinpath("retail_brands.tsv").read_bytes()


def test_retail_brand_catalog_is_valid_and_covers_all_kinds() -> None:
    catalog = load_catalog()
    catalog_keys = {food.key for food in catalog.foods}
    category_keys = {category.key for category in catalog.categories}
    text = files("speis.foods").joinpath("retail_brands.tsv").read_text(encoding="utf-8")
    rows = list(csv.DictReader(text.splitlines(), delimiter="\t"))

    kinds = {row["kind"] for row in rows}
    assert kinds == {
        "non_food",
        "single_food",
        "store_brand",
        "multi_food",
        "single_category",
        "brand_as_food",
    }
    assert sum(row["kind"] == "non_food" for row in rows) >= 300
    assert sum(row["kind"] == "single_food" for row in rows) >= 450
    assert sum(row["kind"] == "store_brand" for row in rows) >= 50
    assert sum(row["kind"] == "brand_as_food" for row in rows) >= 50
    assert sum(row["kind"] == "single_category" for row in rows) >= 50

    for row in rows:
        if row["kind"] == "single_food":
            assert row["food"] in catalog_keys
            assert row["category"] == ""
        elif row["kind"] in ("single_category", "brand_as_food"):
            assert row["food"] == ""
            assert row["category"] in category_keys
        else:
            assert row["food"] == ""
            assert row["category"] == ""


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Single-food brands with varieties / pack sizes / flavours
        ("Milka Alpenmilch", "chocolate"),
        ("Milka Noisette 100g", "chocolate"),
        ("Milka Multipack", "chocolate"),
        ("Milka Ice Cream Sandwich", "ice_cream"),
        ("Ritter Sport Marzipan", "chocolate"),
        ("Lindt Orange", "chocolate"),
        ("Haribo Goldbären Minis", "gummy_bears"),
        ("Haribo Tropifrutti", "gummy_bears"),
        ("Katjes Kirsche", "gummy_bears"),
        ("Pringles Paprika", "crisps"),
        ("Chio Paprika", "crisps"),
        ("Funny-frisch Paprika", "crisps"),
        ("Lay's Salz", "crisps"),
        ("Capri-Sun Orange", "orange_juice"),
        ("Granini Orange", "orange_juice"),
        ("Granini Apfel", "apple_juice"),
        ("Bionade Zitrone", "bionade"),
        ("Red Bull Wassermelone", "red_bull"),
        ("Monster Mango", "monster_energy"),
        ("Fanta Exotic", "fanta"),
        ("Bizzl Orange", "bizzl"),
        ("Bizzl Zitrone", "bizzl"),
        ("Bizzl Mineralwasser", "water"),
        ("Deit Tropische Früchte", "deit"),
        ("Coca-Cola Zero", "coca_cola"),
        ("Pepsi Max", "pepsi"),
        ("Sprite", "sprite"),
        ("Paulaner Spezi Zero", "paulaner_spezi"),
        ("Veltins Zitrone", "beer"),
        ("Krombacher Zitrone", "beer"),
        ("Beck's Zitrone", "beer"),
        ("Tchibo Feine Milde", "coffee"),
        ("Dallmayr Classic", "coffee"),
        ("Bonne Maman Aprikose", "jam"),
        ("Bonne Maman Biscuits Kokosnuss", "biscuits"),
        ("Teekanne Pfefferminze", "peppermint_tea"),
        ("Ostmann Kardamom", "cardamom"),
        ("Ostmann Nelken ganz", "cloves"),
        ("Zwiebel Granuliert", "onion_powder"),
        ("Safran gemahlen", "saffron"),
        ("Garam Masala Gewürzmischung", "garam_masala"),
        ("FALA OMA'S HEFE", "fresh_yeast"),
        ("Flying Goose Sriracha", "hot_sauce"),
        ("Alpro Mandeldrink", "almond_milk"),
        # Multi-food brands with product clues and safe fallthrough
        ("Kinder Riegel", "chocolate"),
        ("Kinder Country", "chocolate"),
        ("Kinder Bueno White", "chocolate"),
        ("Barilla Spaghetti No. 5", "spaghetti"),
        ("Barilla Penne Rigate", "pasta"),
        ("Barilla Fusilli Pasta Nr.98", "pasta"),
        ("Iglo Erbsen", "frozen_peas"),
        ("Iglo Spinat", "frozen_spinach"),
        ("Iglo Filegro", "fish_fillet"),
        ("Iglo Schlemmerf.", "fish_bake"),
        ("Dr. Oetker Pudding", "pudding"),
        ("Ovomaltine Crunchy Cream 380g", "chocolate_spread"),
        ("Ovomaltine Crunchy Biscuit", "biscuits"),
        ("Ovomaltine Crunchy Müsli", "muesli"),
        ("Coppenrath & Wiese Unsere Goldstücke", "rolls"),
        ("Exquisa Quark-Genuss", "quark"),
        ("Exquisa Käsekuchen-Snack", "cake"),
        ("Langnese Flotte Biene", "honey"),
        ("Kölln Echte Kernige", "oats"),
        ("Kölln Blütenzart 500 g", "oats"),
        ("Kölln Schoko Müsli", "muesli"),
        ("Gutfried Vegetarische Fleischwurst", "veggie_sausage"),
        ("Gutfried Chicken Nuggets", "chicken_nuggets"),
        ("Gutfried Roast Chicken", "chicken_slices"),
        ("Gutfried Vegan Chicken Nuggets", "veggie_schnitzel"),
        ("Müller Doppeldecker Schoko", "pudding"),
        ("Müller Doppel Decker", "pudding"),
        ("Müller Milchreis", "rice_pudding"),
        ("Milram Buttjer 150 g", "cheese_sliced"),
        ("Milram Quark", "quark"),
        ("JT Global Food Bio Tofu Natur", "tofu"),
        ("JT Global Food Chicken Wings", "chicken_legs"),
        ("JT Global Food Chicken Nuggets", "chicken_nuggets"),
        ("Vivil Kräuter-Minz", "cough_drops"),
        ("Vivil Kräuter Mint", "cough_drops"),
        ("Vivil Limette Minz", "hard_candy"),
        ("Knoppers Nussriegel", "chocolate_bar"),
        # German supermarket & discounter private labels (REWE, Kaufland, ALDI, Lidl, EDEKA)
        ("REWE Bio Vollmilch 3,5%", "milk"),
        ("ja! Vollmilch 3,5%", "milk"),
        ("ja! Mineralwasser (Medium)", "water"),
        ("ALDI Nord Butter", "butter"),
        ("Gut & Günstig Butter", "butter"),
        ("Milsani Vollmilch", "milk"),
        ("Milbona Gouda", "gouda"),
        ("Alnatura Bauernhof Nudeln", "pasta"),
        ("Cucina Mozzarella Classic", "mozzarella"),
        ("Chef select Feldsalat Mix", "lambs_lettuce"),
        ("Berchtesgadener Land Butter 250g", "butter"),
        ("Berchtesgadener Land Frucht & Knusper Himbeere", "yogurt"),
        ("Herta Finesse Putenbrust", "turkey_slices"),
        ("Herta Finesse Schinken", "ham"),
        ("Hofglück Bratwurst", "bratwurst"),
        ("Hofglück Speckstreifen", "bacon"),
        ("Speckstreifen 125 g", "bacon"),
        ("Hofglück Lyoner in Streifen", "lyoner"),
        ("The Wonder Grillspieße", "veggie_skewers"),
        ("The Wonder Burger", "veggie_burger"),
        ("Mutti Passierte Tomaten", "passata"),
        ("Mutti Tomatenmark", "tomato_paste"),
        ("Maggi Ravioli in Tomatensauce", "canned_ravioli"),
        ("Knorr Fix Nudel Brokkoli Auflauf", "sauce_mix"),
        ("Beltane biofix Chicken Kashmir", "sauce_mix"),
        ("Beltane Fix Chicken Kashmir", "sauce_mix"),
        ("Seitenbacher Protein Pulver", "protein_powder"),
        ("G&G Paprika Mix 500 g", "bell_pepper"),
        ("G&G Thunfischfilets im eigenen Saft", "tuna_can"),
        ("K-Classic Thunfischfilets in Sonnenblumenöl", "tuna_can"),
        ("G&G Thunfischfilet frisch", "fish_fillet"),
        ("K-Classic Thunfischfilet TK", "fish_fillet"),
        ("Thunfischfilet", "fish_fillet"),
        ("Galbani Parmesan Ger.", "parmesan"),
        ("Galbani Grana Padano Ger.", "parmesan"),
        ("Galbani Grana Padano gerieben", "parmesan"),
        ("Meggle Kräuterbutter Kräutertube", "butter"),
        ("Meggle vegane Kräutertube", "veggie_spread"),
        ("Whiskas Crunch mit Huhn", "cat_treats"),
        ("Whiskas Trockenfutter Lachs", "cat_dry_food"),
        ("K-CLASSIC Zucker 1kg", "sugar"),
        ("Clever Urquelle Still 1,5L", "water"),
        ("Clever Eiscafé Cappuccino", "iced_coffee"),
        ("Iced coffee 250 ml", "iced_coffee"),
        ("Starbucks Iced Coffee", "iced_coffee"),
        ("Starbucks Iced Latte Vanilla", "iced_coffee"),
        ("Starbucks Pike Place Roast", "coffee"),
        ("Starbucks Kaffeebohnen", "coffee"),
        ("Innocent Smoothie Mango", "smoothie"),
        ("Jausensackerl Klassik", "packed_lunch"),
        ("Sonnenblumenweckerl mit Beinschinken", "filled_roll"),
        ("Sonnenbw./Gouda", "filled_roll"),
        ("Sonnenblumenweckerl", "rolls"),
        ("BILLA Free Naturjoghurt", "yogurt"),
        ("Tonis Freilandeier M", "eggs"),
        ("Full Speed Regular", "energy_drink"),
        ("Hofstädter Rind-Hüftsteak", "beef"),
        ("Hofstädter Frankfurter", "sausages"),
        ("Hofstädter Schinken", "ham"),
        ("Ja! Natürlich Topfen", "quark"),
        ("Wunderlinge Erdäpfel", "potatoes"),
        ("Vegavita Räuchertofu", "tofu"),
        ("Simply Good Babyspinat", "spinach"),
        ("Omis Schmankerl Linsensuppe", "soup"),
        ("Wegenstein Rotwein", "red_wine"),
        # Short German compound head nouns
        ("APFELSAFT", "apple_juice"),
        ("ROGGENMEHL", "flour"),
        ("WEIZENBIER", "beer"),
        ("SONNENBLUMENÖL", "sunflower_oil"),
        ("PFEFFERMINZTEE", "peppermint_tea"),
        ("JA! MARKENBUTTER", "butter"),
        ("JA DOPPELKEKS", "biscuits"),
        ("Bio Organic Speisezwiebeln", "onions"),
        ("Bio Organic Knoblauch", "garlic"),
        # Netto's fruit and vegetables. Mushrooms read as mushrooms under either kind.
        ("Markttag Mandarinen", "mandarins"),
        ("Markt Tag Rote Zwiebeln", "onions"),
        ("Markttag Kulturchampignons", "mushrooms"),
        ("MAX'S WORLD Kauknochen Rinderhaut", "dog_treats"),
        ("MAX'S WORLD Kroketten", "dog_dry_food"),
        ("MILA'S WORLD Häppchen in Sauce", "cat_wet_food"),
        ("MILA'S WORLD Katzensticks", "cat_treats"),
        # From the stores' own product listings.
        ("Wasa Vollkorn", "crispbread"),
        ("Funny-frisch Chipsfrisch Ungarisch", "crisps"),
        ("Havana Club Especial", "rum"),
        ("Tanqueray Dry Gin", "gin"),
        ("Vita Cola 1,5l", "cola"),
        # A store's few titles of a brand do not undo its default.
        ("CORNY Schoko", "cereal_bars"),
        ("De Beukelaer Prinzenrolle", "biscuits"),
        ("Delverde Fusilli", "pasta"),
        ("McCain Pommes Frites", "fries"),
        # Flink prints full product titles.
        ("Golden Toast American Sandwich 375g", "toast"),
        ("Golden Toast Burger Brötchen", "burger_buns"),
        ("Hohes C Plus Eisen 1l", "multivitamin_juice"),
        ("Hohes C Multivitamin", "multivitamin_juice"),
        # A Hohes C bottle that names no flavour is its orange juice; a named one stays its own.
        ("HOHES C SONNENGOLD 0,75L.FL.", "orange_juice"),
        ("Hohes C Apfel 0,75L.FL.", "apple_juice"),
        ("Hohes C Mild Apfelsaft", "apple_juice"),
        ("Hohes C Bio Traubensaft", "grape_juice"),
        ("Hohes C Vitamin Wasser", "water"),
        # Bresso sells fresh cheese spreads; another soft cheese stays its own food.
        ("BRESSO FEINKRAEUT.", "cream_cheese"),
        ("Brie", "camembert"),
        ("Bresso Brie", "camembert"),
        ("BRESSO KNOBLAUCH", "cream_cheese"),
        ("Rewe Beste Wahl Urväter Schnitten 500g", "bread"),
        # Doughnuts, tartlets and seasoning mixes have foods of their own.
        ("Mini Donuts", "donuts"),
        ("Schoko Donuts", "donuts"),
        # A doughnut's name or shape on another product leaves that product.
        ("Mini Pizzadonut Flammkuchen", "flammkuchen"),
        ("Donut chocolat cake", "cake"),
        ("Donut Ringe", "peanut_puffs"),
        ("Donuts Erdnuss Original", "peanut_puffs"),
        # A food named before `Geschmack` that is no flavour food stays the product.
        ("Gouda Geschmack", "gouda"),
        ("Heinz Tomato Ketchup Gewürzgurken Geschmack", "ketchup"),
        ("Croissant", "croissants"),
        ("Apfel-Streuseltörtchen", "cake"),
        ("Universal Würzmischung", "seasoning_mix"),
        ("Asia Würzer", "seasoning_mix"),
        ("Kräutersalz", "herb_salt"),
        ("Choclait Chips Original", "chocolate"),
        ("Nimm2 Lachgummi Joghurt", "gummy_bears"),
        ("nimm2 Lach Gummi Happies", "gummy_bears"),
        ("nimm2 Bonbons", "hard_candy"),
        ("Bautz'ner Gewürzgurken", "pickles"),
        ("Bautz'ner Senf mittelscharf", "mustard"),
        ("Orangen Limonade", "orange_soda"),
        ("Limonade Orange", "orange_soda"),
        ("Zitronen Limonade", "lemon_soda"),
        ("Kirsch Limonade", "fruit_soda"),
        ("Limonade Maracuja", "fruit_soda"),
        ("Kiwi Limonade", "fruit_soda"),
        ("Limonade", "fruit_soda"),
    ],
)
def test_brand_and_product_name_recognition(name: str, expected: str) -> None:
    assert not is_non_food_product(name)
    assert receipt_match(name) == ProductMatch(built_in_food_id(expected))
    assert barcode_prediction(name, name, None).match == ProductMatch(built_in_food_id(expected))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # "geschnitten" is how a food is cut, not a sign of a spice.
        ("Bauernbrot geschnitten", "bread"),
        ("Bauchspeck geschnitten", "bacon"),
        ("Kochschinken geschnitten", "ham"),
        ("Gouda geschnitten", "gouda"),
        ("Zwiebeln geschnitten", "onions"),
        # A cut spice or herb keeps it.
        ("Rosmarin geschnitten", "rosemary"),
        ("Schnittlauch geschnitten", "chives"),
        ("Ingwer geschnitten", "ginger"),
        ("Zwiebeln granuliert", "onion_powder"),
    ],
)
def test_a_sliced_food_keeps_its_food(name: str, expected: str) -> None:
    assert receipt_match(name) == ProductMatch(built_in_food_id(expected))
    assert barcode_prediction(name, name, None).match == ProductMatch(built_in_food_id(expected))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A cut such as Schnitzel or Gulasch defaults to a species, but the named animal wins.
        ("Hähnchenschnitzel geschnitten", "chicken_breast"),
        ("Hendl Schnitzel", "chicken_breast"),
        ("Putengulasch", "turkey_breast"),
        ("Kalbsschnitzel geschnitten", "beef"),
        ("Kalbs-Schnitzel", "beef"),
        ("ZQX Kalbsschnitzel natur", "beef"),
        ("ZQX Kalbsrahmschnitzel", "beef"),
        ("24/7 BIO Kalbsschnitzel natur", "beef"),
        ("Schweinegulasch", "pork"),
        ("Schweineschnitzel", "pork"),
        ("Rindergulasch", "beef"),
        # Minced meat is no animal's food, so the animal leaves it alone.
        ("Hackfleisch Schwein", "minced_meat"),
        # Game and lamb have foods of their own.
        ("Hirschgulasch geschnitten", "game"),
        ("ZQX Reh-Steak aus der Keule", "game"),
        ("Lammschnitzel", "lamb"),
        ("ZQX Lamm-Kotelett", "lamb"),
        # An animal without a food of its own gets no species default.
        ("Gänsegulasch", None),
        # An English animal word counts too, so "Wild" here is no game.
        ("Wild Prairie Beef Jerky", "beef"),
    ],
)
def test_the_named_animal_beats_the_cut_default(name: str, expected: str | None) -> None:
    food = None if expected is None else built_in_food_id(expected)
    for match in (receipt_match(name), barcode_prediction(name, name, None).match):
        assert match is not None
        assert match.preferred == food


@pytest.mark.parametrize(
    ("name", "cleaned"),
    [
        ("SAFT 0,75L.FL.", "SAFT"),
        ("SAFT O,75L FL", "SAFT"),
        ("SAFT FL.", "SAFT"),
        ("EIER 10 STK", "EIER"),
        ("RIEGEL 2 x 10 STK", "RIEGEL"),
        ("RIEGEL 2x10 STK", "RIEGEL"),
        # FL before a name abbreviates Fleisch, not Flasche.
        ("FL.SALAT", "FL.SALAT"),
        ("FL. LAIBCHEN 2 STK", "FL. LAIBCHEN"),
    ],
)
def test_a_pack_size_and_its_unit_leave_the_name(name: str, cleaned: str) -> None:
    assert clean_name(name) == cleaned


@pytest.mark.parametrize(
    ("name", "expected_category", "expected_name", "expected_variant"),
    [
        ("Crazy Wolf", "drinks", "Crazy Wolf", None),
        ("Ricola Kräuter", "sweets", "Ricola", "Kräuter"),
        ("Vivil Classic", "sweets", "VIVIL", "Classic"),
        ("Knoppers Minis", "sweets", "Knoppers", "Minis"),
        ("Tic Tac", "sweets", "Tic Tac", None),
        ("Fisherman's Friend", "sweets", "Fisherman's Friend", None),
        ("Snickers", "sweets", "Snickers", None),
        ("Twix", "sweets", "Twix", None),
        ("Duplo", "sweets", "Duplo", None),
        ("Teekanne Heiße Liebe", "coffee_tea", "Heiße Liebe", None),
        ("Ostmann Sumach", "spices", "Sumach", None),
        ("Capri-Sun Fairy Drink", "drinks", "Fairy Drink", None),
        ("FranzLeopold Marille", "alcohol", "Marille", None),
        ("Minze gerebelt", "spices", "Minze gerebelt", None),
        # A pack size or the till's container word is never the name or the variant, also when
        # OCR reads the 0 of the size as an O.
        ("CAPRI-SUN 0,5L.FL.", "drinks", "Capri-Sun", None),
        ("CAPRI-SUN O,2L DS", "drinks", "Capri-Sun", None),
        ("RICOLA 0,1KG.BTL.", "sweets", "Ricola", None),
        ("Ricola Kräuter 2 STK", "sweets", "Ricola", "Kräuter"),
        ("CAPRI-SUN 2 x 10 STK", "drinks", "Capri-Sun", None),
        ("Ricola 2x10 STK", "sweets", "Ricola", None),
        ("CAPRI-SUN FL.", "drinks", "Capri-Sun", None),
    ],
)
def test_brand_identity_and_single_category_fallbacks(
    name: str,
    expected_category: str,
    expected_name: str,
    expected_variant: str | None,
) -> None:
    assert not is_non_food_product(name)
    for match in (receipt_match(name), barcode_prediction(name, name, None).match):
        assert match is not None
        assert match.preferred is None
        assert match.suggested_category == expected_category
        assert match.suggested_name == expected_name
        assert match.suggested_variant == expected_variant


@pytest.mark.parametrize(
    "name",
    [
        # Cosmetics, cleaning, hygiene, housewares with fruit/food scent words
        "Pril Zitrone",
        "WC Frisch Zitrone",
        "Somat Zitrone",
        "Finish Zitrone",
        "Ajax Zitrone",
        "Frosch Zitrone",
        "Frosch Himbeere",
        "Duschdas Zitrone",
        "Kneipp Orange",
        "Weleda Zitrone",
        "Palmolive Olive",
        "Nivea Milch",
        "Nivea Honig",
        "Garnier Honig",
        "Garnier Banane",
        "Garnier Avocado",
        "L'Oréal Honig",
        "Sebamed Olive",
        "CD Avocado",
        "Schauma Apfel",
        "Dove Gurke",
        "Dove Avocado",
        "Balea Mango",
        "Alverde Zitrone",
        "Kinder Haaracce",
        "Winter-Access., 3er",
        ">DIG. KÜCHENWAAGE",
        "HOLZ-KÜCHENGERÄTE",
        "TEIGSCHABER",
        "KÜCHENHELFER",
        "WC-STEIN",
        "Bekleidung Spaghetti Top Gr. M",
        "Vivess Spaghetti Top",
        "ZooRoyal Lachs",
        "Tafelkerzen Orange",
        "Taschenlampe LED",
        "TIEFKÜHLTASCHE",
        "Perm. Tragetasche",
    ],
)
def test_non_food_brands_and_housewares_are_never_matched_as_food(name: str) -> None:
    assert is_non_food_product(name)
    assert receipt_match(name) is None
    assert barcode_prediction(name, name, None).match is None


@pytest.mark.parametrize(
    "name",
    [
        # Multi-food / spirits brands followed by bare flavour words must not match raw produce
        "Absolut Zitrone",
        "Smirnoff Apfel",
        "Berentzen Apfel",
        "Knorr Tomate",
        "Knorr Zwiebel",
        "Maggi Tomate",
        "Exquisa Multipack",
        "Coppenrath & Wiese Multipack",
        "Berchtesgadener Land Multipack",
        "K-CLASSIC Multipack",
        "Jausensackerl Papier",
        # Lidl's tea label: a flavour is no fruit.
        "Lord Nelson Pfirsich",
        "1. FC Köln",
    ],
)
def test_multi_food_brands_do_not_match_bare_flavors_or_unknown_packs(name: str) -> None:
    match = receipt_match(name)
    assert match is not None and match.preferred is None
    assert barcode_prediction(name, name, None).match == ProductMatch(None)


def test_kaufland_till_prefixes() -> None:
    assert receipt_match("KLC ZUCKER 1KG", "kaufland") == ProductMatch(built_in_food_id("sugar"))
    assert receipt_match("KLC FRITTIERÖL", "kaufland") == ProductMatch(
        built_in_food_id("frying_oil")
    )
    assert receipt_match("KLC GEMÜSEMAIS", "kaufland") == ProductMatch(built_in_food_id("corn_can"))
    assert receipt_match("KLC ZUCKER 1KG", "other") == ProductMatch(built_in_food_id("sugar"))
    assert receipt_match("KLC ALU GRILLSCHAL", "kaufland") is None
    assert receipt_match("KLC ALU GRILLSCHAL", "other") is None


@pytest.mark.parametrize(
    ("store", "name", "food"),
    [
        ("edeka", "HERZ. TRAUBEN 500G", "grapes"),
        ("edeka", "HOFGL. F. STREIFEN 125G", "bacon"),
        ("edeka", "HERZ.SER.SCHINK. 80G", "cured_ham"),
        ("kaufland", "Ma. GATGemüse", "soup"),
        ("kaufland", "MA.RAVIOLI RIND", "canned_ravioli"),
        ("kaufland", "KLC THUN. FIL. IN ÖL", "tuna_can"),
        ("kaufland", "KLC THUN.FIL. TK", "fish_fillet"),
        ("kaufland", "Protein Scheiben Brot", "bread"),
        ("kaufland", "MUE. DOPPELDECKER VANILLE", "pudding"),
        ("kaufland", "KLC MAYONN. 500ML", "mayonnaise"),
        ("kaufland", "OETK. V. KNUSP. SCHOKO", "muesli"),
        ("kaufland", "OETK.V.PUDDING", "pudding"),
        ("nahkauf", "JAI BASMATI REIS", "rice"),
        ("nahkauf", "THUNFISCHFI.DEL", "tuna_can"),
        ("rewe", "THUNFISCHFI. ÖL", "tuna_can"),
        ("rewe", "THUNFISCHFI. SB-OEL", "tuna_can"),
        ("nahkauf", "THUNFISCHFI.", "tuna_can"),
        ("rewe", "THUNFISCHFI. TK", "fish_fillet"),
        ("nahkauf", "THUNFISCHFI. FRISCH", "fish_fillet"),
        ("other", "THUNFISCHFI.", "fish_fillet"),
        ("rewe", "W. SÜSS SCHOKO 400G", "muesli"),
        ("rewe", "W. SUESS BONBONS", "hard_candy"),
        ("rewe", "Milchreis Naturelle", "rice_pudding"),
        ("rewe", "Kartoffel Gnocc. 500g", "gnocchi"),
        ("aldi", "Bio Schweinebratw. 300 g", "bratwurst"),
        # A HOFER receipt as OCR reads it, which HOFER's till shares with Aldi, and neighbours.
        ("hofer", "BI0-KEFIR 500ML", "kefir"),
        ("other", "BUTTERMILCH", "buttermilk"),
        ("hofer", "BI0-ESL LEICHTM.", "milk"),
        ("hofer", "ASIA CURRY 400G", "ready_meal"),
        ("hofer", "CURRY GEMAHLEN", "curry_powder"),
        ("hofer", "MON DESSERT 190G", "pudding"),
        ("hofer", "PROTEIN DESSERT", "protein_pudding"),
        ("hofer", "REDBUL1WINTER250ML", "red_bull"),
        ("aldi", "RED BULL 250ML", "red_bull"),
        ("hofer", "FEINKOSTSALATE", "deli_salad"),
        ("other", "FLEISCHSALAT", "meat_salad"),
        ("hofer", "LIPTAUER 150G", "veggie_spread"),
        ("lidl", "ALPENVOLL.SALZCASHEW", "chocolate"),
        ("lidl", "CASHEWKERNE", "cashews"),
        ("lidl", "WEISSE SCHOKOL COOKIE", "chocolate"),
        ("lidl", "ITAL.WURSTSP. CACCIA", "salami"),
        ("lidl", "RITTER HONIG-SALZ-MA", "chocolate"),
        ("edeka", "RITTER VOLL-NUSS", "chocolate"),
        ("rewe", "RITTER SP.HALBBITTER", "chocolate"),
        ("rewe", "RITTER PILS", "beer"),
        ("lidl", "SÜSSSTOFF LAKTOSEFREI", "sweetener"),
        ("other", "SUPPENMAULTASCHEN", "maultaschen"),
        ("spar", "SPAR BIO-KAISERSEMM.", "rolls"),
        ("spar", "SEMMELBROESEL", "breadcrumbs"),
        ("spar", "LEBERKAESE", "leberkaese"),
        ("spar", "LEBERWURST", "liver_sausage"),
        ("spar", "ENJOY SANDWICH", "sandwich"),
        ("spar", "SANDWICHBROT", "toast"),
        ("billa", "SONNENBW BEINSCH.", "filled_roll"),
        ("billa", "SONNENBW./BEIN.SCHI.", "filled_roll"),
        ("billa", "SONNENBW.", "rolls"),
        ("billa", "CV EISCAF. CAPPUC.", "iced_coffee"),
        ("dm", "ZQX PROT.RGL. CHOCO 40G", "protein_bar"),
        ("rossmann", "ZQX PROT. RIEG. KARAMELL", "protein_bar"),
        ("dm", "PROT.PULVER", "protein_powder"),
        ("wolt", "Rewe Beste Wahl High Prot. Pudd. Vanille 200g", "protein_pudding"),
        ("flink", "Hochland Sandw. Scheiben Gouda 150g", "gouda"),
        ("flink", "Hochland Sandw.Scheib. Emmentaler", "emmental"),
        ("flink", "Hochland Sandw. Scheiben Edamer 150g", "semi_hard_cheese"),
        ("flink", "Hochland Sandw. Scheib. Butterkäse 150g", "cheese_sliced"),
        ("other", "SANDW. SCHEIB. WEIZEN 500G", "toast"),
        ("flink", "Golden Toast Sandw. Scheiben Vollkorn 750g", "toast"),
        ("other", "K1. SANDW. DINKEL", "toast"),
        # A Netto receipt, and the neighbours each fix must leave alone.
        ("netto", "BO-PINKY DONUT 62G", "donuts"),
        ("netto", "BO-DONUT VM 55G", "donuts"),
        ("netto", "KINDERBUENO 6+2 172GDY", "chocolate"),
        ("netto", "YES TOERT. CARAMEL 3X32G", "cake"),
        ("netto", "MILKA TENDER MILCH 37G", "cake"),
        ("netto", "CHOCLAITCHIPS SORT. 115G", "chocolate"),
        ("netto", "OST.TOMATEN-WUERZ.DS 60G", "seasoning_mix"),
        ("netto", "GOUDA WUERZ.", "gouda"),
        ("netto", "MAIS DS 300G", "corn_can"),
        ("netto", "NIMM2 LG SORT. AB 225G D", "gummy_bears"),
        ("netto", "KATJES WUNDERLAND 200G", "gummy_bears"),
        ("netto", "BAUTZ.SPREET.GURKEN 360G", "pickles"),
        ("netto", "SALATGURKE", "cucumber"),
        ("edeka", "G&G ORANGENLIMONA. PET1,5", "orange_soda"),
        ("edeka", "G&G ZITRONENLIMONA. PET1,5", "lemon_soda"),
        ("edeka", "G&G KIRSCHLIMONA. PET1,5", "fruit_soda"),
    ],
)
def test_till_terms_preserve_the_product(store: str, name: str, food: str) -> None:
    assert receipt_match(name, store) == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("store", "name"),
    [
        ("dm", "AWE DEO SIPR. FF MARSHM"),
        ("dm", "DEO SPR. VANILLE"),
        ("dm", "DEO SPRAY VANILLE"),
        ("rossmann", "ALOUETTE TATÜ BOX KOKOS"),
        ("rossmann", "ALOUETTE TOPA APFEL"),
        ("rossmann", "DISNEY KÜTÜ 2X75 B"),
    ],
)
def test_drugstore_abbreviations_screen_non_food_before_flavors(store: str, name: str) -> None:
    assert receipt_match(name, store) is None


def test_store_specific_abbreviations_do_not_apply_elsewhere() -> None:
    assert receipt_match("F. STREIFEN", "edeka") != ProductMatch(built_in_food_id("bacon"))
    assert receipt_match("TOPA 4LG", "aldi") is None
    assert receipt_match("TOPA 4LG", "hofer") is None
    assert receipt_match("ASIA CURRY 400G", "other") == ProductMatch(
        built_in_food_id("curry_powder")
    )
    assert receipt_match("TOPA 4LG", "other") is not None
    assert receipt_match("TALA DAY LIGHT F30", "kaufland") is None
    assert receipt_match("TALA DAY LIGHT F30", "other") is not None
    assert receipt_match("W.SÜSS SCHOKO", "other") != ProductMatch(built_in_food_id("muesli"))
    assert receipt_match("MÜ.DOPPELDECKER", "other") != ProductMatch(built_in_food_id("pudding"))
    assert receipt_match("OETK.V.KNUSP.BANA", "other") != ProductMatch(built_in_food_id("muesli"))


@pytest.mark.parametrize(
    ("brand", "product", "food"),
    [
        ("BILLA Bio", "Äpfel", "apples"),
        ("BILLA immer gut", "Zucker", "sugar"),
        ("BILLA Genusswelt", "Schokolade", "chocolate"),
        ("clever", "Vollmilch", "milk"),
        ("Da komm ich her!", "Karotten", "carrots"),
        ("SPAR", "Vollmilch", "milk"),
        ("S-Budget", "Pfeffer schwarz gemahlen", "black_pepper"),
        ("SPAR Natur*pur", "Bio-Kümmel", "caraway"),
        ("SPAR Premium", "Zimt gemahlen", "cinnamon"),
        ("S-Budget", "Erdbeeren", "strawberries"),
        # "High Protein" names the product, not a SPAR label: the flavour is no food.
        ("SPAR", "High Protein Drink Kokos", "protein_drink"),
        ("SPAR", "High Protein Dessert Karamell", "protein_pudding"),
    ],
)
def test_austrian_store_labels_use_the_product_name(brand: str, product: str, food: str) -> None:
    title = f"{brand} {product}"
    prediction = barcode_prediction(title, product, brand)
    assert prediction.kind == "store_brand"
    assert prediction.match == ProductMatch(built_in_food_id(food))
    assert receipt_match(title) == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("brand", "product", "food"),
    [
        ("Tann", "Bauchspeck geschnitten", "bacon"),
        ("Tann", "Leberkäse", "leberkaese"),
        ("Hofstädter", "Schinkenspeck geschnitten", "bacon"),
        ("maxi.Fleisch", "Schweineschnitzel geschnitten", "pork"),
    ],
)
def test_austrian_meat_labels_name_the_cut(brand: str, product: str, food: str) -> None:
    title = f"{brand} {product}"
    assert barcode_prediction(title, product, brand).kind == "multi_food"
    assert receipt_match(title) == ProductMatch(built_in_food_id(food))


def test_billa_price_markers_leave_the_brand_visible() -> None:
    assert receipt_match("IC CV URQUELLE STILL 1,5L", "billa") == ProductMatch(
        built_in_food_id("water")
    )
    assert receipt_match("IC INNOCENT SMOOTHIE", "billa") == ProductMatch(
        built_in_food_id("smoothie")
    )
    assert receipt_match("IC CV EISCAFÉ CAPPUC.", "billa") == ProductMatch(
        built_in_food_id("iced_coffee")
    )
    assert receipt_match("IC CV URQUELLE STILL 1,5L", "other") != ProductMatch(
        built_in_food_id("water")
    )


@pytest.mark.parametrize(
    ("name", "food"),
    [
        # A dm receipt.
        ("Powerbar 40% Prot.Rgl Choco40g", "protein_bar"),
        ("Powerbar 40% Protein Caram 40g", "protein_bar"),
        # OCR of the same rows on a blurry photo.
        ("POVERTAR 40% PROT PG) CHOCO40G", "protein_bar"),
        ("POVERBAR 40% PROTETIN CARAM 40G", "protein_bar"),
        ("PowerBar Natural Energy Cacao Crunch", "cereal_bars"),
        ("All Stars Protein Bar Hazelnut", "protein_bar"),
        # dm's own labels: a product word decides, a flavour does not.
        ("dmBio Haferflocken zart 500g", "oats"),
        ("Sportness Proteinriegel 36%, Lemon-Cheesecake-Geschmack", "protein_bar"),
        ("Sportness Proteinpulver, Protein Shake Vegan, Vanille Geschmack", "protein_powder"),
        ("Sportness Proteindrink, Clear Whey, Wildberry Geschmack", "protein_drink"),
        ("Mivolis Arzneitee, Thymian Tee", "herbal_tea"),
        ("Thymian gerebelt", "thyme"),
        ("Mivolis Halsbonbons Salbei", "cough_drops"),
        ("Mivolis Pastillen, Fresh Minze", "mints"),
        ("Mivolis Molke-Riegel mit Bourbon Vanille", "protein_bar"),
        ("Bourbon Vanilleschote", "vanilla_pod"),
        ("Ivorell Natürliches Mineralwasser, Still", "water"),
        ("babylove Hirse Getreidebrei", "baby_porridge"),
    ],
)
def test_dm_labels_use_the_product_word(name: str, food: str) -> None:
    assert receipt_match(name, "dm") == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("name", "food"),
    [
        # A flavour beside the product word is no product.
        ("dmBio Haferdrink, Vanille", "oat_milk"),
        ("dmBio Bourbon-Vanille gemahlen", "vanilla_pod"),
        ("dmBio Kaffee Klassik, gemahlen", "coffee"),
        ("dmBio Mini Schokoreiswaffel Vollmilch", "rice_cakes"),
        ("dmBio Joghurtalternative Mandel Natur", "plant_yogurt"),
        ("dmBio Schokoriegel, Vollmilch Keks", "chocolate_bar"),
        # Foods and names the catalog lacked.
        ("dmBio Kokoswasser, natur", "coconut_water"),
        ("dmBio Walnusskerne", "walnuts"),
        ("dmBio Kürbispüree", "pumpkin"),
        ("dmBio Sesammus, Tahin", "tahini"),
        ("ALLOS Halva", "halva"),
        ("dmBio Cashewmus", "nut_butter"),
        ("dmBio Mandel Tonka Creme", "nut_butter"),
        # Flakes of another grain are no oats.
        ("dmBio Dinkelflocken, Feinblatt", "grain_flakes"),
        ("dmBio 4-Korn Flocken", "grain_flakes"),
        ("dmBio Haferflocken, Feinblatt", "oats"),
        ("dmBio Reisessig, mild-säuerlich", "rice_vinegar"),
        ("dmBio Chiasamen", "chia_seeds"),
        ("dmBio Blaumohn, gemahlen & gedämpft", "seeds"),
        ("dmBio Zitronenschale gerieben 2 x 5 g", "citrus_zest"),
        ("dmBio Roggen Sauerteig Extrakt", "sourdough"),
        ("dmBio Pflanzendrink, Cashew natur", "plant_drink"),
        ("dmBio Pflanzendrink, Reis natur", "rice_milk"),
        ("dmBio Dinkel Spritzgebäck schokoliert", "biscuits"),
        ("dmBio Rote Paprika in Kräuteröl", "mixed_antipasti"),
        ("dmBio Haselnüsse in Vollmilchschokolade", "chocolate"),
        ("dmBio Chili con Tofu", "canned_stew"),
        ("Sportness Protein Cream Crunchy, Haselnuss-Geschmack", "chocolate_spread"),
        # A broad word beside its kind names the kind, and grains are no beer.
        ("dmBio Getreide, Weizen", "grains"),
        ("dmBio Buchweizen-Bulgur", "bulgur"),
        ("dmBio Nudeln, Tortellini Gemüse", "tortellini"),
        ("dmBio Trockenfrüchte, Aprikosen entsteint", "dried_apricots"),
        # A juice names what it is pressed from, and flüssig is no vinegar.
        ("dmBio Direktsaft, Zitrone", "lemon_juice"),
        ("dmBio Direktsaft, Frühstückssaft mit Mehrfruchtmark", "multivitamin_juice"),
        ("dmBio Saft Apfel-Birne mit stillem Wasser, ab dem 6. Monat", "apple_spritzer"),
        # A plant word makes a sausage its plant version, even as the only other word.
        ("dmBio Vegane Snackwurst Landjäger Art", "veggie_sausage"),
        ("dmBio Vegane Snackwurst", "veggie_sausage"),
        ("dmBio Vegane Currywurst", "veggie_sausage"),
        ("dmBio Veganes Gulasch", "canned_stew"),
        # A curry after what fills it is the dish; alone it is the spice.
        ("dmBio Veganes No-Chicken Curry", "ready_meal"),
        ("dmBio Curry", "curry_powder"),
        ("dmBio Edamame", "edamame"),
        # An online title names the product before its first comma.
        ("dmBio Waffeln, Spekulatius", "waffles"),
        ("dmBio Müsli Crunchy, Apfelstrudel", "muesli"),
        # An age in months makes a fruit or vegetable title a jar or porridge.
        ("dmBio Früchte Apfel pur ab dem 5. Monat", "baby_jar"),
        ("dmBio Menü Dinkelspaghetti mit Linsenbolognese, ab dem 12.Monat", "baby_jar"),
        ("dmBio Porridge Birne-Banane ab 10. Monat", "baby_porridge"),
        ("ZQX Dinkelflocken ab dem 5. Monat", "baby_porridge"),
        ("ZQX Nussmus Tahin", "tahini"),
        ("babylove Menü Tomatengemüse mit Nudeln ab dem 5. Monat", "baby_jar"),
        ("babylove Frucht-Getreide-Riegel Apfel-Banane ab 1 Jahr (4x25 g)", "cereal_bars"),
        ("babylove Bio Rapsöl", "rapeseed_oil"),
        ("dmBio Kindersnack Dinkel Pizza-Kräcker ab 3 Jahren", "crackers"),
        ("FRUCHTBAR Kindermüsli Knusper-Bällchen ab dem 12. Monat", "muesli"),
        (
            "FRUCHTBAR Quetschie Erdbeere, Himbeere, Dinkel & Rote Bete ab dem 6. Monat",
            "fruit_pouch",
        ),
        ("BEBA Spezialnahrung Comfort + von Geburt an", "infant_formula"),
    ],
)
def test_dm_own_labels_suggest_their_food(name: str, food: str) -> None:
    assert receipt_match(name, "dm") == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("name", "food"),
    [
        # In a plant title a cut or shape names the plant food, and a meat only its style.
        ("Garden Gourmet Vegetarisches Schnitzel 2 Stück", "veggie_schnitzel"),
        ("Iglo Green Cuisine Vegetarische Nuggets", "veggie_schnitzel"),
        ("Beyond Meat Tenders Chicken-Style", "veggie_schnitzel"),
        ("Green Mountain Plant-based Filet Hähnchen-Art", "veggie_schnitzel"),
        ("planted Chicken Kräuter & Zitrone", "veggie_pieces"),
        ("Like Gyros", "veggie_pieces"),
        ("Greenforce Vegane Cevapcici", "veggie_burger"),
        ("Davert Veggie Chunks, Erbsen & Ackerbohnen", "veggie_pieces"),
        # A plant-based brand's titles read as vegan.
        ("Vegavita Schnitzel", "veggie_schnitzel"),
        ("Vegavita Cordon Bleu", "veggie_schnitzel"),
        ("Vegavita Dino Nuggets", "veggie_schnitzel"),
        ("Vegavita Chicken Nuggets", "veggie_schnitzel"),
        ("Veganer Hauchgenuss", "veggie_slices"),
        ("Veganer Hauchgenuss Typ Schinken", "veggie_slices"),
        ("Vegavita Filet-Stückchen", "veggie_pieces"),
        ("Vegavita Frankfurter", "veggie_sausage"),
        ("Vegavita Mayo", "mayonnaise"),
        # A named plant food keeps the shape as its style.
        ("Vegavita Bio Tempeh Gyros", "tempeh"),
        # A butcher's plant-based line leaves the brand's category for its plant food.
        ("Berger Pflanzlicher Schinken", "veggie_slices"),
        ("Berger Schinken", "ham"),
    ],
)
def test_plant_titles_and_brands_suggest_the_plant_food(name: str, food: str) -> None:
    assert receipt_match(name, "billa") == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    "name",
    [
        "FRUCHTBAR Kindersnack Knusper-Enten Karotte, Kürbis, Mais & Reis ab 12 Monaten",
    ],
)
def test_dm_titles_without_their_food_suggest_none(name: str) -> None:
    match = receipt_match(name, "dm")
    assert match is not None and match.preferred is None


def test_a_shelf_suggestion_keeps_the_whole_title() -> None:
    match = receipt_match("Weingut ZQX Cuvée DAC 0,75l", "spar")
    assert match == ProductMatch(
        None, match.excluded if match else frozenset(), "alcohol", "Weingut ZQX Cuvée DAC"
    )


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A juice is its fruit's or vegetable's juice; a fruit without one leaves the shelf.
        ("dmBio Direktsaft, Karotte", "carrot_juice"),
        ("dmBio Muttersaft, Granatapfel naturtrüb", "drinks shelf"),
    ],
)
def test_dm_juices_name_their_fruits_juice(name: str, expected: str) -> None:
    _assert_suggests(name, "dm", expected)


@pytest.mark.parametrize(
    ("name", "suggested_name"),
    [
        ("ZQX Klassiker 6erHK", "ZQX Klassiker 6erHK"),
        ("ZQX Feiertage 3er HK 075", "ZQX Feiertage HK 075"),
    ],
)
def test_a_wine_case_suggests_the_alcohol_shelf(name: str, suggested_name: str) -> None:
    match = receipt_match(name, "spar")
    assert match is not None and match.preferred is None
    assert (match.suggested_category, match.suggested_name) == ("alcohol", suggested_name)


def test_a_wine_case_that_names_its_wine_is_that_wine() -> None:
    assert receipt_match("ZQX Rotwein Magnum Holzkiste", "spar") == ProductMatch(
        built_in_food_id("red_wine")
    )
    trio = receipt_match("ZQX Hummus Trio", "spar")
    assert trio is not None and trio.suggested_category != "alcohol"


@pytest.mark.parametrize(
    ("name", "shelf", "suggested_name"),
    [
        # The catalog splits dried fruit and vinegar into kinds; without a kind that fits, the
        # broad word names the shelf.
        ("dmBio Trockenfrüchte, Feigen", "nuts_dried_fruit", "Trockenfrüchte, Feigen"),
        (
            "dmBio Geschenkset, Fruchtessig Set 3tlg",
            "oils_vinegar",
            "Geschenkset, Fruchtessig Set 3tlg",
        ),
    ],
)
def test_dm_titles_with_a_broad_word_suggest_its_shelf(
    name: str, shelf: str, suggested_name: str
) -> None:
    match = receipt_match(name, "dm")
    assert match is not None and match.preferred is None
    assert (match.suggested_category, match.suggested_name) == (shelf, suggested_name)


def test_dm_labels_without_a_product_word_keep_their_shelf() -> None:
    water = receipt_match("Ivorell Erfrischungsgetränk, Fruity Water Zitrone", "dm")
    assert water is not None and water.preferred is None
    assert water.suggested_category == "drinks"
    assert water.suggested_name == "Ivorell"
    for name in (
        "PowerBar Energize Gel",
        "POVERBAR ENERGIZE GEL",
        "Sportness Pre-Workout Booster, Tropical-Geschmack",
    ):
        match = receipt_match(name, "dm")
        assert match is not None and match.preferred is None


@pytest.mark.parametrize(
    ("name", "food"),
    [
        # Rossmann's own labels: a product word decides, a flavour does not.
        ("enerBiO Haferflocken 500g", "oats"),
        ("enerBiO Rote Linsen", "lentils"),
        ("Babydream Quetschi Erdbeere Apfel Kokos", "fruit_pouch"),
        ("Babydream Kinderteller Karotten mit Süßkartoffeln und Lachs", "baby_jar"),
        ("Babydream Gläschen Karotte", "baby_jar"),
        ("Babydream Bio Rapsöl", "rapeseed_oil"),
        ("Babydream Zwieback", "rusk"),
        ("WellMix Proteinriegel Chocolate Brownie", "protein_bar"),
        ("WellMix Veganes Protein Schoko", "protein_powder"),
        ("WellMix Whey Protein Vanille", "protein_powder"),
        ("WellMix Porridge", "oats"),
        ("WellMix Sport Chocolate Crisp", "protein_bar"),
        ("enerBiO Curry-Bratlinge", "veggie_burger"),
    ],
)
def test_rossmann_labels_use_the_product_word(name: str, food: str) -> None:
    assert receipt_match(name, "rossmann") == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    "name",
    ["enerBiO Curry-Taler", "enerBiO Kesselchips Meersalz", "WellMix Vital Kost Vanille"],
)
def test_rossmann_labels_without_a_product_word_suggest_no_flavour(name: str) -> None:
    match = receipt_match(name, "rossmann")
    assert match is not None and match.preferred is None


async def test_typed_search_understands_branded_product_titles(make_user: MakeUser) -> None:
    client: AsyncTestClient = await make_user("Anna")
    household_id = await main_household(client)

    for query, expected in [
        ("Milka Alpenmilch", "chocolate"),
        ("Barilla Pasta Nudeln Girandole No 34", "pasta"),
        ("Pringles Paprika", "crisps"),
        ("Coca-Cola Zero", "coca_cola"),
        ("Clever Urquelle Still 1,5L", "water"),
        ("Hofstädter Rind-Hüftsteak", "beef"),
    ]:
        response = await client.get(
            f"/api/households/{household_id}/foods/search", params={"q": query}
        )
        assert response.status_code == 200
        assert response.json()[0]["key"] == expected


@pytest.mark.parametrize(
    ("name", "flavour"),
    [
        ("Tasty Donut Flavour Kaugummi", "donuts"),
        ("Gelato Crunchy Donut", "donuts"),
        ("Kessel Chips Sweet-Chili-Geschmack", "chili"),
        ("Getränkesirup Orangen-Geschmack", "oranges"),
        ("Hofstädter Krakauer Pfeffer", "black_pepper"),
    ],
)
def test_a_flavour_is_not_the_product(name: str, flavour: str) -> None:
    match = receipt_match(name)
    assert match is None or match.preferred != built_in_food_id(flavour)


def test_an_ice_cream_with_doughnut_pieces_scans_as_ice_cream() -> None:
    match = barcode_prediction("Gelato Crunchy Donut", "Gelato Crunchy Donut", "Bruno Gelato").match
    assert match == ProductMatch(built_in_food_id("ice_cream"))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Austrian beer styles, and a brewery's `-bräu` name.
        ("ZQX Märzen", "beer"),
        ("ZQX Zwickl naturtrüb", "beer"),
        ("ZQXBräu Spezial", "beer"),
        ("ZQX Wiener Lager", "beer"),
        ("ZQX Wiener Würstchen", "sausages"),
        # Spirits that had no food.
        ("ZQX Obstler", "schnapps"),
        ("ZQX Marillenbrand", "schnapps"),
        ("ZQX Zirbengeist", "schnapps"),
        ("ZQX Cognac VSOP", "brandy"),
        ("ZQX Reposado Tequila", "tequila"),
        ("ZQX Vermouth Rosso", "vermouth"),
        ("ZQX Jagatee", "punch"),
        ("ZQX Apfelmost", "cider"),
        ("ZQX Inländerrum", "rum"),
        # Soft drinks that had no food.
        ("ZQX Holunderblütensirup", "syrup"),
        ("Ahornsirup", "maple_syrup"),
        ("ZQX Mehrfruchtsaft", "multivitamin_juice"),
        ("Zitronensaft", "lemon_juice"),
        ("ZQX Himbeer Kracherl", "fruit_soda"),
        ("ZQX Kombucha", "kombucha"),
        ("ZQX Caffè Crema ganze Bohne", "coffee"),
        ("ZQX Früchteteemischung", "fruit_tea"),
        # Grapes and appellations that #172's list left out.
        ("ZQX Blauer Zweigelt Reserve", "red_wine"),
        ("ZQX Zweigelt Rosé", "rose_wine"),
        ("ZQX Chianti Classico DOCG", "red_wine"),
        ("ZQX Chardonnay Klassik", "white_wine"),
        ("ZQX Muskat Ottonel lieblich", "white_wine"),
        ("ZQX Muskatnuss gemahlen", "nutmeg"),
        ("ZQX Grappa di Barolo", "schnapps"),
        ("ZQX Salami al Barolo", "salami"),
        # Words beside them that name no drink.
        ("ZQX Bratensaft 6 Würfel", "sauce_mix"),
        ("ZQX Punschkrapferl", "cake"),
        ("ZQX Bio-Reis-Sirup", "maple_syrup"),
        ("ZQX Wiener Krönung gemahlen", "coffee"),
        ("ZQX Hagebuttenmus", "jam"),
        ("ZQX Birnenmus", "applesauce"),
    ],
)
def test_austrian_drink_words(name: str, expected: str) -> None:
    assert receipt_match(name, "spar") == ProductMatch(built_in_food_id(expected))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A syrup names what it tastes of, and "0% Zucker" is no sugar.
        ("ZQX Sirup Himbeer-Zitrone 0% Zucker", "syrup"),
        ("ZQX Eistee Sirup", "syrup"),
        # A liqueur or punch names its spirit, a spritzer its juice, a shandy its beer.
        ("ZQX Cognac Likör", "liqueur"),
        ("ZQX Kirschlikör mit Inländer Rum", "liqueur"),
        ("ZQX Rum Punsch", "punch"),
        ("ZQX Apfelsaft gespritzt", "apple_spritzer"),
        ("ZQXBräu Radler", "radler"),
        ("ZQXBräu Limonade", "fruit_soda"),
        ("ZQX Direktsaft Orangensaft", "orange_juice"),
        ("ZQX Espresso 10 Kapseln", "espresso"),
        ("ZQX Trinkkakao 16 Kapseln", "cocoa"),
        ("ZQX Energy Drink Mate", "energy_drink"),
        ("ZQX Cream Likör", "liqueur"),
        # A cider, kombucha or schnapps names its flavour, a juice word its fruit's juice.
        ("ZQX Cider Birne", "cider"),
        ("ZQX Edelbrand Alter Apfel", "schnapps"),
        ("ZQX Wacholder Edelbrand", "schnapps"),
        ("ZQX Kräutertee Ingwer Kurkuma", "herbal_tea"),
        ("ZQX Apfelstrudel Punsch", "punch"),
        ("ZQX Cider Rosé", "cider"),
        ("ZQX Kombucha Pfirsich", "kombucha"),
        ("ZQX Fruchtsaft Apfel naturtrüb", "apple_juice"),
        ("ZQX Apfel-Holundersaft", "apple_juice"),
        # A juice word beside the produce it is pressed from: the one juice it has, else a fruit
        # juice. A juice beside the word for any juice is that juice.
        ("ZQX Rote Rüben Saft", "beetroot_juice"),
        ("ZQX Rote Rübe direkt gepresst", "beetroot_juice"),
        ("ZQX Saft Tomate", "tomato_juice"),
        ("ZQX Apfel-Rote Rüben Saft", "drinks shelf"),
        ("ZQX Holundersaft", "drinks shelf"),
        ("ZQX Nektar Marille", "apricot_juice"),
        ("ZQX Shot Ananas & Kurkuma", "drinks shelf"),
        ("ZQX Nektar Apfelsaft", "apple_juice"),
        ("ZQX Karotten-Apfelsaft", "drinks shelf"),
        ("ZQX Apfel-Karottensaft", "drinks shelf"),
        ("ZQX Nektar Mango-Maracuja", "drinks shelf"),
        ("ZQX Mangonektar", "mango_juice"),
        ("ZQX Maracuja", "passion_fruit"),
        ("ZQX Joghurt Maracuja", "yogurt"),
        # Spirituose names any spirit, so no one food.
        ("ZQX Spirituose", None),
        ("ZQX Orangennektar", "orange_juice"),
        ("ZQX Blutorangensaft Direkt Gepresst", "orange_juice"),
        ("ZQX Traubensaft Zweigelt direkt gepresst", "grape_juice"),
        ("ZQX Sauerkrautsaft", "drinks shelf"),
        ("ZQX Brombeerwein", "alcohol shelf"),
        ("ZQX Schwedenbitter", "liqueur"),
        ("ZQX Margarita", "mixed_drink"),
        ("ZQX Kokoswasser", "coconut_water"),
        ("ZQX Smoothie Karotte Mango", "smoothie"),
        ("ZQX Smoothie & Water", "smoothie"),
        # A fruit's spritzer is a fruit spritzer, a bare one a wine spritzer.
        ("ZQX Marillenspritzer", "apple_spritzer"),
        ("ZQX Spritzer", "alcohol shelf"),
        # Fruit with still water and a still apple are spritzers, another still fruit is not.
        ("ZQX Orange mit stillem Wasser", "apple_spritzer"),
        ("ZQX Apfel still", "apple_spritzer"),
        ("ZQX Himbeere still", None),
        ("ZQX Apfel", "apples"),
        # A premix names its spirit and mixer; a spirit names the wine or grain it is made of.
        ("ZQX Gin Tonic Premix", "mixed_drink"),
        ("ZQX Whiskey Cola Longdrink", "mixed_drink"),
        ("ZQX Sangria", "mixed_drink"),
        ("ZQX Espresso Martini", "mixed_drink"),
        ("ZQX Hugo", "sparkling_wine"),
        ("ZQX Veltliner Gin", "gin"),
        ("ZQX Rice Vodka", "vodka"),
        ("ZQX Haselnuss Likör", "liqueur"),
        ("ZQX Pelinkovac", "liqueur"),
        ("ZQX Sljivovica", "schnapps"),
        ("ZQX Mojito Sirup", "syrup"),
        ("ZQX Sirup Aperitivo", "syrup"),
        # The cask a spirit or wine aged in is no drink of its own.
        ("ZQX Whisky Sherry Cask", "whisky"),
        ("ZQX Rum Port Cask Finish", "rum"),
        ("ZQX Merlot aged in Rum Barrels", "red_wine"),
        ("ZQX Sherry", "dessert_wine"),
        # Sugar on a soft drink says how much it holds.
        ("ZQX Cola Zero Sugar", "cola"),
        ("ZQX Zucker", "sugar"),
        # A wine or spirit names the flavour of a sweet, sausage or sauce, and a seasoning for a
        # drink is a seasoning mix.
        ("ZQX Glühwein Schinken", "ham"),
        ("ZQX Schokolade Rum", "chocolate"),
        ("ZQX Whisky Senf", "mustard"),
        ("ZQX Glühwein-Gewürz", "seasoning_mix"),
        ("ZQX Glühwein", "punch"),
        ("ZQX Rum", "rum"),
        # The juice, syrup or gravy a food is packed in or made with is no drink.
        ("ZQX Ananas in Ananassaft", "pineapple"),
        ("ZQX Thunfisch im eigenen Saft", "tuna_can"),
        ("ZQX Mineralwasser mit Ananassaft", "water"),
        ("ZQX Nudeln im Gulaschsaft", "pasta"),
        ("ZQX Karottensaft", "carrot_juice"),
        # Beer beside a spirit names neither: the beer word may be a cask or a brewery's name.
        ("ZQX Stout Edition Whisky", None),
        # A food split by a hyphen is one word: Kamillentee.
        ("ZQX Bio-Kamillen-Tee", "chamomile_tea"),
        ("ZQX Grüner Bio-Tee", "green_tea"),
        # Ground coffee is no spice, a ground spice still is.
        ("ZQX Kaffee gemahlen", "coffee"),
        ("Pfeffer gemahlen", "black_pepper"),
        # A seasoning for a dish is a seasoning mix, and nothing dried is a drink.
        ("ZQX Pizza Gewürz", "seasoning_mix"),
        ("Pizzagewürz", "seasoning_mix"),
        ("ZQX Gewürzzubereitung Pasta und Nudelpfanne", "seasoning_mix"),
        ("Kotányi Gewürzzubereitung Spare Ribs", "seasoning_mix"),
        ("ZQX Curry Gewürz Ketchup", "ketchup"),
        ("ZQX Gewürz-Spekulatius", "biscuits"),
        ("ZQX Weizen-Sauerteig getrocknet", "sourdough"),
    ],
)
def test_a_drink_names_what_goes_into_it(name: str, expected: str | None) -> None:
    _assert_suggests(name, "spar", expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Gösser ZQX Spezial", "beer"),
        ("Gösser Naturradler", "radler"),
        ("Gösser ZQX Limonade", "fruit_soda"),
        ("Gösser Limonade Zitrone", "lemon_soda"),
        ("Murauer Cola Mix", "spezi"),
        ("Hirter Freigeist", "beer"),
        ("Zwettler Original", "beer"),
        ("Vöslauer ZQX Pfirsich", "water"),
        ("Vöslauer Limonade ZQX", "fruit_soda"),
        ("Gasteiner Mineralwasser still", "water"),
        ("Gasteiner Karreespeck", "bacon"),
        ("Almdudler", "almdudler"),
        ("Almdudler Sirup", "syrup"),
        ("Rauch Happy Day Orangensaft", "orange_juice"),
        ("Rauch Happy Day Multivitamin mild", "multivitamin_juice"),
        ("Rauch Eistee ZQX", "iced_tea"),
        ("Stroh Inländer Rum", "rum"),
        ("Stroh Punsch ZQX", "punch"),
        ("Stroh Obstler", "schnapps"),
        ("Hornig ZQX gemahlen", "coffee"),
        ("Hornig Grüntee", "green_tea"),
        ("Coca-Cola Limonade", "coca_cola"),
        ("Darbo Sirup ZQX", "syrup"),
        ("Darbo ZQX", "jam"),
        ("Jack Daniel's ZQX", "whisky"),
        ("Jack Daniel's Barbecue Sauce", "bbq_sauce"),
        ("Jack Daniel's Barbecue Sauce Whiskey Honey", "bbq_sauce"),
        ("Jack Daniel's Tennessee Honey", "liqueur"),
        ("Ottakringer Germ", "fresh_yeast"),
        ("Storchenbräu Kracherl ZQX", "fruit_soda"),
        ("Evian", "water"),
        ("Kracher Spätlese Rosé", "dessert_wine"),
        ("Martini Vermouth Bianco", "vermouth"),
        ("Martini Asti ZQX", "sparkling_wine"),
        ("Martini Floreale", "alcohol_free_spirit"),
        # A juice or fruit drink line names its kind, and a soft drink maker's punch holds no
        # alcohol.
        ("Rauch Bravo Durstlöscher", "fruit_drink"),
        ("Rauch Happy Day ZQX Winterpunsch", "drinks shelf"),
        ("Teekanne Eistee ZQX", "iced_tea"),
        ("Innocent ZQX Mango", "mango_juice"),
        ("Pago ZQX Marille", "apricot_juice"),
        ("Pago ZQX Mango-Maracuja", "drinks shelf"),
        ("Pago ZQX Kirsche Banane", "drinks shelf"),
        # A juice maker's singular fruit is that fruit's juice; elsewhere "Kirsche" names no
        # cherries.
        ("Pago ZQX Kirsche", "cherry_juice"),
        ("ZQX Kirsche", None),
        ("Innocent ZQX Smoothie", "smoothie"),
        ("Cappy Multivitamin", "fruit_drink"),
        ("Monin Peach Iced Tea", "syrup"),
        ("Coca-Cola Fanta ZQX", "fanta"),
        ("Pfanner ZQX Orange", "orange_juice"),
        ("Pfanner ZQX Eistee Pfirsich", "iced_tea"),
        ("Vilsa ZQX", "water"),
        ("Vilsa ZQX Apfelschorle", "apple_spritzer"),
        ("Modin ZQX Spritz", "mixed_drink"),
        # A wine house's title that names a style is that style, and an estate known only for
        # some lines leaves its other products to the name.
        ("Larsini ZQX Hugo", "sparkling_wine"),
        ("Krispel ZQX Zero", "alcohol_free_wine"),
        ("Krispel ZQX Chili", "chili"),
        ("Krispelino ZQX", "white_wine"),
        ("Erzherzog Johann Hey Jo", "white_wine"),
        ("Kattus ZQX", "sparkling_wine"),
        ("Kattus ZQX alkoholfrei", "alcohol_free_wine"),
        ("Mumm ZQX", "sparkling_wine"),
        ("Absolut ZQX Vodka", "vodka"),
        ("Austrian Empire ZQX Cask Oloroso", "rum"),
        ("Smirnoff ZQX Vodka", "vodka"),
        # An estate whose name starts like Bonduelle's till label leaves Bonduelle its corn.
        ("Bond Bill Harlan ZQX", "red_wine"),
        ("BOND. GOLDMAIS", "corn_can"),
    ],
)
def test_austrian_drink_brands(name: str, expected: str) -> None:
    _assert_suggests(name, "spar", expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Appellations and grapes of one colour.
        ("Château ZQX Saint-Estèphe", "red_wine"),
        # A colour word decides over a grape, region or estate, before or after it.
        ("ZQX Blanc de ZQX Pauillac", "white_wine"),
        ("ZQX Tempranillo Blanco Reserva", "white_wine"),
        ("ZQX Rosado Rioja", "rose_wine"),
        ("ZQX Lagrein Rosato DOC", "rose_wine"),
        ("ZQX Pavillon Blanc du Margaux", "white_wine"),
        ("Château ZQX Blanc Saint-Émilion Grand Cru", "white_wine"),
        # Unless it is part of the estate's name.
        ("Château Cheval Blanc ZQX Saint-Émilion", "red_wine"),
        ("ZQX Grüner Veltliner Sekt Rosé", "sparkling_wine"),
        ("ZQX Haut-Médoc Cru Bourgeois", "red_wine"),
        ("ZQX Bolgheri DOC", "red_wine"),
        ("ZQX Barbera d'Asti DOCG", "red_wine"),
        ("ZQX Lugana DOC", "white_wine"),
        ("ZQX Morillon Südsteiermark DAC", "white_wine"),
        # A colour word beside a label that says wine.
        ("ZQX Rosso Piceno DOC", "red_wine"),
        ("ZQX Côtes du Rhône Rouge AOC", "red_wine"),
        ("ZQX Vino Tinto Crianza", "red_wine"),
        ("ZQX Etna Bianco DOC", "white_wine"),
        ("ZQX Rosato Salento IGP", "rose_wine"),
        # Labels of wines that are red unless a colour word says otherwise.
        ("Château ZQX Grand Cru Classé", "red_wine"),
        ("ZQX Bordeaux Supérieur", "red_wine"),
        ("ZQX Châteauneuf-du-Pape", "red_wine"),
        ("ZQX Châteauneuf-du-Pape Blanc", "white_wine"),
        ("ZQX Toscana IGT", "red_wine"),
        ("ZQX Ribolla Gialla IGT", "white_wine"),
        ("ZQX Pessac-Léognan Blanc", "white_wine"),
        ("Château ZQX Rouge Pessac-Léognan", "red_wine"),
        # Spirits and estates that make one kind.
        ("ZQX Ron Añejo", "rum"),
        ("ZQX Cachaça", "rum"),
        ("ZQX Ansatzkorn", "schnapps"),
        ("ZQX Aquavit", "schnapps"),
        ("ZQX Glühgin", "punch"),
        ("ZQX Gin", "gin"),
        ("Sourz ZQX", "liqueur"),
        ("Pimm's", "liqueur"),
        ("Cava de Oro ZQX Tequila", "tequila"),
        ("ZQX Cava Brut", "sparkling_wine"),
        ("Henkell Trocken", "sparkling_wine"),
        ("Pöckl ZQX", "red_wine"),
        ("Pöckl ZQX Weiß", "white_wine"),
        ("Hans Igler Blaufränkisch Rosé", "rose_wine"),
        ("Kirnbauer ZQX Cuvée", "red_wine"),
        ("Château Haut-Brion ZQX", "red_wine"),
        ("Château Haut-Brion ZQX Blanc", "white_wine"),
    ],
)
def test_wine_and_spirit_labels(name: str, expected: str) -> None:
    assert receipt_match(name, "spar") == ProductMatch(built_in_food_id(expected))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A label that says wine but not its colour, an appellation that makes both colours, or
        # two colour words: a new wine on the alcohol shelf.
        ("ZQX Cuvée DAC", "alcohol shelf"),
        ("ZQX Domaine ZQX AOP", "alcohol shelf"),
        ("ZQX Cuvée halbtrocken", "alcohol shelf"),
        ("Château ZQX Pessac-Léognan", "alcohol shelf"),
        ("ZQX Rosso Bianco DOC", "alcohol shelf"),
        ("ZQX Landwein", "alcohol shelf"),
        ("ZQX Qualitätswein rot", "red_wine"),
        ("ZQX Bio-Wein", "alcohol shelf"),
        # A grape or colour word names which wine it is.
        ("ZQX Zweigelt Bio-Wein", "red_wine"),
        ("ZQX Rouge AOP", "red_wine"),
        ("ZQX Côtes du Rhône", "red_wine"),
        ("ZQX Weisser Riesling", "white_wine"),
        ("ZQX Pinot Gris", "white_wine"),
        ("ZQX Wiener Gem. Satz DAC", "white_wine"),
        ("ZQX Pinot Gris Rosé", "rose_wine"),
        ("ZQX Rosato", "rose_wine"),
        # A sweet or fortified wine is a dessert wine, also when it names a grape or colour.
        ("Château ZQX Sauternes Grand Cru Classé", "dessert_wine"),
        ("ZQX Fine White Port DOC", "dessert_wine"),
        ("ZQX Welschriesling Beerenauslese", "dessert_wine"),
        ("ZQX Muskat Ottonel Schilfwein", "dessert_wine"),
        ("ZQX Auslese Rosé", "dessert_wine"),
        # Rosé names the colour of a still wine only: a sparkling wine, cider or aperitif keeps
        # its kind.
        ("ZQX Rosé", "rose_wine"),
        ("ZQX Sekt Rosé", "sparkling_wine"),
        ("ZQX Frizzante Rosé", "sparkling_wine"),
        ("ZQX Aperitivo Rosé", "liqueur"),
        # A wine or spirit with no alcohol is its alcohol-free kind; "Zero" says so on a wine.
        ("ZQX Rosé alkoholfrei", "alcohol_free_wine"),
        ("ZQX Sekt alkoholfrei", "alcohol_free_wine"),
        ("ZQX Zweigelt Zero", "alcohol_free_wine"),
        ("ZQX Gin 0,0% alkoholfrei", "alcohol_free_spirit"),
        ("ZQX Cola Zero", "cola"),
        ("ZQX Bier alkoholfrei", "beer"),
    ],
)
def test_a_wine_label_names_the_wine(name: str, expected: str) -> None:
    _assert_suggests(name, "spar", expected)


@pytest.mark.parametrize("name", ["ZQX Blanc", "ZQX Tête de Moine AOP", "ZQX Tee Auslese"])
def test_a_colour_or_sweet_word_alone_is_no_wine(name: str) -> None:
    match = receipt_match(name, "spar")
    assert match is None or match.preferred is None


def test_chateau_chocolates_stay_the_chocolate_brand() -> None:
    match = receipt_match("Chateau ZQX Pralinen", "aldi")
    assert match is not None and match.preferred is None
    assert match.suggested_category == "sweets"


@pytest.mark.parametrize("name", ["Zwettler ZQX Mitzi", "Storchenbräu ZQXino"])
def test_a_brewerys_soft_drinks_are_no_beer(name: str) -> None:
    match = receipt_match(name, "spar")
    assert match is None or match.preferred != built_in_food_id("beer")


def test_a_sweet_wine_estate_is_no_kracherl() -> None:
    expected = ProductMatch(built_in_food_id("dessert_wine"))
    assert receipt_match("Kracher Eiswein", "spar") == expected
