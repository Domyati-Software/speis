"""What a store's own labels, till abbreviations and price markers mean."""

import pytest

from speis.foods.catalog import built_in_food_id
from speis.foods.product_names import (
    ProductMatch,
    is_non_food_product,
    receipt_match,
)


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
        ("rewe", "ZQX SCHOK TRAUB VOLL", "chocolate"),
        ("rewe", "ERDBEEREN OHNE SCHOKOLADE", "strawberries"),
        ("rewe", "ZQX SCHOKO ERDBEER JOGHURT", "yogurt"),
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
    "name", ["ZQX Meerwasser Nasenspray", "ZQX Brauseschlauch", "ZQX Spielwagen"]
)
def test_household_goods_at_a_discounter_are_no_food(name: str) -> None:
    assert is_non_food_product(name)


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
