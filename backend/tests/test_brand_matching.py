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
        ("Vivil Classic", "sweets", "VIVIL", "Classic"),
        ("Teekanne Heiße Liebe", "coffee_tea", "Heiße Liebe", None),
        ("Ostmann Bockshornklee", "spices", "Bockshornklee", None),
        ("Capri-Sun Fairy Drink", "drinks", "Fairy Drink", None),
        ("FranzLeopold Marille", "alcohol", "Marille", None),
        ("Bockshornklee gemahlen", "spices", "Bockshornklee gemahlen", None),
        # A pack size or the till's container word is never the name or the variant, also when
        # OCR reads the 0 of the size as an O.
        ("CAPRI-SUN 0,5L.FL.", "drinks", "Capri-Sun", None),
        ("CAPRI-SUN O,2L DS", "drinks", "Capri-Sun", None),
        ("VIVIL 0,1KG.BTL.", "sweets", "VIVIL", None),
        ("Vivil Classic 2 STK", "sweets", "VIVIL", "Classic"),
        ("CAPRI-SUN 2 x 10 STK", "drinks", "Capri-Sun", None),
        ("Vivil 2x10 STK", "sweets", "VIVIL", None),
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
    ("name", "expected"),
    [
        # A sweets brand whose name is its product says what it makes, and a spice house's
        # dried herb or seed is that spice.
        ("Ricola Kräuter", "cough_drops"),
        ("RICOLA 0,1KG.BTL.", "cough_drops"),
        ("Knoppers Minis", "waffles"),
        ("Tic Tac", "mints"),
        ("Fisherman's Friend", "mints"),
        ("Snickers", "chocolate_bar"),
        ("Twix", "chocolate_bar"),
        ("Duplo", "chocolate_bar"),
        ("Ostmann Sumach", "sumac"),
        ("Minze gerebelt", "dried_mint"),
    ],
)
def test_a_brand_that_is_its_product_names_the_food(name: str, expected: str) -> None:
    for match in (receipt_match(name), barcode_prediction(name, name, None).match):
        assert match is not None
        assert match.preferred == built_in_food_id(expected)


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
    ("brand", "product", "food", "kind"),
    [
        # TANN's counter labels are curated; a cut its labels do not name still reads as itself.
        ("Tann", "Bauchspeck geschnitten", "bacon", "curated"),
        ("Tann", "Leberkäse", "leberkaese", "curated"),
        ("Hofstädter", "Schinkenspeck geschnitten", "bacon", "multi_food"),
        ("maxi.Fleisch", "Schweineschnitzel geschnitten", "pork", "multi_food"),
    ],
)
def test_austrian_meat_labels_name_the_cut(brand: str, product: str, food: str, kind: str) -> None:
    title = f"{brand} {product}"
    assert barcode_prediction(title, product, brand).kind == kind
    assert receipt_match(title) == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Oven and grill cheeses are cheeses, not a liqueur's herbs.
        ("ZQX Ofenkäse Kräuter", "camembert"),
        ("ZQX Back-Camembert", "camembert"),
        ("ZQX Grillkäse", "halloumi"),
        ("ZQX Kräuterlikör", "liqueur"),
        # Named cheeses, and a cheese the catalog has no name for.
        ("ZQX Maasdamer", "semi_hard_cheese"),
        ("ZQX Appenzeller", "semi_hard_cheese"),
        ("ZQX Bierkäse", "semi_hard_cheese"),
        ("ZQX Bergkäse", "emmental"),
        ("ZQX Käse Leberkäse", "leberkaese"),
        ("ZQX Baguette Käse", "baguette"),
        ("ZQX Schafkäse", "feta"),
        ("ZQX Ziegenrolle", "goat_cheese"),
        # Herbs, garlic or egg season a cheese; a grated cheese names its kind.
        ("ZQX Streichkäse Bärlauch", "cream_cheese"),
        ("ZQX Ei Streichkäse", "cream_cheese"),
        ("ZQX Emmentaler Reibkäse", "grated_cheese"),
        ("ZQX Pfefferoni mit Frischkäse", "chili"),
        # Whole or dried keeps a spice, but names none beside a bird or a fruit.
        ("ZQX Pfeffer ganz", "black_pepper"),
        ("ZQX Oregano getrocknet", "oregano"),
        ("ZQX Zimt ganz", "cinnamon"),
        ("ZQX Ente ganz", "fresh_meat"),
        ("ZQX ganze Hähnchen", "chicken_breast"),
        ("ZQX Mango getrocknet", "dried_mango"),
        ("ZQX Marillen getrocknet", "dried_apricots"),
        ("ZQX Trockenpflaumen", "prunes"),
        ("ZQX Himbeeren gefriergetrocknet", None),
        ("ZQX Gewürzmischung Knoblauch und Shrimp", "seasoning_mix"),
        ("ZQX Dorade mit Grillgewürz", None),
        # A hyphenated compound names its last part, unless that part is a cut.
        ("ZQX Semmel-Wecken", "bread"),
        ("ZQX Brioche-Kipferl", "croissants"),
        ("ZQX Kamillen-Tee", "chamomile_tea"),
        ("ZQX Ribeye-Steak", "entrecote"),
        ("ZQX Maishendl-Filetschnitzel", "chicken_breast"),
        ("ZQX Schweinsminutensteak vom Karree", "pork"),
        # A qualifier that spells a second phrase does not cancel the product.
        ("ZQX Protein Joghurt natur", "protein_yogurt"),
        ("ZQX Joghurt natur", "yogurt"),
        ("ZQX Weisse Bohnen BBQ Sauce", None),
        # Poultry: the bird, and smoked or grilled breast as a cold cut.
        ("ZQX Hähnchen Schnitzel", "chicken_breast"),
        ("ZQX Putenbrust", "turkey_breast"),
        ("ZQX Puten Schwarzwälder", "turkey_slices"),
        ("ZQX Hühnerbrust gegrillt", "chicken_slices"),
        ("ZQX Putenbrust Aufschnitt", "turkey_slices"),
        ("ZQX Putenschinken", "ham"),
        ("ZQX Entenbrust", "fresh_meat"),
        # A strudel is a cake when fruit, curd or nuts fill it, and its filling otherwise.
        ("ZQX Strudel di Mele", "cake"),
        ("ZQX Erdbeerstrudel", "cake"),
        ("ZQX Topfen Heidelbeerstrudel", "cake"),
        ("ZQX Butter Apfelstrudel", "cake"),
        ("ZQX Spinatstrudel", "spinach"),
        ("ZQX gezogener Strudel", None),
        ("ZQX Strudelteig gezogen", "strudel_dough"),
        ("ZQX Strudeltopfen", "quark"),
        ("ZQX Topfencreme Cheesecake", "quark"),
        ("ZQX Joghurt Karamell Cheesecake", "yogurt"),
        ("ZQX Cheesecake mit Topfen", "cake"),
        ("ZQX Joghurt Rührkuchen", "cake"),
        # Wiener before another food is where it is from.
        ("ZQX Wiener Grieß", "semolina"),
        ("ZQX Wiener Würstel", "sausages"),
        ("ZQX Wiener", "sausages"),
        ("ZQX Protein-Milchshake Vanille", "protein_drink"),
        ("ZQX Joghurt Lebkuchen Edition", "yogurt"),
        # A hyphen joins a compound only when it reads as the food after it.
        ("ZQX Vanille & Erdbeer - Eis", "ice_cream"),
        ("ZQX Matcha Kokos-Hafer-Grüntee", "green_tea"),
        ("ZQX Zuppa ai frutti di mare", "soup"),
        ("ZQX Protein Mandel Creme", "nut_butter"),
        # An Austrian Wecken is a loaf, and a variety without a food keeps the label's food.
        ("ZQX Kornwecken Weizenmischbrot, geschnitten", "bread"),
        # A spread is the product, whatever it is made of.
        ("ZQX Aufstrich Kürbiskern", "veggie_spread"),
        ("ZQX Thunfisch-Aufstrich", "veggie_spread"),
        ("ZQX Himbeer Aufstrich", "jam"),
        ("ZQX Aufstrich Nuss Nougat", "chocolate_spread"),
        ("ZQX Brötchen mit Thunfischaufstrich", "filled_roll"),
        ("ZQX Erdäpfelkas", "veggie_spread"),
        # A base or fix for a dish is a sauce mix; a base of a breakfast or cream is not.
        ("ZQX Basis für Rahmschnitzel", "sauce_mix"),
        ("ZQX Fix für Gulasch", "sauce_mix"),
        ("ZQX Porridge Basis", "oats"),
        ("ZQX Basis Granola", "muesli"),
        ("ZQX Sahne-Basis", "cream"),
        ("ZQX Polenta Fix", "polenta"),
        ("ZQX Gelier Fix mit Agar", "gelatin"),
        ("ZQX Basis für Topfenteig", "baking_mix"),
        # Grains.
        ("ZQX Weizengrieß", "semolina"),
        ("ZQX Polenta", "polenta"),
        ("ZQX Grießpudding", "semolina_pudding"),
        ("ZQX Goldhirse", "millet"),
        ("ZQX Bulgur", "bulgur"),
        ("ZQX Quinoa", "quinoa"),
        # Other gaps.
        ("ZQX Thunfischsalat Mexiko", "tuna_can"),
        ("ZQX Mürbgebäck", "biscuits"),
        ("ZQX Maiswaffeln", "rice_cakes"),
        ("ZQX Shiitake", "mushrooms"),
        ("ZQX Pizzakombi", "pizza_dough"),
        ("ZQX Instant Nudel Huhn", "instant_noodles"),
        # A label names its product before the comma and the variety after it.
        ("ZQX Gemüse, Borettane Zwiebeln", "onions"),
        ("ZQX Spezial, Schwein", "pork"),
        ("ZQX Rollen, Rind", "beef"),
        ("ZQX Bratwürstel, Rind", "bratwurst"),
        # A bar's words say which bar it is.
        ("ZQX Riegel Erdnuss Cranberry", "cereal_bars"),
        ("ZQX Protein Riegel", "protein_bar"),
        ("ZQX Karamell Riegel", "chocolate_bar"),
        # Plain cheese is its own food, whole or not.
        ("Käse", "cheese"),
        ("Käse 200g", "cheese"),
        ("Käse am Stück", "cheese"),
        ("Cheese", "cheese"),
        # A bare cheese word names the product only when it leads or a style follows.
        ("ZQX Käse aus ZQX", "semi_hard_cheese"),
        ("ZQX Käse nach ZQX Art", "semi_hard_cheese"),
        ("ZQX Käsefondue", "semi_hard_cheese"),
        ("ZQX Chips Käse", "crisps"),
        ("ZQX Burek mit Käse", None),
        # A flavour phrase yields to another word's product.
        ("ZQX Rote Zwiebel", "onions"),
        ("ZQX Pudding Rote Zwiebel", "pudding"),
        ("ZQX Kaugummi Minze", "chewing_gum"),
        # Only a sliced or smoked breast is a cold cut; a grilled half bird is not.
        ("ZQX Hendlbrust gegrillt", "chicken_slices"),
        ("ZQX 1/2 Hendl gegrillt", "chicken_breast"),
        ("ZQX Hähnchenschnitzel geschnitten", "chicken_breast"),
        ("ZQX Hühner Nuggets", "chicken_nuggets"),
        ("ZQX Vegane Nuggets", "veggie_schnitzel"),
        # A sauce beats what flavours it, a named sauce the generic one, and a product before
        # a join the sauce it comes with.
        ("ZQX Knoblauch Sauce", "sauce"),
        ("ZQX Pepper Sauce", "hot_sauce"),
        ("ZQX Estragon Senf", "mustard"),
        ("ZQX Sauce Tartare", "remoulade"),
        ("ZQX Sugo Basilikum", "pasta_sauce"),
        ("ZQX Pizzasauce mit Oregano", "pasta_sauce"),
        ("ZQX Sweet Chili Salami", "salami"),
        ("ZQX Garnelen mit Chili Sauce", "shrimp"),
        ("ZQX Grieß Pudding Kirschsoße", "semolina_pudding"),
        ("ZQX Dill-Senf-Sauce mit Honig", "sauce"),
        # Meatballs are a ready meal, Paradeissauce a tomato sauce and no ice-cream sauce,
        # and fresh chicken meatballs at the counter are chicken.
        ("ZQX Fleischbällchen in Paradeissauce mit Penne", "ready_meal"),
        ("ZQX Paradeissauce Basilikum", "pasta_sauce"),
        ("ZQX Eissauce Schoko", "dessert_sauce"),
        ("ZQX Hendl Fleischbällchen frisch", "chicken_breast"),
        ("ZQX Tuna Sandwich", "sandwich"),
        ("ZQX Hot Dog", "sausages"),
        ("ZQX Hot Dog Brötchen", "rolls"),
        ("ZQX Mango Chutney", "sauce"),
        ("ZQX Waffeln Mais-Quinoa", "rice_cakes"),
        ("ZQX Waffeln Haselnuss", "waffles"),
        ("ZQX Chips Sour Cream", "crisps"),
        ("ZQX Cracker Sour Cream & Onion", "crackers"),
        ("ZQX Sauce Sour Cream", "sauce"),
        ("ZQX Sour Cream", "sour_cream"),
        ("ZQX BBQ Sauce rauchige BBQ Sauce", "bbq_sauce"),
        ("ZQX Pralinen Klassik", "chocolate"),
        ("ZQX Nuggets", None),
        ("ZQX vegane Nuggets", "veggie_schnitzel"),
        # A salad is named by what is in it.
        ("ZQX Heringssalat Klassisch", "deli_salad"),
        ("ZQX Wurstsalat Schweizer Art", "deli_salad"),
        ("ZQX Nudel-Salat", "deli_salad"),
        ("ZQX Paprikasalat", "pickles"),
        ("ZQX Fisolensalat", "pickles"),
        ("ZQX Jungsalat Mix", "mixed_salad"),
        ("ZQX Rucola-Salat", "rocket"),
        ("ZQX Erdäpfelsalat", "potato_salad"),
        ("ZQX Heringssalat Hering mit Sahne", "deli_salad"),
        ("ZQX Thunfischsalat", "tuna_can"),
        ("ZQX Eisbergsalat", "iceberg_lettuce"),
        ("ZQX Salatgurke", "cucumber"),
        ("Pflügelmeier ZQX Erdäpfelsalat", "potato_salad"),
        ("ZQX Müsli Schokolade", "muesli"),
        ("ZQX Schokolade Cornflakes", "chocolate"),
        ("ZQX Joghurt Kaffee", "yogurt"),
        ("ZQX Bauernlaib", "bread"),
        ("ZQX Roggen- laib 750g", "bread"),
        ("ZQX Gemüselaibchen", "veggie_burger"),
        ("ZQX Baguette Brötchen Schinken", "filled_roll"),
        ("ZQX Schinken Baguette", "filled_roll"),
        ("ZQX Baguette Gouda überbacken", "baguette"),
        ("ZQX Baguettes 2 x 150g", "baguette"),
        ("ZQX Knoblauchbaguette", "baguette"),
        ("ZQX Weckerl Kürbiskern", "rolls"),
        ("ZQX Marzipan Schwein", "marzipan"),
        ("ZQX Marzipan-kartoffel 110g", "marzipan"),
        ("ZQX Marzipan Stollen", "cake"),
        ("ZQX Schokolade Marzipan", "chocolate"),
        ("ZQX Tafel Zartbitter", "chocolate"),
        ("ZQX Tafelspitz", "beef"),
        ("ZQX Nuss-Nougat Palatschinken", "pancakes"),
        ("ZQX Palatschinkenmehl", "flour"),
        ("ZQX Tortelloni Ricotta & Spinat", "tortellini"),
        ("ZQX Tortelloni Prosciutto", "tortellini"),
        ("ZQX Ravioli Grüner Spargel und Rohschinken", "ravioli"),
        ("ZQX Ravioli Pesto Rosso", "ravioli"),
        ("ZQX Pesto Rosso", "pesto"),
        ("ZQX Gnocchi Pesto Rosso", "pesto"),
        ("ZQX Spiralen", "pasta"),
        ("ZQX Pfandlkraut", "sauerkraut"),
        ("ZQX Tafelöl", None),
        ("ZQX Landbrot - Mehl aus Österreich", "bread"),
        ("ZQX Weizenmehl aus Österreich", "flour"),
        ("ZQX Karpfen in Rapsöl mit Thymian", "fish_fillet"),
        ("ZQX Quorx in Rapsöl mit Thymian", None),
        ("ZQX Belugalinse mit Balsamico Aufstrich", "veggie_spread"),
        ("ZQX Seesaibling in Rapsöl mit Basilikum", "trout"),
        ("ZQX Schollenfilet paniert", "fish_fillet"),
        ("ZQX Wasabi Paste für Sushi", "horseradish"),
        ("ZQX Wasabi Erdnüsse", "peanuts"),
        ("ZQX Erdnüsse Wasabi", "peanuts"),
        ("ZQX Oberwasser Saiblingsfilet", "trout"),
        ("ZQX Mineralwasser", "water"),
        ("ZQX Welsfilet ohne Haut", "fish_fillet"),
        ("ZQX Anchovis mit Kapern in Olivenöl", "anchovies"),
        ("ZQX Sardellenringe in Sonnenblumenöl", "anchovies"),
        ("ZQX Kapern in Essig", "capers"),
        ("ZQX Kalbsleberpastete", "liver_sausage"),
        ("ZQX Pußta Salat", "pickles"),
        ("ZQX Bohnen Salat", "pickles"),
        ("ZQX Ei Salat", "deli_salad"),
        ("ZQX Batavia Salat", "mixed_salad"),
        ("ZQX Griechischer Salat", None),
        ("ZQX Radicchio", "radicchio"),
        ("ZQX Chicorée rot", "chicory"),
        ("ZQX Endiviensalat", "endive"),
        ("ZQX Salat Gentilina", "butterhead_lettuce"),
        ("ZQX Salat-Mischung Chicorée, Radicchio", "mixed_salad"),
        ("ZQX Goji Beere Riegel", "cereal_bars"),
        ("ZQX Gewürzöl, Knoblauch", None),
        ("ZQX Gurki Räder", "pickles"),
        ("ZQX Grand Dessert Vanille", "pudding"),
        ("ZQX Joghurt Vanille Dessert", "yogurt"),
        ("ZQX Apfelstrudel Dessert", "cake"),
        ("ZQX Joghurtdessert Mango", "yogurt"),
        ("ZQX Pizza Margherita doppia Mozzarella", "frozen_pizza"),
        ("ZQX Margherita", "frozen_pizza"),
        ("ZQX Pizza Mozzarella", None),
        ("ZQX Haselnuss-Nougat-Creme", "chocolate_spread"),
        ("ZQX Croissants gefüllt mit Nuss-Nougat-Creme", "croissants"),
        ("ZQX Frischkäsecreme Gemüse", "cream_cheese"),
        ("ZQX Kochcreme 15% Fett", "cream"),
        ("ZQX Pork Cheeseburger", "ready_meal"),
        ("ZQX Antipasti Pfefferoni gefüllt mit Frischkäse", "mixed_antipasti"),
        ("ZQX Ravioli gefüllt mit Ricotta", "ravioli"),
        ("ZQX Frischkäse gefüllt", "cream_cheese"),
        ("ZQX Lasagne Bolognese", "lasagna"),
        ("ZQX Ciabatta 4er", "baguette"),
        ("ZQX Grissini Torinesi", "pretzel_sticks"),
        ("ZQX Cashew Gesalzen", "cashews"),
        ("ZQX Trinkmahlzeit Choco", "protein_drink"),
        ("ZQX Adventkalender", "chocolate"),
        ("ZQX Muffin Marmor", "cake"),
        ("ZQX Macadamias geröstet", "macadamia_nuts"),
        ("ZQX Nusskernmischung", "trail_mix"),
        ("ZQX Champignons in Öl", "canned_mushrooms"),
        ("ZQX Kaninchen Pastete", "veggie_spread"),
        ("ZQX Smoothie-Chips Multifrucht", None),
        ("ZQX Speiseöl", "frying_oil"),
        ("ZQX Kardinalschnitte", "cake"),
        ("ZQX Meeresfrüchtesalat", "deli_salad"),
        ("ZQX Meeres- fruechtsalat 1kg", "deli_salad"),
        ("ZQX veganes Schnitzel", "veggie_schnitzel"),
        ("ZQX Pfandl-Kraut zu Bratl & Knödel", None),
        ("ZQX Topfen Kaffee", "quark"),
        ("ZQX Milch Kaffee", "coffee"),
        ("ZQX Kaffee Sahne", "coffee"),
        ("ZQX Hühnersuppe 6 Würfel", "stock_cubes"),
        ("ZQX Hühnersuppe", "soup"),
        ("ZQX Klare Suppe", "stock_cubes"),
        ("ZQX Erdäpfelgulasch", "canned_stew"),
        ("ZQX Tomaten stückig mit Basilikum", "canned_tomatoes"),
        ("ZQX Kartoffel-Mayo-Salat", "potato_salad"),
        ("ZQX Kartoffel Mayo", "mayonnaise"),
        ("ZQX Heringsfilets in Tomatensauce", "canned_herring"),
        # Sweets.
        ("ZQX Milchschnitte", "milk_snack"),
        ("ZQX Kuvertüre Zartbitter", "chocolate"),
        ("ZQX Mozartkugeln", "chocolate"),
        ("ZQX Eissalat", "iceberg_lettuce"),
        ("ZQX Dominosteine", "chocolate"),
        ("ZQX Schokobananen", "chocolate"),
        ("ZQX Weinkäse", "camembert"),
        ("ZQX Tête de Moine AOP", "semi_hard_cheese"),
        ("ZQX Suppenwürfel Rind", "stock_cubes"),
        ("ZQX Bauernschnitten", "crispbread"),
        ("ZQX Chili-Gewürzöl", None),
        ("ZQX Hartwurst-Aufschnitt", "salami"),
        # A base names its dish after the comma, and a grilled breast is a cold cut.
        ("ZQX Basis, Gulasch", "sauce_mix"),
        ("ZQX Geflügelbrust gegrillt, Huhn", "chicken_slices"),
        ("ZQX Geflügelbrust gegrillt, Pute", "turkey_slices"),
        ("ZQX Leichte Steaks, Schwein", "pork"),
        # A flavour before the comma names the product before what it is pickled in, but
        # starts a list of flavours.
        ("ZQX Borettane Zwiebeln, Aceto Balsamico", "onions"),
        ("ZQX Fruchtmus Apfel, Birne", "applesauce"),
        # A named cheese beats its sliced form.
        ("ZQX Käsescheiben, Emmentaler", "emmental"),
        ("ZQX Gouda Käsescheiben", "gouda"),
        ("ZQX Käsescheiben", "cheese_sliced"),
        # Mushrooms in oil are preserved.
        ("ZQX Champignons geschnitten in Öl", "canned_mushrooms"),
        ("ZQX Champignons", "mushrooms"),
        # Chips are the product, whatever seasons them, unless they are of fruit or chocolate.
        ("ZQX Chips Ketchup", "crisps"),
        ("ZQX Krabben Chips", "crisps"),
        ("ZQX Linsenchips Meersalz", "crisps"),
        ("ZQX Chips Sour Cream & Onion-Geschmack", "crisps"),
        ("ZQX Chips Cracker mit Meersalz", "crackers"),
        ("ZQX Apfelchips", "apple_chips"),
        ("ZQX Erdbeer Chips", "dried_strawberries"),
        ("ZQX Himbeerchips", None),
        ("ZQX Choco Chips", "chocolate"),
        ("ZQX Nacho Chips", "tortilla_chips"),
        ("ZQX Ketchup", "ketchup"),
        # A phrase is the product before its own flavour.
        ("ZQX Instant Noodles Huhn Geschmack", "instant_noodles"),
        ("ZQX Saucy Noodles Teriyaki Geschmack", "instant_noodles"),
        ("ZQX Popcorn Butter Geschmack", "popcorn"),
        # Pickled vegetables, sardines, compote, oat drinks and beans.
        ("ZQX Salzgurken", "pickles"),
        ("ZQX Silberzwiebeln", "pickles"),
        ("ZQX Gurken", "cucumber"),
        ("ZQX Sardinen in Olivenöl", "canned_sardines"),
        ("ZQX Marillenröster", "compote"),
        ("ZQX Kirschen-Kompott", "compote"),
        ("ZQX Hafer Drink", "oat_milk"),
        ("ZQX Haferflocken", "oats"),
        ("ZQX Kidney Bohnen", "kidney_beans"),
        ("ZQX Cannellini Bohnen", "white_beans"),
        ("ZQX Grüne Bohnen", "green_beans"),
        # Pasta by its generic name, and a plaited loaf is cake.
        ("ZQX Eierteigwaren Spiralen", "pasta"),
        ("ZQX Teigwaren Spaghetti", "spaghetti"),
        ("ZQX Teigwaren Hörnchen", "pasta"),
        ("ZQX Butterzopf", "cake"),
        ("ZQX Brioche-Zopf", "cake"),
        ("ZQX Brioche", "bread"),
        ("ZQX Extra Soft Sandwich", "toast"),
        ("ZQX Sandwich mit Schinken", "sandwich"),
        # A vegan meat is its plant analogue.
        ("ZQX veganes Faschiertes", "veggie_mince"),
        ("ZQX vegane Wiener Würstchen", "veggie_sausage"),
        ("ZQX veganer Schinken", "veggie_slices"),
        ("ZQX vegane Schnitzel", "veggie_schnitzel"),
        ("ZQX Soja Geschnetzeltes", "veggie_pieces"),
        ("ZQX Hühner-Geschnetzeltes frisch", "chicken_breast"),
        ("ZQX Schweinsgeschnetzeltes", "pork"),
        ("ZQX Putengeschnetzeltes", "turkey_breast"),
        ("ZQX Tempeh natur", "tempeh"),
        ("ZQX vegane Falafel", "falafel"),
        ("ZQX Tempeh Sojabohne Teriyaki", "tempeh"),
        ("ZQX Tempeh Kichererbsen", "tempeh"),
        ("ZQX Spaghetti rote Linsen", "spaghetti"),
        ("ZQX Penne Kichererbsen", "pasta"),
        ("ZQX Edamame Spaghetti", "spaghetti"),
        ("ZQX Edamame", "edamame"),
        ("ZQX Rote Linsen", "lentils"),
        ("ZQX Faschiertes", "minced_meat"),
        ("ZQX vegane Butter", "butter"),
        # Vinegar, and what is preserved in it.
        ("ZQX Tafelessig", "spirit_vinegar"),
        ("ZQX Hesperiden Essig", "spirit_vinegar"),
        ("ZQX Kräuteressig", "herb_vinegar"),
        ("ZQX Himbeeressig", "raspberry_vinegar"),
        ("ZQX Weinessig", "white_wine_vinegar"),
        ("ZQX Mostessig", "apple_cider_vinegar"),
        ("ZQX Gurken in Essig", "pickles"),
        ("ZQX Champignons in Essig", "canned_mushrooms"),
        ("ZQX Hering in Essig", "herring"),
        # A dressing or sugo beats the oil and herbs that flavour it, and liquid is no vinegar.
        ("ZQX Salat-Dressing Essig-Öl", "salad_dressing"),
        ("ZQX Tomatensugo mit Basilikum und Olivenöl", "pasta_sauce"),
        ("ZQX Süßstoff flüssig", "sweetener"),
        ("ZQX Essig", None),
        ("ZQX Tomaten-Essig", None),
        ("ZQX Bier-Essig", None),
        ("ZQX Walnussessig mit Apfelnote", None),
        ("ZQX Salat-Dressing Essig-Öl", "salad_dressing"),
        ("ZQX Leinöl", "linseed_oil"),
        # Bubble gum flavours another product.
        ("ZQX Pudding Bubble Gum", "pudding"),
        ("ZQX Bubble Gum Pfefferminzlikör", "liqueur"),
        ("ZQX Bubble Gum", "chewing_gum"),
        ("ZQX Kuvertüre Vollmilch", "chocolate"),
        ("ZQX Vollmilch", "milk"),
        ("ZQX Pizza Salami", "frozen_pizza"),
        ("ZQX Pizza Thunfisch", "frozen_pizza"),
        ("ZQX Heringsfilet in Tomaten Creme", "herring"),
        ("ZQX Heringsfilet in Dill-Sahnesauce", "herring"),
        ("ZQX Dill-Sahnesauce", "sauce"),
        ("ZQX Kartoffelsalat Essig/Öl", "potato_salad"),
        ("ZQX Olivenöl mit Knoblauch", "olive_oil"),
        ("ZQX Thymian Gewürzöl", None),
        ("ZQX Barista Mandel Drink", "almond_milk"),
        ("ZQX Salami", "salami"),
        ("ZQX Pizza Mozzarella", None),
        ("ZQX Pizza & Baguette Käse Toast", None),
        ("ZQX Bananenschnitte", "cake"),
        ("ZQX Condimento Bianco", "balsamic_vinegar"),
        ("ZQX Bianco", None),
        ("ZQX Vanille Geschmack", None),
        # The milk a product is made from is no product.
        ("ZQX Gold aus Wiesenmilch", None),
        ("ZQX Almkäse aus Wiesenmilch", "semi_hard_cheese"),
        ("ZQX Joghurt aus Schafmilch", "yogurt"),
        ("ZQX Milch aus Österreich", "milk"),
    ],
)
def test_austrian_food_words(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A maker's lines, and a sub-brand that names the rest.
        ("Ferrero Mon Cheri ZQX", "chocolate"),
        ("Ferrero Kinder Riegel ZQX", "chocolate"),
        ("Ferrero Kinder Bueno Ice Cream ZQX", "ice_cream"),
        ("Ferrero Nutella ZQX Croissant", "croissants"),
        ("Ferrero Duplo ZQX", "chocolate_bar"),
        ("Danone Fruchtzwerge ZQX", "quark"),
        ("Kinder Pingui ZQX", "milk_snack"),
        ("Storck Merci ZQX", "chocolate"),
        ("Storck Nimm 2 ZQX", "hard_candy"),
        ("Manner ZQX Schnitten", "waffles"),
        ("Manner ZQX Mozartkugeln", "chocolate"),
        ("Manner ZQX Biskotten", "biscuits"),
        ("Küfferle ZQX", "chocolate"),
        ("Iglo Goldschatz ZQX", "fish_bake"),
        ("Rio Mare ZQX Insalatissime", "tuna_can"),
        ("Saint Agur ZQX", "blue_cheese"),
        # A spice house also packs what shares the spice rack, and its spice for potatoes is a
        # blend.
        ("Kotányi ZQX Vanillezucker", "vanilla_sugar"),
        ("Kotányi ZQX Steinpilze getrocknet", "mushrooms"),
        ("Kotányi ZQX Paprika edelsüß", "paprika_powder"),
        ("Kotányi ZQX für Kartoffeln", "seasoning_mix"),
        # HOFER's house brands, and a maker's single-food line.
        ("Sonnhof Puten-Toast ZQX", "ham"),
        ("Backbox ZQX Stangerl", "rolls"),
        ("Roi de Trefle Zarte Scheiben ZQX", "cheese_sliced"),
        ("Casali ZQX", "chocolate"),
        ("Cheetos ZQX", "crisps"),
        ("Danone Actimel ZQX", "yogurt"),
        ("Danone Activia ZQX Kefir", "kefir"),
        ("Danone XXL Actimel ZQX", "yogurt"),
        ("Ölz ZQX Sandwich", "toast"),
        # A sweets maker's liqueur is a liqueur, its rum sweets stay sweets.
        ("Manner ZQX Zitrone Likör", "liqueur"),
        ("Casali ZQX Schoko-Bananen Cremelikör", "liqueur"),
        ("Manner ZQX Rum Schnitten", "waffles"),
        ("Dreh&Trink ZQX Bubble Gum", "fruit_drink"),
        ("Ölz Milch Brötle ZQX", "rolls"),
        # A preserver's jams, honey, pickles and compotes, and a pasta maker's shapes.
        ("Staud's ZQX Marille", "jam"),
        ("Staud's ZQX Blütenhonig", "honey"),
        ("Staud's ZQX Röster", "compote"),
        ("Staud's ZQX Champignons", "canned_mushrooms"),
        ("Stangl ZQX Fadennudeln", "pasta"),
        # A frozen-food maker's berries, herbs and vegetable mixes are frozen.
        ("Iglo ZQX Himbeeren", "frozen_berries"),
        ("Iglo ZQX Petersilie", "frozen_herbs"),
        ("Iglo ZQX Röstgemüse", "frozen_vegetables"),
        ("Iglo ZQX Scholle paniert", "fish_bake"),
        ("Iglo ZQX Nuggets vegan", "veggie_schnitzel"),
        ("Iglo Ideenküche ZQX Kürbis Quinoa", "frozen_vegetables"),
        # A butcher's range keeps its plant versions.
        ("Berger ZQX Pflanzlicher Schinken", "veggie_slices"),
        ("Berger ZQX Pflanzliche Rostbratwürstel", "veggie_sausage"),
        ("Berger ZQX Schinken", "ham"),
        ("Tirol Milch ZQX Kaiser Max", "semi_hard_cheese"),
        ("Tirol Milch ZQX Vollmilch", "milk"),
        # A spice house's baking words, its dried herbs on the spice shelf.
        ("Kotányi ZQX Zuckerstreusel Schokolade", "sprinkles"),
        ("Kotányi ZQX Zitronenschalen geschnitten", "citrus_zest"),
        ("Kotányi ZQX Basilikum gerebelt", "dried_basil"),
        # A line named after its brand still names a food of its kind, but no bare bar.
        ("Ferrero Duplo ZQX Weihnachtsmann", "chocolate"),
        ("Ferrero Duplo ZQX Riegel", "chocolate_bar"),
        # A dish line beats the foods in it.
        ("Iglo Genießer-Pfanne ZQX Gnocchi mit Blattspinat", "ready_meal"),
        ("Iglo Gemüse à la Crème ZQX Erbsen & Karotten", "buttered_vegetables"),
        ("Iglo ZQX Erbsen", "frozen_peas"),
        ("Iglo Goldschatz ZQX Spinat", "fish_bake"),
        ("Iglo Filegro ZQX Müllerin", "fish_bake"),
        ("Iglo Filegro ZQX Classic", "fish_fillet"),
        ("Iglo ZQX Spinat", "frozen_spinach"),
        ("Rio Mare ZQX Pesto", "pesto"),
        ("Rio Mare ZQX Thunfisch", "tuna_can"),
        ("Staud's ZQX Chutney Apfel Knoblauch", "sauce"),
        ("Staud's ZQX Knoblauch", "pickles"),
        ("Vegavita ZQX Frankfurter", "veggie_sausage"),
        ("Vegavita ZQX Nuggets", "veggie_schnitzel"),
        ("Vegavita ZQX Tofu", "tofu"),
        ("Kelly's ZQX Jumpys Sour Cream", "crisps"),
        ("Kelly's ZQX Erdnüsse gesalzen", "peanuts"),
        ("Kelly's ZQX Popcorn", "popcorn"),
        ("Bahlsen ZQX Messino Vollmilch", "biscuits"),
        ("Bahlsen ZQX Contessa", "cake"),
        ("Oreo ZQX Sandwich", "ice_cream"),
        ("Oreo ZQX Milk-Snack", "milk_snack"),
        ("Zotter ZQX Mitzi Blue", "chocolate"),
        ("Zotter ZQX Trinkschokolade", "cocoa"),
        ("Heindl ZQX Gelee Minis", "gummy_bears"),
        ("Heindl ZQX Sissi Taler", "chocolate"),
        ("Hofbauer ZQX Krampuspackung", "chocolate"),
        ("Hofbauer-Schmidt ZQX Grüner Veltliner", "white_wine"),
        ("Loidl ZQX Salami-Pralinen", "salami"),
        ("Loidl ZQX Schinken", "ham"),
        ("Loidl ZQX Verhackert", "lard"),
        ("Kärntnermilch ZQX Drautaler", "semi_hard_cheese"),
        ("Kärntnermilch ZQX Vollmilch", "milk"),
        ("Kärntnermilch ZQX Kakao", "cocoa"),
        ("Kärntnermilch ZQX Milkfit Vanille", "protein_drink"),
        ("Gmundner Milch ZQX", "milk"),
        ("Kärntnermilch", "milk"),
        ("Käserebellen", None),
        ("Gmundner Milch ZQX Kochrahm", "cream"),
        ("NÖM ZQX fru fru Waldbeere", "yogurt"),
        ("NÖM ZQX Schlagobers", "cream"),
        ("Schärdinger ZQX Jogurella Kaffee Dessert", "yogurt"),
        ("Schärdinger ZQX Butter", "butter"),
        ("Schärdinger ZQX Grieskirchner", "semi_hard_cheese"),
        ("Schärdinger ZQX Kaisertaler", "camembert"),
        ("Mirabell ZQX Mozarttaler", "chocolate"),
        ("Hot Chip ZQX Stripz Wasabi", "crisps"),
        ("Seeberger ZQX Delikatess Feigen", "dried_figs"),
        ("Seeberger ZQX Mango getrocknet", "dried_mango"),
        ("Seeberger ZQX Walnusskerne", "walnuts"),
        ("Stripz ZQX Wasabi", "crisps"),
        ("Zweifel ZQX Vaya Snack Bean Salt", "crisps"),
        ("Zweifel ZQX Corn Taquitos Sweet Chili", "tortilla_chips"),
        ("Knorr ZQX Pasta Snack Bolognese", "instant_noodles"),
        ("Golden Seafood ZQX Frutti di Mare", "shrimp"),
        ("Wiesbauer ZQX Bergsteiger Snack", "salami"),
        ("Wiesbauer ZQX Beskada", "salami"),
        ("Wiesbauer ZQX Extrawurst", "lyoner"),
        ("Sonnhof ZQX Rinder-Pfeffersteaks", "beef"),
        ("Zott ZQX Sahnejog. Himbeer 140g", "yogurt"),
        ("Zott ZQX Topfen", "quark"),
        ("Dr. Oetker Bistro ZQX Baguette Hawaii", "frozen_pizza"),
        ("Anthon Berg ZQX Marzipan Zartbitter", "chocolate"),
        ("Mautner Markhof ZQX Kren scharf", "horseradish"),
        ("Mautner Markhof ZQX Estragon Senf", "mustard"),
        ("Mautner Markhof ZQX Hüttensenf mit Kren", "mustard"),
        ("Mautner Markhof ZQX Barbecue Sauce Honig & Senf", "bbq_sauce"),
        ("Moser Roth ZQX Edel-Vollmilch", "chocolate"),
        ("Dr. Oetker ZQX Baguette", "baguette"),
        ("Käserebellen ZQX Nussrebell", "semi_hard_cheese"),
        ("Käserebellen ZQX Heublumen Rebell", "semi_hard_cheese"),
        ("Käserebellen ZQX Camembert", "camembert"),
        ("Käserebellen ZQX Bergkäse", "emmental"),
        ("Knorr ZQX Feinschmecker Pfeffersauce", "sauce_mix"),
        ("Knorr ZQX Gulasch Saft Würfel", "sauce_mix"),
        ("Knorr ZQX Asia Snackbecher Ente", "instant_noodles"),
        ("Maggi ZQX Genießer Sauce Käse", "sauce_mix"),
        ("Inzersdorfer ZQX Rindsgulasch", "ready_meal"),
        ("Inzersdorfer ZQX Linsen mit Speck", "ready_meal"),
        ("Inzersdorfer ZQX Leberaufstrich", "veggie_spread"),
        ("Inzersdorfer ZQX Sugo Bolognese", "pasta_sauce"),
        # A grain alone is the product, beside another food its flavour.
        ("Fini ZQX Weizengrieß", "semolina"),
        ("Fini ZQX Bandnudeln Dinkelgrieß", "pasta"),
        # A plant-protein maker's product word names its own plant food.
        ("planted ZQX Bratwurst", "veggie_sausage"),
        ("planted ZQX Hack", "veggie_mince"),
        ("planted ZQX Steak", "veggie_schnitzel"),
        ("planted ZQX Kebab", "veggie_pieces"),
        ("Iglo ZQX Nuggets", "chicken_nuggets"),
        # Pasta makers' shapes are no croissants, and a spice house's curcuma is turmeric.
        ("Recheis ZQX Hörnchen", "pasta"),
        ("Recheis ZQX Spaghettini", "spaghetti"),
        ("Recheis ZQX Nockerlgrieß", "semolina"),
        ("Barilla ZQX Orecchiette", "pasta"),
        ("Barilla Mulino Bianco ZQX", "biscuits"),
        ("Kotányi ZQX Curcuma gemahlen", "turmeric"),
        ("Kotányi ZQX Kräutermischung Kräuter der Provence", "herbes_de_provence"),
        ("Kotányi ZQX Zwiebelgranulat", "onion_powder"),
    ],
)
def test_austrian_brand_lines(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


@pytest.mark.parametrize(
    "name", ["ZQX Meerwasser Nasenspray", "ZQX Brauseschlauch", "ZQX Spielwagen"]
)
def test_household_goods_at_a_discounter_are_no_food(name: str) -> None:
    assert is_non_food_product(name)


def test_a_closed_brand_names_its_line_as_a_compound_head() -> None:
    match = receipt_match("Coppenrath & Wiese ZQX Erdbeer-Sahnetorte", "billa")
    assert match == ProductMatch(built_in_food_id("cake"))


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
        ("dmBio Trockenfrüchte, Feigen", "dried_figs"),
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
        # The catalog splits vinegar into kinds; without a kind that fits, the broad word names
        # the shelf.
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
        ("enerBiO Kesselchips Meersalz", "crisps"),
    ],
)
def test_rossmann_labels_use_the_product_word(name: str, food: str) -> None:
    assert receipt_match(name, "rossmann") == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    "name",
    ["enerBiO Curry-Taler", "enerBiO Meersalz", "WellMix Vital Kost Vanille"],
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
        ("Pago ZQX Orange-Karotte-Zitrone", "drinks shelf"),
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


