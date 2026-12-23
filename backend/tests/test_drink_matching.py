"""Which drink a printed name means: juices, beers, wines and spirits, soft drinks and coffee."""

import pytest

from speis.foods.catalog import built_in_food_id
from speis.foods.product_names import ProductMatch, receipt_match

# A wine of no one colour or a juice of no one fruit has no food: it suggests its shelf.
_SHELVES = {"alcohol shelf": "alcohol", "drinks shelf": "drinks"}


def _assert_suggests(name: str, store: str, expected: str | None) -> None:
    match = receipt_match(name, store)
    assert match is not None
    if expected in _SHELVES:
        assert (match.preferred, match.suggested_category) == (None, _SHELVES[expected])
    else:
        assert match.preferred == (built_in_food_id(expected) if expected else None)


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
