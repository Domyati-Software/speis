import csv
import subprocess
import sys
from importlib.resources import files
from pathlib import Path

import pytest
from litestar.testing import AsyncTestClient

from speis.foods.catalog import built_in_categories, built_in_food_id, load_catalog
from speis.foods.product_names import (
    ProductMatch,
    barcode_prediction,
    is_non_food_product,
    receipt_match,
)
from speis.foods.product_text import clean_name
from tests.conftest import MakeUser
from tests.stock_helpers import main_household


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
        ("Sun Snacks Paprika Chips", "crisps"),
        ("Griesson Chocolate Mountain Cookies", "biscuits"),
        ("De Rit Erdnussmus", "peanut_butter"),
        ("Roland Zwieback", "rusk"),
    ],
)
def test_a_maker_of_sweets_and_snacks_keeps_its_foods(name: str, expected: str) -> None:
    food = built_in_food_id(expected)
    prediction = barcode_prediction(name, name, None).match

    assert (hints := receipt_match(name)) is not None and hints.preferred == food
    assert prediction is not None and prediction.preferred == food


@pytest.mark.parametrize("name", ["PARTY CRACKER & POPCORN", "HAUSGEMACHT SUPPE & EINTOPF"])
def test_a_suggested_shelf_is_a_category_members_see(name: str) -> None:
    hints = receipt_match(name)

    assert hints is not None and hints.suggested_category in built_in_categories()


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


def test_a_closed_brand_names_its_line_as_a_compound_head() -> None:
    match = receipt_match("Coppenrath & Wiese ZQX Erdbeer-Sahnetorte", "billa")
    assert match == ProductMatch(built_in_food_id("cake"))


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