@pytest.mark.parametrize("name", ["ZQX Blanc", "ZQX Tee Auslese"])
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


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A baby brand's snack, porridge and jar, and a drink that stays a drink.
        ("Hipp ZQX Zebra Riegel Apfel", "baby_snack"),
        ("Hipp ZQX Reiswaffeln Birne", "baby_snack"),
        ("Holle ZQX Babykeks Dinkel", "baby_snack"),
        ("Hipp ZQX Gute Nacht Griessbrei", "baby_porridge"),
        ("Hipp ZQX Frucht & Getreide Apfel mit Babykeks", "baby_porridge"),
        ("Holle ZQX Gläschen Karotten", "baby_jar"),
        ("Hipp ZQX Reis mit Karotten & Pute", "baby_jar"),
        ("Hipp ZQX Gemüserisotto", "baby_jar"),
        ("Holle ZQX Still-Tee", "herbal_tea"),
        ("Hipp ZQX Mineralwasser", "water"),
        # A bakery's last word says what it baked; outside a bakery the word says nothing.
        ("ZQX Backstube Zqxschnitte", "cake"),
        ("ZQX Backstube Zqxkranz", "cake"),
        ("ZQX Backstube Langer Roggen", "bread"),
        ("ZQX Backstube Zqxpaerle", "rolls"),
        ("ZQX Backstube Zqx Burger", "burger_buns"),
        ("ZQX Backstube Zimtsternteig", "cookie_dough"),
        # An animal and a cut of it are its meat; a breed names the animal.
        ("ZQX Almrind Gusto", "beef"),
        ("ZQX Alpenochs Schnitzel", "beef"),
        ("ZQX Duroc Zqxsteak", "pork"),
        ("ZQX Schweinsbauchfleischstreifen", "pork"),
        # A sweets brand's line that names another food is that food.
        ("Bounty ZQX Ice Cream", "ice_cream"),
        ("Suchard Express ZQX", "cocoa"),
        ("Suchard ZQX Schokolade 70% Kakao", "chocolate"),
        ("Nestlé ZQX Cerealien", "muesli"),
        ("Mikado ZQX Milchschokolade", "biscuits"),
        ("Berger ZQX Hausbrot", "bread"),
        ("Rauch ZQX Blütenhonig", "honey"),
        ("Kotányi Zqxwein-Fix", "seasoning_mix"),
        # A multi-food maker's rest that is one prepared food's whole name is that food.
        ("Fischer Lebkuchenteig", "cookie_dough"),
        # A dried fruit and a fruit's chips are the dried food.
        ("ZQX Mango getrocknet", "dried_mango"),
        ("ZQX Apfelchips", "apple_chips"),
        ("ZQX Bananenchips", "banana_chips"),
    ],
)
def test_a_line_word_names_the_food(name: str, expected: str) -> None:
    match = receipt_match(name)
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # The neighbours keep their food: no bakery, no cut, a particle is no modifier, and a
        # new fruit or dough flavours what it is in.
        ("ZQX Almrind Joghurt", "yogurt"),
        ("ZQX Rosé IGP Terre du Midi", "rose_wine"),
        ("ZQX Joghurt Himbeer-Granatapfel", "yogurt"),
        ("ZQX Proteinriegel Cookie Dough", "protein_bar"),
        ("ZQX Eis Cookie Dough", "ice_cream"),
        ("ZQX Granatapfel", "pomegranate"),
        ("ZQX Paprika edelsüß", "paprika_powder"),
        ("ZQX Paprika rot", "bell_pepper"),
        ("ZQX Focaccia Olivenöl & Meersalz", "rolls"),
        ("ZQX Focaccia Prosciutto", "filled_roll"),
        ("ZQX Knäckebrot Meersalz", "crispbread"),
        ("ZQX Gurken Sticks", "pickles"),
        ("ZQX Kürbiskerne", "pumpkin_seeds"),
    ],
)
def test_a_line_word_leaves_its_neighbours(name: str, expected: str) -> None:
    match = receipt_match(name)
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    "name",
    ["ZQX Zqxkranz", "ZQX Backstube", "Hipp ZQX", "ZQX Nougat", "ZQX Erbsen"],
)
def test_a_line_word_without_a_food_stays_blank(name: str) -> None:
    match = receipt_match(name)
    assert match is None or match.preferred is None


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Paprika", "bell_pepper"),
        ("PAPRIKA", "bell_pepper"),
        ("Bio Paprika", "bell_pepper"),
        ("Paprika rot", "bell_pepper"),
        ("Paprika gelb", "bell_pepper"),
        ("Paprika grün", "bell_pepper"),
        ("Paprika Mix", "bell_pepper"),
        ("Paprika bunt", "bell_pepper"),
        ("Spitzpaprika", "bell_pepper"),
        ("ZQX Paprika", "bell_pepper"),
        ("ZQX Paprika rot", "bell_pepper"),
        ("Paprikapulver", "paprika_powder"),
        ("Paprika Pulver", "paprika_powder"),
        ("Paprika-Pulver", "paprika_powder"),
        ("Paprika edelsüß", "paprika_powder"),
        ("Paprika rosenscharf", "paprika_powder"),
        ("Paprika geräuchert", "paprika_powder"),
        ("Paprika süß", "paprika_powder"),
        ("Paprika scharf", "paprika_powder"),
        ("Paprika gemahlen", "paprika_powder"),
        ("Gewürzpaprika", "paprika_powder"),
        ("Paprikagewürz", "paprika_powder"),
        ("Paprika Gewürz", "paprika_powder"),
        ("Ostmann Paprika", "paprika_powder"),
        ("Kotányi Paprika", "paprika_powder"),
        ("Fuchs Paprika", "paprika_powder"),
        ("ZQX Paprika Pulver", "paprika_powder"),
        ("ZQX Paprikapulver", "paprika_powder"),
        ("ZQX Paprika edelsüß", "paprika_powder"),
    ],
)
def test_paprika_and_paprika_powder_match_distinct_foods(name: str, expected: str) -> None:
    match = receipt_match(name)
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


def test_a_butchers_bare_name_suggests_its_counter() -> None:
    # A Montafon butcher's bare name or line suggests cold cuts, never a fuzzy match on "Salz".
    for name in ("Salzgeber", "Salzgeber Zqxbröckle"):
        match = receipt_match(name)
        assert match is not None
        assert match.preferred is None
        assert match.suggested_category == "cold_cuts"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # SPAR's counter shortens cheeses, yoghurts, pasta and flours, and glues weights on.
        ("ZQX Bergk. g.u. 300g", "emmental"),
        ("ZQX Manch. 150g", "semi_hard_cheese"),
        ("ZQX Emmentscheiben 150g", "emmental"),
        ("ZQX Granapadanodop", "parmesan"),
        ("ZQX WeichkRotkult. ca.180g", "camembert"),
        ("ZQX Sahnej. Erdbeer", "yogurt"),
        ("ZQX Jogh. Natur", "yogurt"),
        ("ZQXTopfentraumKirsch180g", "pudding"),
        ("ZQX GuidoTiramisuClass.100g", "cake"),
        ("ZQX Spiral. 500g", "pasta"),
        ("ZQX Nude. breit", "pasta"),
        ("ZQX Tortelltomate", "tortellini"),
        ("ZQX Mehlglatt 1kg", "flour"),
        ("ZQX Krapf. Marille", "krapfen"),
        ("ZQX Streichw. fein", "sausages"),
        ("ZQX Senfkräuter", "mustard"),
        ("ZQX Brotgew 30g", "seasoning_mix"),
        ("ZQX Kornspitz400g", "rolls"),
        ("ZQX EdelziegeKraeut.c.200g", "goat_cheese"),
        ("ZQX PassataBasilico 700g", "passata"),
        ("ZQX Hirsch-  landjae.2P.180g", "salami"),
        ("ZQX Backr.Fri.FeineWelle1300g", "fries"),
        # A type number stays on its flour, and a butter pretzel is no bread.
        ("ZQX WeizmehlT700", "flour"),
        ("ZQX Butterbr. 80g", None),
    ],
)
def test_spar_counter_abbreviations(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Vegetables, herbs, fruit and seafood the catalog lacked.
        ("ZQX Fenchel", "fennel"),
        ("ZQX Fencheltee", "herbal_tea"),
        ("ZQX Pastinaken", "parsnips"),
        ("ZQX Topinambur", "jerusalem_artichoke"),
        ("ZQX Mangold", "chard"),
        ("ZQX Pak Choi", "pak_choi"),
        ("ZQX Gartenkresse", "cress"),
        ("ZQX Lemongrass", "lemongrass"),
        ("ZQX Sprossen", "sprouts"),
        ("ZQX Speisetrüffel", "truffles"),
        ("ZQX Bambussprossen", "bamboo_shoots"),
        ("ZQX Pomelo", "grapefruit"),
        ("ZQX Radler Grapefruit", "radler"),
        ("ZQX Calamari paniert", "squid"),
        ("ZQX Surimi Sticks", "surimi"),
        ("ZQX Kartoffelpüree", "mashed_potatoes"),
        # Austrian and shop words for foods the catalog has.
        ("ZQX Kohl", "white_cabbage"),
        ("ZQX Kohlrabi", "kohlrabi"),
        ("ZQX Gelbe Rüben", "carrots"),
        ("ZQX Garnelenspieße Knoblauch", "shrimp"),
        ("ZQX Vanilleeis", "ice_cream"),
        ("ZQX Mango Sorbet", "ice_cream"),
        ("ZQX Gulaschfleisch vom Jungstier", "beef"),
        ("ZQX Rindsbackerl", "beef"),
        ("ZQX Lamm-Schlögel", "lamb"),
        ("ZQX Salame Milano", "salami"),
        ("ZQX Salsiccia", "bratwurst"),
        ("ZQX Coppa di Parma", "cured_ham"),
        ("ZQX Pariserkranzl", "lyoner"),
        ("ZQX Edeltruthahnbrust gegrillt", "turkey_slices"),
        ("ZQX Gänseleberparfait", "liver_sausage"),
        ("ZQX Teufelroller", "herring"),
        ("ZQX Birnenhälften", "compote"),
        ("ZQX Fruchtcocktail", "compote"),
        ("ZQX Gemüse Allerlei", "frozen_vegetables"),
        ("ZQX Staubzucker", "powdered_sugar"),
        ("ZQX Zuckersticks", "sugar"),
        ("ZQX Kokosette", "desiccated_coconut"),
        ("ZQX Wildpreiselbeeren", "jam"),
        ("ZQX Spirelli", "pasta"),
        ("ZQX Kritharaki", "pasta"),
        ("ZQX Hühnerwürfel", "stock_cubes"),
        ("ZQX Gazpacho", "soup"),
        ("ZQX Coleslaw", "deli_salad"),
        ("ZQX Sahnewunder", "cream"),
        ("ZQX Streichgold", "butter"),
        ("ZQX Ghee", "butter"),
        ("ZQX Pecannusskerne", "pecans"),
        ("ZQX Erdnuss pikant", "peanuts"),
        ("ZQX Nusskern Mix", "trail_mix"),
        ("ZQX Mischnuesse 300g", "trail_mix"),
        ("ZQX Peterkraus im Topf", "parsley"),
        ("ZQX Oma's Schmalztopf", "lard"),
        ("ZQX Bio-Vollkorn Dinkelbrei", "baby_porridge"),
        ("ZQX Air Fryer Fajita Mix", "seasoning_mix"),
        ("ZQX Chiliwurzerl", "salami"),
        ("ZQX vegane Wurzerl", "veggie_sausage"),
        ("ZQX Baguette Thunfisch", "filled_roll"),
        ("ZQX Baguette Brötchen Ei und Kräuter", "filled_roll"),
        ("ZQX Chicken Nuggets Baguette", "filled_roll"),
        ("ZQX Baguette Kräuter", "baguette"),
        ("ZQX Baguette Tomate", "baguette"),
        ("ZQX Baguette Grande Thunfisch", "frozen_pizza"),
        ("ZQX Obstmus Apfel-Banane", "fruit_pouch"),
        ("ZQX Quetsche Mango-Pfirsich", "fruit_pouch"),
        ("ZQX Apfelmus", "applesauce"),
        ("ZQX Bio-Brotkörbchen", "bread"),
        ("ZQX Antipastimix Bunter Mix", "mixed_antipasti"),
        ("ZQX Paprika gegrillt", "mixed_antipasti"),
        ("ZQX Grill Paprika Ketchup", "ketchup"),
        ("ZQX Eisalat", "deli_salad"),
        ("ZQX Italienischer Salat", "deli_salad"),
        ("ZQX Taramasalat", "deli_salad"),
        ("ZQX Mini Blinis", "pancakes"),
        ("ZQX Paprika spitz", "bell_pepper"),
        ("ZQX Protein Snack Bar Strawberry", "protein_bar"),
        ("ZQX Proteinriegel Dark Chocolate", "protein_bar"),
        ("ZQX Müsliriegel Dark Chocolate", "cereal_bars"),
        ("ZQX Dark Chocolate", "chocolate"),
        ("ZQX Poke Cup Veggie", "ready_meal"),
        ("ZQX Veggie Fruchtbären", "gummy_bears"),
        ("ZQX Feine Ziege", "goat_cheese"),
        ("ZQX Hühnerfiletspitzen mit Sesampanade", "frozen_chicken"),
        ("ZQX Backteignuggets", "chicken_nuggets"),
        ("ZQX Kids Hühnersticks", "chicken_nuggets"),
        ("ZQX Kartoffeltopf mit Bohnen und Speck", "stew"),
        ("ZQX Alt-Wiener Suppentopf", "soup"),
        ("ZQX Pistazienkerne geröstet & gesalzen", "pistachios"),
        ("ZQX Backofen Fisch knusprig", "fish_fillet"),
        ("ZQX Bianco Modena", "balsamic_vinegar"),
        ("ZQX Biancoro di Modena", "balsamic_vinegar"),
        ("ZQX Apfelessig Walnuss", "apple_cider_vinegar"),
        ("ZQX Walnuss Schnaps", "schnapps"),
        ("ZQX Brot Walnuss", "bread"),
        ("ZQX 4D Gummy Blocks", "gummy_bears"),
        ("ZQX Gummy Mango", "gummy_bears"),
        ("ZQX Pudding Vanille-Geschmack", "pudding"),
        ("ZQX Joghurt Vanille-Geschmack", "yogurt"),
        ("ZQX Chips Sour Cream Geschmack", "crisps"),
        ("ZQX Instant Noodles Huhn Geschmack", "instant_noodles"),
        ("ZQX Pommes Salz", "seasoning_mix"),
        ("ZQX Pommes frites", "fries"),
        ("ZQX Tempura Backteig - Mischung", "baking_mix"),
        ("ZQX Hühnernuggets im Backteig", "chicken_nuggets"),
        ("ZQX Würze flüssig", "seasoning_mix"),
        ("ZQX Bio-Speise-Würze", "seasoning_mix"),
        ("ZQX Omas Suppenwürze", "seasoning_mix"),
        ("ZQX Salatwürze", "salad_dressing_mix"),
        ("ZQX Čajna pašteta", "veggie_spread"),
        ("ZQX Jetrena pašteta", "liver_sausage"),
        ("ZQX Schlemmerfilet Brokkoli mit Seelachs", "fish_bake"),
        ("ZQX Schlemmerfilet Senf", "fish_bake"),
        ("ZQX Seelachs", "pollock"),
        # A beer word beats a juice in the beer: "ZQX ORANGENSAFT BIER".
        ("ZQX Orangensaft Bier", "beer"),
        ("ZQX Grapefruit Juice Lager", "beer"),
        ("ZQX Orangensaft", "orange_juice"),
        ("ZQX Mangohälften getrocknet", "dried_mango"),
        ("ZQX Kalbs-Brust mit Knochen", "beef"),
        ("ZQX Gelier Fix", "gelatin"),
        # A mousse beside kefir is kefir, and a soup's vegetables are soup greens.
        ("ZQX Kefir Mousse Heidelbeere", "kefir"),
        ("ZQX Minestrone", "soup"),
        ("ZQX Minestrone Suppengemüse", "soup_greens"),
    ],
)
def test_food_words_from_the_austrian_blanks(name: str, expected: str) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A dish holds what fills it: egg in a sandwich, cheese in pasta, a sausage in a sauce.
        ("ZQX Ei-Schnittlauch Sandwich", "sandwich"),
        ("ZQX Cannelloni Ricotta Spinat", "pasta"),
        ("ZQX Sugo Salsiccia", "pasta_sauce"),
        ("ZQX Eis Panna Cotta", "ice_cream"),
        # A cake holds its brittle, a dough its fruit, a yoghurt its tinned fruit.
        ("ZQX Lebkuchen Mandelkrokant", "cake"),
        ("ZQX Cookie Teig Banane", "cookie_dough"),
        ("ZQX Joghurt Fruchtcocktail", "yogurt"),
        # A croissant beside its ham and cheese is filled; a chocolate waffle stays a waffle.
        ("ZQX Laugencroissant Schinken Käse", "filled_roll"),
        ("ZQX Waffeln Schokolade", "waffles"),
        # Seeds are roasted with their spice.
        ("ZQX Kürbisknabberkerne Zimt", "pumpkin_seeds"),
        # A blend is named for what it seasons, but a fish with its seasoning is no blend.
        ("ZQX Fischgewürz", "seasoning_mix"),
        ("ZQX Dorade mit Grillgewürz", None),
        ("ZQX Gouda", "gouda"),
    ],
)
def test_a_carrier_holds_its_filling(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


def test_foods_of_one_shelf_suggest_it_and_still_search() -> None:
    # Two cheeses no word chooses between suggest the cheese shelf, but leave the search to
    # find either of them first; a dried fruit word suggests the dried fruit shelf.
    both = receipt_match("ZQX Mascarpone & Gorgonzola", "spar")
    assert both is not None
    assert (both.preferred, both.suggested_category, both.suggested_name) == (None, "cheese", None)
    dried = receipt_match("ZQX Beeren getrocknet", "spar")
    assert dried is not None
    assert (dried.preferred, dried.suggested_category) == (None, "nuts_dried_fruit")
    # A cup of several fruits suggests the fruit shelf, a mackerel or a lobster the fish shelf;
    # a yoghurt with mixed berries stays a yoghurt.
    for name, shelf in (
        ("ZQX Obstbecher Beerenmix", "fruit"),
        ("ZQX Makrelenfilets", "fish"),
        ("ZQX Hummer ganz, gekocht", "fish"),
    ):
        cup = receipt_match(name, "spar")
        assert cup is not None
        assert (cup.preferred, cup.suggested_category) == (None, shelf)
    yogurt = receipt_match("ZQX Joghurt Beerenmix", "spar")
    assert yogurt == ProductMatch(built_in_food_id("yogurt"))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Makers whose lines name their food, and a neighbour of each that must not change.
        ("Wiener Zucker ZQX Staubzucker", "powdered_sugar"),
        ("Wiener Zucker ZQX Würfel", "sugar"),
        ("Driscoll's ZQX Brombeeren", "blackberries"),
        ("Ehrmann ZQX VanilleTraum Kirsche", "pudding"),
        ("Ehrmann High Protein ZQX Mousse", "protein_pudding"),
        ("Danone Obstgarten ZQX Kirsche", "quark"),
        ("Argeta ZQX Huhn", "veggie_spread"),
        ("Dr. Oetker Die Ofenfrische ZQX Salami", "frozen_pizza"),
        ("Dr. Oetker Tradizionale ZQX Mozzarella", "frozen_pizza"),
        ("Schärdinger ZQX Streichgenuss Rapsöl", "butter"),
        ("Schärdinger ZQX Baronesse", "semi_hard_cheese"),
        ("Knusperli ZQX Schoko", "muesli"),
        ("Knusperli ZQX Porridge Apfel", "oats"),
        ("Lambertz ZQX Lebkuchenmischung", "cake"),
        ("Lambertz ZQX Spekulatius", "biscuits"),
        ("Efko ZQX Party Mix", "pickles"),
        ("Efko ZQX Diavolos", "chili"),
        ("Efko ZQX Knoblauch", "garlic"),
        ("Fireland ZQX Rub Chicken", "seasoning_mix"),
        ("Levoni ZQX Salsiccia", "salami"),
        ("Parmalat ZQX Chef Panna", "cream"),
        ("Maresi ZQX Original", "cream"),
        ("Maresi ZQX Kaffeemilch", "milk"),
        ("QimiQ ZQX Classic", "cream"),
        ("QimiQ ZQX Whip Sahne-Dessert", "pudding"),
        ("Imperial ZQX das Original", "cake"),
        ("Olasagasti ZQX Thunfischfilet", "tuna_can"),
        ("Nestlé ZQX Pirulo Mango", "ice_cream"),
        ("Ledo ZQX Quattro", "ice_cream"),
        ("Vegavita ZQX Scheiben", "plant_cheese"),
        ("die Ohne ZQX Scheiben", "plant_cheese"),
        ("Schär ZQX Meisterbäckers Mehrkorn", "bread"),
        ("Frivissa ZQX Reines Pflanzenfett", "coconut_oil"),
        ("Frivissa ZQX Frittieröl", "frying_oil"),
        ("Walserstolz ZQX Joghurt", "yogurt"),
        ("Wiberg ZQX Steak", "seasoning_mix"),
        ("Wiberg ZQX Pfeffer schwarz", "black_pepper"),
        ("Uitz Mühle ZQX Weizenmehl", "flour"),
        ("Holzmann ZQX Spaghetti", "spaghetti"),
        ("Betz ZQX Linzer Kipferl", "biscuits"),
        ("Betz ZQX Krapfen", "krapfen"),
        ("Lattella ZQX Mango", "milk_drink"),
        ("Kletzerl ZQX Feurig", "salami"),
        ("Simon Tötschinger ZQX Akazie", "honey"),
        ("Reyhani ZQX Basmati", "rice"),
        ("Pep Up Life ZQX Sprossenbeutel", "sprouts"),
        ("Meica ZQX Mini Wini", "sausages"),
        ("Kameel ZQX Gemüsesalat", "deli_salad"),
        ("Heinz ZQX Baked Beanz", "baked_beans"),
        ("Heinz ZQX Tomato Ketchup", "ketchup"),
        ("Unsere Heimat ZQX Blütenhonig", "honey"),
        ("Unsere Heimat ZQX Erdäpfel", "potatoes"),
        ("Harry ZQX Sonnenkern", "bread"),
        ("Harry ZQX Sandwich", "toast"),
        ("Oet.Bistro Bag.ZQX 250g", "frozen_pizza"),
        ("Efko ZQX Obstmus Apfel", "compote"),
        ("Exquisa ZQX Cheesecake Lemon", "cake"),
        ("Coppenrath & Wiese ZQX Cheesecake", "cake"),
        ("Heinrich Kühlmann ZQX Kartoffelsalat", "potato_salad"),
        ("Heinrich Kühlmann ZQX Antipastispieße", "mixed_antipasti"),
        ("Wojnar ZQX Ei Tramezzini", "veggie_spread"),
        ("Wojnar x Wiesbauer ZQX Feines Ei", "sandwich"),
        ("Manja Niemetz ZQX Manja", "chocolate_bar"),
        ("Niemetz ZQX Gugelhupf", "cake"),
        ("Alpro ZQX Soja Vanille Drink", "soy_milk"),
        ("Alpro ZQX This is Tasty", "oat_milk"),
        ("Alpro ZQX Barista Drink Karamell", "plant_drink"),
        ("Alpro ZQX Soja Mango", "plant_yogurt"),
        ("planted ZQX pulled BBQ", "veggie_pieces"),
        ("planted ZQX Grillspieß", "veggie_skewers"),
        ("Mandl's Ziegenhof ZQX Chili", "goat_cheese"),
        ("Mandl's Ziegenhof ZQX Zwiebelmarmelade", "jam"),
        ("GM Pesendorfer ZQX Kerne Walnuss", "walnuts"),
        ("GM Pesendorfer ZQX Kichererbsen Salz", "chickpeas"),
        ("Danone Dany+Sahne ZQX Schoko", "pudding"),
        ("Felix ZQX Kleine Feine Gurken", "pickles"),
        ("Felix ZQX Tomatenketchup", "ketchup"),
        ("Retzer ZQX Weinviertler Jausenzwiebel", "pickles"),
        ("Retzer ZQX Sauerkraut", "sauerkraut"),
        ("Radatz ZQX Franzfurter", "sausages"),
        ("Beba ZQX Expert HA Pre", "infant_formula"),
        ("Knorr ZQX Rindessa", "stock_cubes"),
        ("Maggi ZQX Würze", "seasoning_mix"),
        # A brewery's beer named a juice stays a beer.
        ("Brewdog ZQX Juice Grapefruit", "beer"),
        ("Schärdinger ZQX Protein Käse-Kugel", "semi_hard_cheese"),
    ],
)
def test_austrian_makers_from_the_blanks(name: str, expected: str) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    ("name", "category"),
    [
        # A cheese dairy's, a cheese seller's and a baby maker's title without a food word
        # suggests its shelf.
        ("Walserstolz ZQX", "cheese"),
        ("Ellersdorfer ZQX mager", "cheese"),
        ("Freche Freunde ZQX Bällchen", "baby_food"),
        ("Prima Donna ZQX maturo", "cheese"),
        ("Le Montagnard ZQX", "cheese"),
    ],
)
def test_a_makers_title_without_a_food_suggests_its_shelf(name: str, category: str) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert (match.preferred, match.suggested_category) == (None, category)
