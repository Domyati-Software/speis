import json
from collections.abc import AsyncIterator
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from scripts.extended_receipt import expected_rows
from scripts.extended_receipt import labels as extended_labels
from speis.barcodes.resolution import Resolution, Suggested, Unknown
from speis.config import Settings
from speis.foods.catalog import built_in_food_id, load_catalog
from speis.foods.product_names import receipt_match
from speis.receipts.aldi import parse_aldi
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.routes import NotFood, match_receipt
from tests.corpus import CORPUS, LABELS, corpus_labels, receipt_id, with_extended


@pytest.fixture
async def db(settings: Settings) -> AsyncIterator[AsyncSession]:
    engine = create_async_engine(settings.database_url)
    try:
        async with AsyncSession(engine) as session:
            yield session
    finally:
        await engine.dispose()


@pytest.fixture
def labels() -> dict[str, str]:
    result = corpus_labels()
    assert len(result) == len(LABELS.read_text().splitlines()), "Duplicate receipt label"
    keys = {food.key for food in load_catalog().foods}
    for name, label in result.items():
        assert label == "none" or set(label.split("|")) <= keys, (name, label)
    return result


@pytest.mark.parametrize(
    "folder", with_extended(sorted(p for p in CORPUS.iterdir() if p.is_dir())), ids=receipt_id
)
async def test_every_receipt_item_matches(
    folder: Path, db: AsyncSession, labels: dict[str, str]
) -> None:
    """Replay the rows checked by test_corpus with the real store and no household links. An
    extended receipt brings its own labels.tsv and uses only those."""
    data = json.loads((folder / "expected.json").read_text())
    lines = [ReceiptLine(**row) for row in data["rows"]]
    store = folder.name.split("-", 1)[0]
    if folder.parent != CORPUS:
        wanted = extended_labels(folder, expected_rows(folder), catalog=False)
    else:
        wanted = labels
    receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), store)
    keys = {food.id: food.key for food in load_catalog().foods}
    errors = []
    assert lines and len(receipt.items) == len(lines)
    for row in receipt.items:
        expected = wanted.get(row.name)
        if expected == "none" and row.match == Unknown(product=None):
            continue
        if isinstance(row.match, Suggested):
            actual = keys[row.match.food_ids[0]]
            if expected and actual in expected.split("|"):
                continue
        else:
            actual = row.match
        errors.append(f"{row.name}: expected {expected or 'a label'}, got {actual}")
    assert not errors, "\n".join(errors)


async def test_counter_suggestions_are_store_specific(db: AsyncSession) -> None:
    receipt = ParsedReceipt([ReceiptLine(None, "BELEG WURST/SCHINKEN", 1)])
    result = await match_receipt(db, UUID(int=0), receipt, "other")
    assert result.items[0].match == Unknown(product=None)


@pytest.mark.parametrize(
    ("name", "unwanted"),
    [
        # Every alcohol-free beer reads like an alcohol-free wine or spirit, a coconut biscuit
        # like coconut water, and a salad like the juice made from it.
        ("ZQX Clausthal alkoholfrei", {"alcohol_free_wine", "alcohol_free_spirit"}),
        ("ZQX Kokosbusserl", {"coconut_water"}),
        ("ZQX Karottensalat", {"carrot_juice"}),
        ("ZQX Schwedenbomben", {"liqueur"}),
        ("ZQX Beerenauslese 40 Teebeutel", {"dessert_wine"}),
    ],
)
async def test_a_search_offers_no_food_only_a_titles_words_name(
    db: AsyncSession, name: str, unwanted: set[str]
) -> None:
    receipt = await match_receipt(
        db, UUID(int=0), ParsedReceipt([ReceiptLine(name, name, 1)]), "spar"
    )
    match = receipt.items[0].match
    keys = {food.id: food.key for food in load_catalog().foods}
    assert not isinstance(match, Suggested) or keys[match.food_ids[0]] not in unwanted


async def test_first_suggestion_on_labelled_receipt_names(
    db: AsyncSession, labels: dict[str, str]
) -> None:
    lines = [ReceiptLine(text=name, name=name, units=1) for name in labels]
    receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), "other")
    keys = {food.id: food.key for food in load_catalog().foods}
    suggestions = {
        row.name: keys[row.match.food_ids[0]] if isinstance(row.match, Suggested) else None
        for row in receipt.items
    }
    assert suggestions["MEERSALZSCHINKEN"] == "ham"
    assert suggestions["HAEHNCHENSALAMI"] == "salami"
    assert suggestions["TOMATEN STUECKIG"] == "canned_tomatoes"
    assert suggestions["GEROLST.MEDIUM"] == "water"
    assert suggestions["MA.GAT TOMATE"] == "soup"
    assert suggestions["BARILLA BASISSAUCE"] == "pasta_sauce"
    assert suggestions["IGLO SCHLEMMERF."] == "fish_bake"
    assert suggestions["FANTA LEMON"] == "fanta"
    assert suggestions["PAUL.SPEZI Z.0,33L"] == "paulaner_spezi"
    assert suggestions["OSTM.KARDAMOM"] == "cardamom"
    assert suggestions["OSTM.NELKEN GANZ"] == "cloves"
    assert suggestions["FALA OMA'S HEFE"] == "fresh_yeast"
    assert suggestions["BIZZL ORANGE"] == "bizzl"
    assert suggestions["DEIT TROP.FRÜCHTE"] == "deit"
    assert suggestions["ZITRONENSAFT"] == "lemon_juice"
    foods = {name: label.split("|") for name, label in labels.items() if label != "none"}
    correct = sum(suggestions[name] in acceptable for name, acceptable in foods.items())
    nonfood_errors = sum(
        suggestions[name] is not None for name, label in labels.items() if label == "none"
    )
    assert suggestions["YOUCOOK PASTA"] == "ready_meal"
    assert suggestions["DELV.MACCHERONELLI"] == "pasta"
    assert suggestions["JA! MARKENBUTTER"] == "butter"
    assert suggestions["REWE Feine Welt Hüftsteak"] == "beef"
    assert suggestions["Weihenstephan Butter mild gesäuert 82%, 250 g"] == "butter"
    assert suggestions[">DIG. KÜCHENWAAGE"] is None
    assert suggestions["WC-STEIN"] is None
    assert correct >= 375
    assert nonfood_errors == 0


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("KARTOFFELSALAT", "potato_salad"),
        ("FLEISCHSALAT", "meat_salad"),
        ("INSTANTNUDELN", "instant_noodles"),
        ("KATHI BACKMISCHUNG", "baking_mix"),
        ("APPEL HERINGSFILET", "canned_herring"),
        ("HIPP ABENDBREI", "baby_jar"),
        ("HIPP MILCHBREI", "baby_porridge"),
        ("HIPP QUETSCHIE", "fruit_pouch"),
        ("APTAMIL PRE", "infant_formula"),
        ("APTAMIL TRINKFERTIG", "bottled_formula"),
        ("APTAMIL PRE 4X200ML", "bottled_formula"),
        ("BEBIVITA FOLGEMILCH", "infant_formula"),
        ("POWERADE MOUNTAIN BLAST 0,5", "sports_drink"),
        ("GATORADE ORANGE 0,5L", "sports_drink"),
        ("HOFM.MARKKLÖSSC.", "marrow_dumplings"),
        ("CASA ANTIPASTI", "mixed_antipasti"),
        ("TEIGW.VOLLK.MUSCHEL", "pasta"),
        ("MIESMUSCHELN", "mussels"),
        ("HÄHNCHENFILET TEILST.", "chicken_breast"),
        ("RIND MARKKNOCHEN", "beef"),
        ("SUPPENGRÜN BUND", "soup_greens"),
        ("KAUKNOCHEN RIND", "dog_treats"),
        ("GOLDK.BRIOCHE GESCHN.", "bread"),
        ("BRIOCHE BUNS 4ST", "burger_buns"),
        ("FUCHS SUPPENGEW.", "seasoning_mix"),
        ("G&G MILCHDRINK SCHOKO,ERDBBANANE 500ML", "milk_drink"),
        ("G&G MILCHDRINK SCHOKO", "milk_drink"),
        ("MUELLERMILCH SCHOKO 400ML", "milk_drink"),
        ("G&G SCHOKO-DRINK 0,5L", "milk_drink"),
        ("SCHOKOMILCH", "milk_drink"),
        ("ERDBEERMILCH", "milk_drink"),
        ("KNORR SALATKRÖNUNG 5ER ZWIEBEL-KRÄUT.40G", "salad_dressing_mix"),
        ("KNORR SALATKRÖNUNG 5ER PAPRIKA-KRÄU", "salad_dressing_mix"),
        ("MAGGI SALATFIX", "salad_dressing_mix"),
        ("G&G ORANGENLIMONA. PET1,5", "orange_soda"),
        ("G&G ZITRONENLIMONA. PET1,5", "lemon_soda"),
        ("G&G KIRSCHLIMONADE 1,5L", "fruit_soda"),
        ("G&G KIRSCHLIMONA. PET1,5", "fruit_soda"),
        ("MAGGI SALATFIX DILL", "salad_dressing_mix"),
        # Named Swiss cheeses: a cave-aged line keeps a variety it names.
        ("ZQX SCHARFER MAXX 200G", "semi_hard_cheese"),
        ("ZQX KALTBACH LE CREMEUX", "semi_hard_cheese"),
        ("ZQX KALTBACH EMMENTALER", "emmental"),
        # Croutons garnish a soup, and a salad with them stays a salad.
        ("ZQX CROUTONS KRÄUTER 100G", "soup_garnish"),
        ("CAESAR SALAT MIT CROUTONS", "mixed_salad"),
        ("ZQX SALAT CAESAR MIT CROUTONS", "mixed_salad"),
        ("ZQX SALATMIX CROUTONS", "mixed_salad"),
        ("ZQX BLATTSALAT CROUTONS", "mixed_salad"),
        ("ZQX TOMATENSUPPE CROUTONS", "soup"),
        ("ZQX CROUTONS KNOBLAUCH", "soup_garnish"),
        ("ZQX CROUTONS MIT GOUDA", "soup_garnish"),
        ("ZQX CROUTONS TOMATE", "soup_garnish"),
        ("ZQX BIO TOMTENK.", "tomato_paste"),
    ],
)
async def test_receipt_names_suggest_the_newer_catalog_foods(
    db: AsyncSession, name: str, key: str
) -> None:
    match = await _match_line(db, name)
    assert isinstance(match, Suggested)
    assert match.food_ids[0] == built_in_food_id(key)


# Invented till names in Austrian German, each next to a neighbour that must keep its food.
AUSTRIAN_NAMES: dict[str, str | None] = {
    # Meat and sausages
    "ZQX RINDERFASCHIERTES": "minced_meat",
    "ZQX PUTEN-FASCHIERTES": "minced_meat",
    "ZQX HENDL KNACKER": "sausages",
    "ZQX HENDL FILET": "chicken_breast",
    "ZQX HENDLKEULEN": "chicken_legs",
    "ZQX HENDL FRANKFURTER": "sausages",
    "ZQX BRATHENDL GEWUERZSALZ": "seasoning_mix",
    "ZQX KAESEKRAINER 3STK": "sausages",
    "ZQX DEBREZINER": "sausages",
    "ZQX KALBSBRATWUERSTEL": "bratwurst",
    "ZQX EXTRAWURST": "lyoner",
    "ZQX CABANOSSI": "salami",
    "ZQX TIROLER LANDJAEGER": "salami",
    "ZQX POLNISCHE": "fleischwurst",
    "ZQX GEWUERZGURKEN POLNISCHE ART": "pickles",
    "ZQX BEIRIED": "beef",
    "ZQX TAFELSPITZ": "beef",
    "ZQX SCHWEINSKARREE": "pork",
    "ZQX KARREE-SPECK": "bacon",
    "ZQX BREZE KNUSPER-STELZE": "pretzels",
    # Bakery and dairy
    "ZQX KORNSPITZ 4STK": "rolls",
    "ZQX MOHNWECKERL": "rolls",
    "ZQX SEMMERL": "rolls",
    "ZQX KORNSTANGERL": "rolls",
    "ZQX SALZSTANGERL": "rolls",
    "ZQX LAUGENSTANGERL": "pretzels",
    "ZQX SEMMEL-BROESEL": "breadcrumbs",
    "ZQX BUTTERKIPFERL": "croissants",
    "ZQX VANILLEKIPFERL": "biscuits",
    "ZQX MARILLENKRAPFEN": "krapfen",
    "ZQX TOPFENSTRUDEL": "cake",
    "ZQX BACKMISCHUNG STRIEZEL": "baking_mix",
    "ZQX FRISCHGERM": "fresh_yeast",
    "ZQX TROCKENGERM 3X7G": "dry_yeast",
    "ZQX EIERFLECKERL": "pasta",
    "ZQX SCHLAGOBERS 36%": "cream",
    "ZQX ERDBEEROBERS-TOERTCHEN": "cake",
    "ZQX HEUMILCH 3,5%": "milk",
    "ZQX GOUDA AUS HEUMILCH": "gouda",
    "ZQX HEUMILCH TEEBUTTER": "butter",
    # The product, not its flavour or what comes with it
    "ZQX FRUCHTJOGHURT ERDBEERE": "yogurt",
    "ZQX ERDBEEREN 500G": "strawberries",
    "ZQX SENF MIT HONIG": "mustard",
    "ZQX HONIG 500G": "honey",
    "ZQX CABANOSSI MIT KAESE": "salami",
    "ZQX SEMMERL MIT SCHINKEN": "filled_roll",
    "ZQX EIWEISSBROT MIT MANDELN": "bread",
    # Produce, condiments and the foods Austria adds
    "ZQX KREN": "horseradish",
    "ZQX APFELKREN 150G": "horseradish",
    "ZQX SENF MITTELSCHARF": "mustard",
    "ZQX KREN-FRISCHKAESE": "cream_cheese",
    "ZQX KOHLSPROSSEN 500G": "brussels_sprouts",
    "ZQX VOGERLSALAT 125G": "lambs_lettuce",
    "ZQX EISBERGSALAT": "iceberg_lettuce",
    "ZQX HAEUPTELSALAT": "butterhead_lettuce",
    "ZQX FISOLEN TK": "green_beans",
    "ZQX MARILLEN 500G": "apricots",
    "ZQX MARILLENMARMELADE": "jam",
    "ZQX ZWETSCHKEN": "plums",
    "ZQX RIBISEL ROT": "red_currants",
    "ZQX WEICHSELN IM GLAS": "canned_cherries",
    "ZQX PARADEISER RISPEN": "tomatoes",
    "ZQX PARADEISMARK": "tomato_paste",
    "ZQX ROTE RUEBEN": "beetroot",
    "ZQX EIERSCHWAMMERL": "mushrooms",
    "ZQX GURKERL": "pickles",
    "ZQX PFEFFERONI": "chili",
    "ZQX JUNGZWIEBEL": "spring_onions",
    "ZQX AJVAR MILD": "ajvar",
    "ZQX TOMATENKETCHUP": "ketchup",
    "ZQX KUERBISKERNOEL": "pumpkin_seed_oil",
    "ZQX KUERBISKERNE": "pumpkin_seeds",
    "ZQX GRAMMELSCHMALZ": "lard",
    "ZQX BUTTERSCHMALZ": "butter",
    "ZQX SEMMELKNOEDEL": "dumplings",
    "ZQX KNOEDELBROT": "bread",
    "ZQX GNOCCHI": "gnocchi",
    "ZQX CEVAPCICI": "cevapcici",
    "ZQX LEBERKNOEDELSUPPE": "soup",
    "ZQX DEBREZINER WUERSTELSUPPE": "soup",
    # Cuts of meat, cold cuts and fish
    "ZQX MAISHENDL OBERKEULEN": "chicken_legs",
    "ZQX MAISHENDL BRUSTFILET": "chicken_breast",
    "ZQX HENDL KEULENSCHNITZERL": "chicken_legs",
    "ZQX HUEHNERFILET NATUR": "chicken_breast",
    "ZQX PUTENBRUSTFILET": "turkey_breast",
    "ZQX RINDSSCHNITZEL": "beef",
    "ZQX SCHWEINSSCHNITZEL": "pork",
    "ZQX SCHOPFSTEAK VOM SCHWEIN": "pork",
    "ZQX SIEDEFLEISCH": "beef",
    "ZQX SELCHFLEISCH": "pork",
    "ZQX SCHINKENSPECKSTIFTERL": "bacon",
    "ZQX KANTWURST": "salami",
    "ZQX KAESEWURST": "sausages",
    "ZQX HUEHNER-EXTRAWURST": "lyoner",
    "ZQX BRATENAUFSCHNITT": "deli_meat",
    "ZQX PROSCIUTTO COTTO": "ham",
    "ZQX PROSCIUTTO CRUDO": "cured_ham",
    "ZQX REGENBOGENFORELLEN": "trout",
    "ZQX LACHSFORELLENFILET": "trout",
    "ZQX LACHSFILETS": "salmon",
    "ZQX ALASKA SEELACHSFILET": "pollock",
    "ZQX PANGASIUSFILETS": "fish_fillet",
    "ZQX THUNFISCHFILETS IN OLIVENOEL": "tuna_can",
    "ZQX OLIVENOEL EXTRA VERGINE": "olive_oil",
    # Wine grapes and what they make
    "ZQX GRUENER VELTLINER 0,75L": "white_wine",
    "ZQX GRUENER VELTLINER SEKT": "sparkling_wine",
    "ZQX WELSCHRIESLING": "white_wine",
    "ZQX GELBER MUSKATELLER": "white_wine",
    "ZQX WIENER GEMISCHTER SATZ": "white_wine",
    "ZQX MERLOT": "red_wine",
    "ZQX BLAUFRAENKISCH": "red_wine",
    "ZQX BLAUFRAENKISCH ROSE": "rose_wine",
    "ZQX TRAUBENSAFT ST. LAURENT": "grape_juice",
    "ZQX TRAUBENSAFT ROT": "grape_juice",
    "ZQX SCHILCHER": "rose_wine",
    "ZQX MUSKATELLER FRIZZANTE": "sparkling_wine",
    "ZQX NEUBURGER LEBERKAESE": "leberkaese",
    "ZQX LAURENT CHAMPAGNE BRUT": "sparkling_wine",
    # Wine labels that name no grape: an appellation, a colour word, a classed growth
    "CHATEAU ZQX PAUILLAC 0,75L": "red_wine",
    "ZQX SAINT-EMILION GRAND CRU 0,75L": "red_wine",
    "ZQX ROSSO TOSCANA IGT 0,75L": "red_wine",
    "ZQX BIANCO TOSCANA IGT 0,75L": "white_wine",
    "ZQX BORDEAUX AOC 0,75L": "red_wine",
    "ZQX BORDEAUX BLANC 0,75L": "white_wine",
    "ZQX CUVEE ROT DAC 0,75L": "red_wine",
    "ZQX CUVEE WEISS DAC 0,75L": "white_wine",
    "ZQX BLANC DE ZQX PAUILLAC 0,75L": "white_wine",
    "ZQX TEMPRANILLO BLANCO RESERVA 0,75L": "white_wine",
    "ZQX ROSADO RIOJA 0,75L": "rose_wine",
    "ZQX PAPRIKA ROT": "bell_pepper",
    # Cheese, dairy and bakery
    "ZQX WEISSER WECKEN 500G": "bread",
    "ZQX KAISERSEMMEL": "rolls",
    "ZQX LINZERAUGEN": "biscuits",
    "ZQX LINZER KIPFERL": "biscuits",
    "ZQX BUTTERKIPFERL 2STK": "croissants",
    "ZQX LINZERSCHNITTE": "cake",
    "ZQX MARMORGUGELHUPF": "cake",
    "ZQX SPEKULATIUS": "biscuits",
    "ZQX TOPFENCREME ERDBEERE": "quark",
    "ZQX MAGERTOPFEN 250G": "quark",
    "ZQX TILSITER SCHEIBEN": "semi_hard_cheese",
    "ZQX RAHM-TILSITER": "semi_hard_cheese",
    "ZQX RAHM EMMENTALER": "emmental",
    "ZQX SCHLAGOBERS 250ML": "cream",
    "ZQX EDAMER": "semi_hard_cheese",
    "ZQX RACLETTEKAESE": "semi_hard_cheese",
    "ZQX TOASTKAESE": "cheese_sliced",
    "ZQX SCHMELZKAESE ECKEN": "cheese_sliced",
    "ZQX RAHM-CAMEMBERT": "camembert",
    "ZQX MISCHFETT": "margarine",
    # Gaps on the HOFER range
    "ZQX VERHACKERTES": "lard",
    "ZQX SPECKWUERFEL": "bacon",
    "ZQX ZUCKERREINKERL": "croissants",
    "ZQX HAMBURGER BROETCHEN 4STK": "burger_buns",
    "ZQX HALSPASTILLEN": "cough_drops",
    "ZQX BITTERLIMONADE": "tonic_water",
    "ZQX ZITRONENLIMONADE": "lemon_soda",
    "ZQX MAISHENDL UNTERKEULEN": "chicken_legs",
    # What a product is made from
    "ZQX FASCHIERTES GEMISCHT AUS RIND UND SCHWEIN": "minced_meat",
    "ZQX RINDFLEISCH GEKOCHT": "beef",
    "ZQX SEMMELBROESEL AUS KAISERSEMMELN": "breadcrumbs",
    # Found in review: the food a name describes, not its origin, cut or side
    "ZQX POLNISCHE GURKEN": "cucumber",
    "ZQX POLNISCHE AEPFEL": "apples",
    "ZQX STEAK AUS SCHWEINEFILET": "pork",
    "ZQX KNAECKEBROT MIT EMMENTALER": "crispbread",
    "ZQX BAGUETTE MIT GOUDA UEBERBACKEN": "baguette",
    "ZQX SAHNE MEERRETTICH": "horseradish",
    "ZQX PUTEN OBERKEULEN": "turkey_breast",
    "ZQX LACHS KARREE": "salmon",
    "ZQX BUTTER MILCH": "buttermilk",
    "ZQX SALZSTANGERL MIT SCHINKEN": "filled_roll",
    "ZQX NUSS-STRUDEL": "cake",
    "ZQX KAESEKNACKER": "sausages",
    "ZQX BUTTER 250G": "butter",
    "ZQX APFEL STRUDEL": "cake",
    "ZQX MOHN-STRUDEL": "cake",
    "ZQX GEZOGENER STRUDEL": None,
    "ZQX KARTOFFEL-KNOEDEL": "dumplings",
    "ZQX SPECK KNOEDEL": "dumplings",
    "ZQX MARILLEN KNOEDEL": "dumplings",
    "ZQX 8 TOPFEN  KNOEDEL 440G": "dumplings",
    "ZQX SPINAT KNOEDEL": "dumplings",
    "ZQX KNOEDEL BROT": "bread",
    "ZQX MOHN-STOLLEN": "cake",
    "ZQX REH-GULASCH": "game",
    "ZQX REHRAGOUT GESCHNITTEN": "game",
    "ZQX WILDSCHWEINSCHNITZEL": "game",
    "ZQX LAMMKEULE": "lamb",
    "ZQX OSTER-  LAMM 320G": "cake",
    "ZQX HIRSCHWURST": "sausages",
    "ZQX WILDLACHS": "salmon",
    "ZQX HIRSCH GOLD BIER": "beer",
    "ZQX REHRUECKEN": None,
    "LAMB.1KGZQXMISCH.": None,
    "ZQX CHILL & GAME KARTON": None,
}


# Invented till names at a German store, where the Austrian readings must not apply. The
# tuna names start with the word that brands.yaml reads as a product line.
# Names with no catalog food fall through to search, as on main.
GERMAN_NAMES: dict[str, str | None] = {
    "ZQX WECKEN": "rolls",
    "ZQX DINKELWECKEN": "rolls",
    "ZQX LAUGENWECKEN": "rolls",
    "THUNFISCHFILETS 250G": "fish_fillet",
    "THUNFISCHFILETS IN OLIVENOEL": "tuna_can",
    "ZQX EDELSTAHL NUSSKNACKER": None,
    "ZQX SPINATSTRUDEL": "spinach",
    "ZQX TRAUBENKERNOEL": "frying_oil",
    "ZQX MOHNSTRUDEL": "cake",
}


async def first_suggestions(
    db: AsyncSession, names: dict[str, str | None], store: str
) -> dict[str, str | None]:
    lines = [ReceiptLine(text=name, name=name, units=1) for name in names]
    receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), store)
    keys = {food.id: food.key for food in load_catalog().foods}
    return {
        row.name: keys[row.match.food_ids[0]] if isinstance(row.match, Suggested) else None
        for row in receipt.items
    }


@pytest.mark.parametrize(
    ("store", "printed", "food"),
    [
        ("aldi", "ZQX HAEHN.-BRUSTFIL.", "chicken_breast"),
        ("aldi", "VEGAN HÄHN. BRUSTFIL", "veggie_pieces"),
        ("aldi", "PUTEN BRUSTFIL", "turkey_breast"),
        ("aldi", "BRUSTFIL.", None),
        ("aldi", "SCHI / BACONW. 200G", "bacon"),
        ("aldi", "KNOBLAUCH BAGUETT", "baguette"),
        ("aldi", "SCHLAGSAH. BIO", "cream"),
        ("aldi", "SCHLAGSAHNEERSATZ", None),
        ("aldi", "SPEISEQU. MAGER", "quark"),
        ("hofer", "GRANA P. 200 G", "parmesan"),
        ("hofer", "NATURJOG. 500 G", "yogurt"),
        ("lidl", "ZARTBITTER TAFELSCHOKO", "chocolate"),
        ("lidl", "TAFELSCHOKOCREME", "chocolate_spread"),
        ("rewe", "PROTEINPUDD. KARAMELL", "protein_pudding"),
        ("rewe", "PROTEINPUDDPULVER", None),
        ("rewe", "HA. BRUSTFILET 500G", "chicken_breast"),
        ("nahkauf", "HA-BRUSTFIL. BIO", "chicken_breast"),
        ("rewe", "CLASSIC PAPRIKA", "crisps"),
        ("nahkauf", "CLASSIC PAPRIKA", "crisps"),
        ("nahkauf", "ESPR.COLOMBIA", "espresso"),
        ("rewe", "ESPR. INTENSO", "espresso"),
        ("lidl", "HA-BRUSTFILET", None),
        ("lidl", "GRANA P GER", None),
        ("kaufland", "BIO CHAMPIG. 250G", "mushrooms"),
        ("kaufland", "KLC CHAMPIGN. DOSE", "canned_mushrooms"),
        ("kaufland", "CHAMPIG. CREMESUPPE", "soup"),
        ("kaufland", "GRÜNL.SCHEIBEN", "cheese_sliced"),
        ("kaufland", "GRUENL LEICHT SCHEIB.", "cheese_sliced"),
        ("kaufland", "KPUR.H.BRUSTFILET", "chicken_breast"),
        ("kaufland", "KPUR H. BRUSTFIL.", "chicken_breast"),
        ("kaufland", "KPUR.PUTENBRUSTFILET", "turkey_breast"),
        ("kaufland", "CLEMEN/MANDARIN", "mandarins"),
        ("kaufland", "CLEMENT. / MAND.", "mandarins"),
        ("kaufland", "ERAS.LINSENTOPF", "canned_stew"),
        ("kaufland", "ERAS. ERBSENTOPF M.W.", "canned_stew"),
        ("kaufland", "OETK.VITAL.KNUS.SCHOKO", "muesli"),
        ("edeka", "OETK.V.KNUSP.", "muesli"),
        ("edeka", "GUTF.ROAST CHICKEN", "chicken_slices"),
        ("edeka", "GUTF.ROAST TURKEY", "turkey_slices"),
        ("edeka", "GUTF.HAEHN.BRUST", "chicken_slices"),
        ("edeka", "KERRYG.BURG.CHED.", "cheddar"),
        ("edeka", "KERRYG.BUTTER", "butter"),
        ("edeka", "EHRM.H.PROT.PUD.", "protein_pudding"),
        ("edeka", "EHRM.PROT.PUDD.VAN", "protein_pudding"),
        ("edeka", "EHRM.H.PROT.JOGH.", "protein_yogurt"),
    ],
)
def test_till_abbreviations_match_before_fuzzy_search(
    store: str, printed: str, food: str | None
) -> None:
    match = receipt_match(printed, store)
    assert match is not None
    assert match.preferred == (built_in_food_id(food) if food else None)


async def test_austrian_till_names_suggest_their_food(db: AsyncSession) -> None:
    assert await first_suggestions(db, AUSTRIAN_NAMES, "spar") == AUSTRIAN_NAMES


async def test_german_till_names_keep_their_food(db: AsyncSession) -> None:
    assert await first_suggestions(db, GERMAN_NAMES, "rewe") == GERMAN_NAMES


async def test_a_saint_cheese_finds_no_bordeaux_village(db: AsyncSession) -> None:
    # Saint-Julien and Saint-Émilion name red wines, but only beside a wine label: search on a
    # cheese that starts with Saint must not reach them.
    names: dict[str, str | None] = {"SAINT ZQXUR": None, "SAINT ZQXBRAY": None}
    assert await first_suggestions(db, names, "spar") == names


@pytest.mark.parametrize(
    ("store", "food"),
    [("billa", "bread"), ("spar", "bread"), ("hofer", "bread"), ("aldi", "rolls")],
)
async def test_a_wecken_is_a_loaf_in_austria_even_on_aldis_till(
    db: AsyncSession, store: str, food: str
) -> None:
    # HOFER prints Aldi's till names, but its Wecken is Austrian.
    names: dict[str, str | None] = {"ZQX WECKEN": food}
    assert await first_suggestions(db, names, store) == names


async def test_a_curry_after_what_fills_it_is_a_ready_meal(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "ZQX MANGO CHICKEN CURRY": "ready_meal",
        "ZQX KICHERERBSEN CURRY": "ready_meal",
        "ZQX GRUENES CURRY MIT REIS": "ready_meal",
        # Curry seasons rice, tuna, a soup or a spread, and alone it is the spice.
        "ZQX EXPRESS REIS SPICY CURRY": "rice",
        "ZQX THUNFISCH RED CURRY": "tuna_can",
        "ZQX SUPPE YELLOW CURRY": "soup",
        "ZQX BROTAUFSTRICH LINSEN CURRY": "veggie_spread",
        "ZQX CURRY KETCHUP": "ketchup",
        "ZQX CURRY": "curry_powder",
    }
    assert await first_suggestions(db, names, "spar") == names


async def test_a_plant_word_makes_a_lone_sausage_its_plant_version(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "ZQX VEGANE BRATWURST": "veggie_sausage",
        "ZQX VEGANE CURRYWURST": "veggie_sausage",
        "ZQX BRATWURST": "bratwurst",
        "ZQX VEGANE BUTTER": "butter",
    }
    assert await first_suggestions(db, names, "spar") == names


async def test_a_meat_free_schnitzel_or_nugget_is_its_plant_food(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "ZQX VEGETARISCHES SCHNITZEL": "veggie_schnitzel",
        "ZQX VEGANE NUGGETS": "veggie_schnitzel",
        "ZQX VEGANE CHICKEN NUGGETS": "veggie_schnitzel",
        "ZQX NUGGETS CHICKEN-STYLE VEGAN": "veggie_schnitzel",
        "ZQX HÄHNCHENNUGGETS VEGAN": "veggie_schnitzel",
        "ZQX TOFU NUGGETS": "veggie_schnitzel",
        "ZQX VEGANES CORDON BLEU": "veggie_schnitzel",
        "ZQX VEGANES KRÄUTER MEDAILLON": "veggie_schnitzel",
        "ZQX VEGANE MEDAILLONS": "veggie_schnitzel",
        "ZQX VEGANE FILET STUECKCHEN": "veggie_pieces",
        "ZQX PLANTED KEBAB": "veggie_pieces",
        "ZQX VEGANE FRIKADELLEN": "veggie_burger",
        "ZQX VEGANER CHICKEN BURGER": "veggie_burger",
        # Meat stays meat, and finds no plant food by its shape.
        "ZQX SCHNITZEL": "pork",
        "ZQX CHICKEN NUGGETS": "chicken_nuggets",
        "ZQX CHICKEN-NUGGETS MIT DIP": "chicken_nuggets",
        "ZQX CHICKEN NUGGETS PAPRIKA": "chicken_nuggets",
        "ZQX HÄHNCHENNUGGETS": "chicken_nuggets",
        "ZQX CHICKEN BREAST": "chicken_breast",
        "ZQX CHICKEN WINGS": "chicken_legs",
        "ZQX NUGGETS": None,
        "ZQX FISCH NUGGETS": None,
        "ZQX SCHWEINE CORDON BLEU": None,
        "ZQX PUTEN MEDAILLON": "turkey_breast",
        "ZQX HUEHNER GESCHNETZELTES": "chicken_breast",
    }
    assert await first_suggestions(db, names, "spar") == names


async def test_an_animal_named_as_a_style_is_its_plant_food(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        # Brackets, hyphen and word order as a till, a PDF or a model prints them.
        "ZQX Filet (Hähnchen-Art) 180g": "veggie_schnitzel",
        "ZQX Filet Hähnchen-Art": "veggie_schnitzel",
        "Hähnchen-Art Filet": "veggie_schnitzel",
        "ZQX FILET HAEHNCHENART": "veggie_schnitzel",
        "Filet nach Hähnchen Art": "veggie_schnitzel",
        "ZQX Streifen (Hähnchen-Art)": "veggie_pieces",
        "Geschnetzeltes nach Huhn Art": "veggie_pieces",
        "ZQX Medaillon (Rind-Art)": "veggie_schnitzel",
        "ZQX Hack Rind-Art": "veggie_mince",
        "ZQX Burger Rind-Art": "veggie_burger",
        "ZQX Aufschnitt Schinken-Art": "veggie_slices",
        "ZQX Chicken Style Nuggets": "veggie_schnitzel",
        "ZQX Filet (Lachs-Art)": "plant_fish",
        "ZQX Filet nach Lachsart": "plant_fish",
        "ZQX Filet Fisch-Art": "plant_fish",
        "ZQX Thunfisch-Art": "plant_fish",
        # A place, a cook or a real animal beside the style keeps meat and fish what they are.
        "ZQX Schnitzel nach Wiener Art": "pork",
        "ZQX Hähnchenbrust nach Thai Art": "chicken_breast",
        "ZQX Putenbrust Schinken-Art": "turkey_breast",
        "ZQX Lachs nach Hausfrauen Art": "salmon",
        "ZQX Hering nach Hausfrauenart": "herring",
        "ZQX Rostbratwurst nach Thüringer Art": "bratwurst",
        "ZQX Hähnchengyros nach griechischer Art": "chicken_breast",
        "ZQX Gyros nach griechischer Art": "pork",
        "ZQX Hähnchenfilet Streifen": "chicken_breast",
        "ZQX Lachsschinken": "ham",
        "ZQX Fischstäbchen": "fish_fingers",
        "ZQX Geflügelaufschnitt Schinken-Art": "chicken_slices",
        "ZQX Forelle nach Lachs Art": "trout",
        "ZQX Hähnchen Gyros": "chicken_breast",
        "ZQX Geflügel Gyros": "fresh_meat",
        "ZQX Gyros Gewürz": "seasoning_mix",
        "ZQX Wrap Gyros": None,
        # "Geflügel" beside a bird or a cut does not hide it.
        "ZQX Feinstes Geflügel Brustgeschnetzeltes": "chicken_breast",
        "ZQX Feinstes Geflügel Putenfilet": "turkey_breast",
        "ZQX Fisch Gyros": None,
        "ZQX Fish Gyros": None,
        "ZQX Marinade für Gyros": None,
        "ZQX Marinade für Hähnchengyros": None,
        "ZQX Marinade für Hähnchenfilet": None,
        # A real fish beside a fish style stays fish, and a dish or spread in a fish style stays
        # that dish or spread.
        "ZQX Surimi Sticks Krabben-Art": "surimi",
        "ZQX Crab Sticks Shrimp Style": "surimi",
        "ZQX Alaska Pollock Lachs-Art": "pollock",
        "ZQX Sandwich Lachs-Art": "sandwich",
        "ZQX Veganer Brotaufstrich Thunfisch-Art": "veggie_spread",
        # Soy that seasons and a vegetarian rennet make nothing plant-based.
        "ZQX Lachs mit Soja Sauce": "salmon",
        "ZQX Lachsfilet Soja Ingwer Marinade": "salmon",
        "ZQX Soja Geschnetzeltes in Sauce": "veggie_pieces",
        "ZQX Soja-Schnitzel BBQ-Marinade": "veggie_schnitzel",
        "ZQX Soja-Steak BBQ-Marinade": "veggie_schnitzel",
        "ZQX Soja-Hack BBQ-Marinade": "veggie_mince",
        "ZQX Soja-Hähnchenstreifen BBQ-Marinade": "veggie_pieces",
        # What comes with real fish may be vegan, and a marinade it lies in is not for it.
        "ZQX Fischstäbchen mit veganer Remoulade": "fish_fingers",
        "ZQX Thunfisch mit Soja Dip": "tuna_can",
        "ZQX Räucherlachs mit Dill (vegan)": "plant_fish",
        "ZQX Fleischsalat mit veganer Mayonnaise 200 g": "meat_salad",
        "ZQX Thunfisch mit Soja-Sesam-Kruste": "tuna_can",
        "ZQX Fischstäbchen mit veganer Panade": "fish_fingers",
        "ZQX Nuggets mit Soja": "veggie_schnitzel",
        "ZQX Schnitzel mit Soja - ohne Fleisch": "veggie_schnitzel",
        "ZQX Schnitzel mit Soja und Dip - ohne Fleisch": "veggie_schnitzel",
        "ZQX Bratwurst mit Tofu statt Fleisch": "veggie_sausage",
        "ZQX Lachsfilet in Marinade für den Grill": "salmon",
        "ZQX Schinkenspeck nach Bacon-Art": "bacon",
        "ZQX Gemüse-Gyros": "frozen_vegetables",
        "ZQX Gouda vegetarisches Lab": "gouda",
        "ZQX Joghurt vegetarisch": "yogurt",
    }
    assert await first_suggestions(db, names, "other") == names


async def test_a_plant_based_brand_names_its_food_by_cut_or_shape(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "Vemondo Kräuter Medaillon 160g": "veggie_schnitzel",
        "Vemondo Filet Hähnchen-Art": "veggie_schnitzel",
        "My Vay Hähnchenstreifen": "veggie_pieces",
        "LikeMeat Streifen": "veggie_pieces",
        "Vivera Shawarma": "veggie_pieces",
        "Billie Green Schinken": "veggie_slices",
        "Garden Gourmet Filetstreifen 160g": "veggie_pieces",
        "Veganz Lachs-Art": "plant_fish",
        "Iglo Green Cuisine Fischstäbchen": "plant_fish",
        "Vemondo Joghurt": "plant_yogurt",
        "Vemondo Putenbrust": "veggie_pieces",
        "Vemondo Rindersteak": "veggie_pieces",
        "Vemondo Backfisch": "plant_fish",
        "Vemondo Veganer Fleischsalat": "veggie_spread",
        # A title the brand's own rules do not read is still read like any other.
        "Billie Green Vegane Baguette Salami": "veggie_sausage",
        "Vemondo Fischstäbche": None,
        "Vivera Lach": None,
        # A plant-based maker's sauce is a sauce, not its cheese.
        "bedda Sauce ZQX 150g": "sauce",
        "bedda Bearnaise": "sauce",
        "bedda Mayonnaise": "mayonnaise",
        "bedda Scheiben Classic": "plant_cheese",
        # The same cuts from no plant-based maker stay meat.
        "ZQX Hähnchenstreifen": "chicken_breast",
        "ZQX Schweinemedaillons": "pork",
    }
    assert await first_suggestions(db, names, "other") == names


async def test_edamame_and_soybeans_are_edamame_unless_another_word_names_the_product(
    db: AsyncSession,
) -> None:
    names: dict[str, str | None] = {
        "ZQX EDAMAME": "edamame",
        "ZQX EDAMAME SOJABOHNEN": "edamame",
        "ZQX SOJABOHNE 1KG": "edamame",
        "ZQX GRUENE BOHNEN": "green_beans",
        # Tempeh made of soybeans or chickpeas is tempeh, and a seed mix with them is seeds.
        "ZQX TEMPEH SOJABOHNE TERIYAKI": "tempeh",
        "ZQX TEMPEH KICHERERBSEN": "tempeh",
        "ZQX KERNEMIX MIT SOJABOHNEN": "seeds",
    }
    assert await first_suggestions(db, names, "spar") == names


async def test_halva_deli_salads_and_pasta_curls_name_their_food(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        # Tahini halva is the sweet, and a salad with tahini is the salad.
        "ZQX TAHIN HELVA PISTAZIE": "halva",
        "ZQX HALVA": "halva",
        "ZQX TAHIN": "tahini",
        "ZQX LINSENSALAT MIT TAHIN": "deli_salad",
        "ZQX KICHERERBSENSALAT": "deli_salad",
        "ZQX NUDELSALAT": "deli_salad",
        "ZQX KICHERERBSEN": "chickpeas",
        # Endive is a lettuce, no deli salad.
        "ZQX ENDIVIENSALAT": "endive",
        "ZQX SALAT-MISCHUNG CHICOREE, ENDIVIE": "mixed_salad",
        # Löckchen are pasta curls, Butterlöckchen curls of butter.
        "ZQX DINKEL LOECKCHEN": "pasta",
        "ZQX GOLDLOECKCHEN": "pasta",
        "ZQX BUTTERLOECKCHEN": "butter",
    }
    assert await first_suggestions(db, names, "spar") == names


async def test_a_branded_flavour_finds_no_dish_named_after_it(db: AsyncSession) -> None:
    # Strudel, Knödel and Krapfen name their filling. A branded flavour is not that dish.
    flavours: dict[str, str | None] = {"SMIRNOFF APFEL": None, "SMIRNOFF MARILLEN": None}
    assert await first_suggestions(db, flavours, "spar") == flavours


@pytest.mark.parametrize("name", ["HAUSH.PLÄTZCHEN-PRESSE", "KNOBLAUCHPRESSE"])
async def test_a_kitchen_press_suggests_no_food(db: AsyncSession, name: str) -> None:
    assert not isinstance(await _match_line(db, name), Suggested)


async def test_baby_brand_food_without_a_known_product_word_suggests_baby_food(
    db: AsyncSession,
) -> None:
    match = await _match_line(db, "HIPP STERNCHENNUDELN")
    assert isinstance(match, Unknown)
    assert match.suggested_category == "baby_food"


async def test_a_shot_glass_is_not_a_baby_jar(db: AsyncSession) -> None:
    assert await _match_line(db, "SCHNAPSGLÄSCHEN 6ER") == Unknown(product=None)


async def _match_line(db: AsyncSession, name: str) -> Resolution | NotFood:
    receipt = ParsedReceipt([ReceiptLine(text=name, name=name, units=1)])
    return (await match_receipt(db, UUID(int=0), receipt, "other")).items[0].match


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("S-Budget Pfeffer schwarz gemahlen", "black_pepper"),
        ("S-Budget Erdbeeren", "strawberries"),
        ("SPAR High Protein Drink Himbeere", "protein_drink"),
        ("SPAR High Protein Dessert Vanille", "protein_pudding"),
        ("Tann Bauchspeck geschnitten", "bacon"),
        ("Tann Leberkäse", "leberkaese"),
    ],
)
async def test_spar_labels_suggest_the_product(db: AsyncSession, name: str, key: str) -> None:
    match = await _match_line(db, name)
    assert isinstance(match, Suggested), match
    assert match.food_ids[0] == built_in_food_id(key)


@pytest.mark.parametrize(
    ("name", "flavour"),
    [("S-Budget Eiscreme Erdbeere", "strawberries"), ("Tann Bratwurst Chili", "chili")],
)
async def test_a_spar_label_flavour_is_not_the_product(
    db: AsyncSession, name: str, flavour: str
) -> None:
    match = await _match_line(db, name)
    assert not isinstance(match, Suggested) or built_in_food_id(flavour) not in match.food_ids[:1]


async def test_receipt_matching_preserves_brand_identity_and_specific_foods(
    db: AsyncSession,
) -> None:
    names = [
        "Coca-Cola Zero",
        "Pepsi Max",
        "Bizzl Orange",
        "Vivil Classic",
        "Ricola Kräuter",
        "Tic Tac",
        "Fisherman's Friend",
        "Snickers",
        "Twix",
        "Duplo",
        "Ostmann Sumach",
        "Pizzagewürz",
        "Flying Goose Sriracha",
        "Alpro Mandeldrink",
    ]
    lines = [ReceiptLine(text=name, name=name, units=1) for name in names]
    receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), "other")

    keys = {food.id: food.key for food in load_catalog().foods}
    by_name = {row.name: row.match for row in receipt.items}

    for item_name, expected_key in [
        ("Coca-Cola Zero", "coca_cola"),
        ("Pepsi Max", "pepsi"),
        ("Bizzl Orange", "bizzl"),
        ("Flying Goose Sriracha", "hot_sauce"),
        ("Alpro Mandeldrink", "almond_milk"),
        ("Pizzagewürz", "seasoning_mix"),
        ("Ricola Kräuter", "cough_drops"),
        ("Tic Tac", "mints"),
        ("Fisherman's Friend", "mints"),
        ("Snickers", "chocolate_bar"),
        ("Twix", "chocolate_bar"),
        ("Duplo", "chocolate_bar"),
        ("Ostmann Sumach", "sumac"),
    ]:
        match = by_name[item_name]
        assert isinstance(match, Suggested), (item_name, match)
        assert keys[match.food_ids[0]] == expected_key

    for item_name, cat, sug_name, sug_var in [
        ("Vivil Classic", "sweets", "VIVIL", "Classic"),
    ]:
        assert by_name[item_name] == Unknown(
            product=None,
            suggested_category=cat,
            suggested_name=sug_name,
            suggested_variant=sug_var,
        )


async def test_brand_and_pack_on_an_aldi_receipt(db: AsyncSession) -> None:
    receipt = parse_aldi(
        "ALDI SÜD\n"
        "755937 Winter-Access.,3er  9,99 B\n"
        "755119 Kinder Haaracce  4,99 B\n"
        "321892 Kinder Weihn. 110g  2,99 A\n"
        "784286 Milka Multipack  3,99 A\n"
        "286613 Kinder Bueno 6+2  3,29 A\n"
        "Summe  25,25"
    )
    result = await match_receipt(db, UUID(int=0), receipt, "aldi")
    keys = {food.id: food.key for food in load_catalog().foods}
    assert [
        keys[row.match.food_ids[0]] if isinstance(row.match, Suggested) else None
        for row in result.items
    ] == [None, None, "chocolate", "chocolate", "chocolate"]


async def test_kaufland_abbreviations_keep_the_product_context(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "MÜ.DOPPEL-DECKER": "pudding",
        "MUE.DOPPELDECK.VAN": "pudding",
        "KLC.CHICK.NUGG": "chicken_nuggets",
        "KLC CHICKEN NUGG": "chicken_nuggets",
        "KLC VEGAN CHICK.NUGG": "veggie_schnitzel",
        "KLC CHICKEN BRUST": "chicken_breast",
    }
    assert await first_suggestions(db, names, "kaufland") == names
    cheese = "KLC CHILI CHEESE NUGG"
    assert (await first_suggestions(db, {cheese: None}, "kaufland"))[cheese] != "chicken_nuggets"


async def test_rewe_abbreviations_and_confusing_neighbours(db: AsyncSession) -> None:
    rewe_names: dict[str, str | None] = {
        "SCHUESSEL SET": None,
        "BACONWUERFEL": "bacon",
        "HAEHNCHENBR GEBR": "chicken_breast",
        "WEINBLAETTER M.": "mixed_antipasti",
        "SCHAFKAESEWUERFE": "feta",
        "SOCKEYE WILDLACH": "smoked_salmon",
        "ISL.RAEUCHERLA": "smoked_salmon",
        "ROTEBETE WUERFEL": "beetroot",
        "ROTEBETE SAFT": "beetroot_juice",
        "KART. FESTK.": "potatoes",
        "KART. VORW. FESTK.": "potatoes",
        "KART. MEHLIGK.": "potatoes",
        "SALTED CARAMEL": "ice_cream",
        "BOURBON VANILLE": "ice_cream",
        "TRIPLE CHOC": "ice_cream",
        "SCHOKOLADE SALTED CARAMEL": "chocolate",
        "EIS WUNDER": "dessert_sauce",
        "SAUCE SCHOKOLADE": "dessert_sauce",
        "SAUCE HOLLANDAISE": "sauce",
        "MANDEL ERDN.MIX": "trail_mix",
        "PASTA CHICK SAL": "ready_meal",
        "PASTA CHICKEN SALSA": "ready_meal",
        "CAESARSALAT": "mixed_salad",
        "Treets ChoViva Peanuts vegan 200g": "chocolate",
        "Treets Erdnussbutter": "peanut_butter",
        "Ültje Erdnüsse geröstet": "peanuts",
        "Alpro Skyr-Alternative Ohne Zucker vegan 400g": "plant_yogurt",
        "Arla Skyr Natur": "skyr",
        "Kinkartz Domino Star Zartbitter 250g": "chocolate",
        "Kinkartz Spekulatius": "biscuits",
        "REWE Bio pflanzlich Eiersatz 15g": "egg_replacer",
        "REWE Bio Eier": "eggs",
        "REWE Bio Sauerkirschen 195g": "canned_cherries",
        "ja! Schattenmorellen entsteint 350g": "canned_cherries",
        "Schattenmorellen 680g": "canned_cherries",
        "Kirschen im Glas": "canned_cherries",
        "Süßkirschen im Glas": "canned_cherries",
        "KIRSCHEN KG": "cherries",
        "Kirschen": "cherries",
        "Süßkirschen 500g": "cherries",
    }
    assert await first_suggestions(db, rewe_names, "rewe") == rewe_names
    assert await first_suggestions(db, {"WILDLACH": "salmon"}, "edeka") == {"WILDLACH": "salmon"}


async def test_edeka_till_abbreviations_and_confusing_neighbours(db: AsyncSession) -> None:
    edeka_names: dict[str, str | None] = {
        "ZQX LFR H-MI 3,5%": "uht_milk",
        "ZQX BECHERGL DUNKEL": "chocolate",
        "ZQX VANI11.ZUCKER": "vanilla_sugar",
        "ZQX VANILL.ZUCKER": "vanilla_sugar",
        "ZQX FEINER ZUCKER": "sugar",
        "ZQX KATZENMILCH 200ML": "cat_treats",
        "ZQX KATZANMILCH": "cat_treats",
        "ZQX VOLLMILCH": "milk",
        "MEGGLE FEIN.B 250G": "butter",
        "MEGGLE BAGUETTE": "baguette",
        "HEINZ SPICY CHICK.": "sauce",
        "HEINZ BAKED BEANZ": "baked_beans",
        "SHEBA RAGOUT": "cat_wet_food",
        # Herzstücke pet food, cut anywhere after its line's first letter, beside the own
        # label's food for people that starts alike.
        "HERZ.FEINES RA": "cat_wet_food",
        "HERZ FEINES RAGOUT 100G": "cat_wet_food",
        "HERZ.KNUSPERKISSEN LACHS": "cat_treats",
        "HERZ.KNUSPER MUESLI": "muesli",
        "ZQX KATZENSNACK KNUSPERKISSEN": "cat_treats",
        "ZQX HUNDESNACK KNOCHEN": "dog_treats",
        # Gut & Günstig's salad herbs are dried herbs, Dittmann's peppers sit in jars.
        "G&G SALATKRAEUTER 25G": "seasoning_mix",
        "ZQX SALATKROENUNG": "salad_dressing_mix",
        "DITTM.PAPRIKA ROT 320G": "mixed_antipasti",
        "DITTMANN OLIVEN GRUEN": "olives",
        "ZQX PAPRIKA ROT": "bell_pepper",
        "HITCHCOCK SAFT 0,5L": "lemon_juice",
        "HITCH.SAFT": "lemon_juice",
        "ZQX BITTERM.AROMA": "baking_aroma",
        "ZQX RUM-AROMA": "baking_aroma",
    }
    assert await first_suggestions(db, edeka_names, "edeka") == edeka_names


async def test_dm_glued_protein_bar_abbreviations(db: AsyncSession) -> None:
    dm_names: dict[str, str | None] = {
        "ZQX 24% PROTRGLS": "protein_bar",
        "ZQX PROTRGL": "protein_bar",
        "ZQX DEOSPRAY EXTRA DRY": None,
    }
    assert await first_suggestions(db, dm_names, "dm") == dm_names


async def test_nahkauf_till_abbreviations(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "HA-BRUSTFILET": "chicken_breast",
        "HA-BRUSTTLET": "chicken_breast",
        "HA-BRUST-TLET": "chicken_breast",
        "PUTENBRUSTFILET": "turkey_breast",
        "CLASSIC PAPRIKA": "crisps",
        "ESPR.COLOMBIA": "espresso",
        "ESPR. INTENSO": "espresso",
        "PAPRIKA ROT": "bell_pepper",
        "ZQX ESPRIT": None,
        "ZQX ZESPRI KIWI": "kiwi",
        "K-CLASSIC PAPRIKA SALAMI": "salami",
    }
    assert await first_suggestions(db, names, "nahkauf") == names


async def test_wholesale_abbreviations_and_confusing_neighbours(db: AsyncSession) -> None:
    names: dict[str, str | None] = {
        "MEI.MINI WINI WSTK.190G": "sausages",
        "MEI.W.WUERST.SL.6=250G": "sausages",
        "MEI.MILCH 1L": "milk",
        "ZQX BRATWUERST. 300G": "bratwurst",
        "GERAMONT MINI 3X50G": "camembert",
        "GERAMONT SCHEIBEN 150G": "cheese_sliced",
        "GERAMONT FRISCHKAESE 150G": "cream_cheese",
        "AOS.STICKADO BRIE 70G": "salami",
        "ZQX BRIE 200G": "camembert",
        "TEIGTA.PIE BREAKFAST TK BH220G": "ready_meal",
        "ZQX TEIGTASCHEN GEMUESE": "ready_meal",
        "ZQX TEIGTASCHERL": "ravioli",
        "TK TASCHE GROSS": None,
        "MEHRWEGTASCHE": None,
        "DUBAI STYLE RIEGEL WEISS LI.40G": "chocolate_bar",
        "ZQX DUBAI HAFER RIEGEL": "cereal_bars",
        "ZQX DUBAI PROTEIN RIEGEL": "protein_bar",
        "LAUGEN-KAESE-STANGE": "pretzels",
        "LAUGEN-KAESE-SCHINKEN STANGE": "filled_roll",
        "500G MC BUTTERK.SCHB45%10X10CM": "cheese_sliced",
        "150G PONNATH SCHINKENPLATTE": "ham",
        "ZQX KAESEPLATTE 200G": "semi_hard_cheese",
        "2,5KG MC MEXICO MIX": "frozen_vegetables",
        "BONDUELLE GOLDMAIS MEXIKO MIX": "corn_can",
    }
    assert await first_suggestions(db, names, "other") == names


@pytest.mark.parametrize(
    ("store", "printed", "wrong_food"),
    [
        ("edeka", "KPUR.H.BRUSTFILET", "chicken_breast"),
        ("kaufland", "GUTF.ROAST TURKEY", "turkey_slices"),
        ("kaufland", "KPUR.P.BRUSTFILET", "chicken_breast"),
        ("edeka", "OETK.VAN.PUDD.", "muesli"),
        ("edeka", "SALTED CARAMEL", "ice_cream"),
        ("edeka", "BOURBON VANILLE", "ice_cream"),
        ("edeka", "TRIPLE CHOC", "ice_cream"),
        ("rewe", "SCHOKOLADE SALTED CARAMEL", "ice_cream"),
        ("rewe", "MA.GAT KART.CREME", "potatoes"),
        ("edeka", "SOCKEYE WILDLACH", "smoked_salmon"),
        ("rewe", "SAUCE HOLLANDAISE", "dessert_sauce"),
        ("rewe", "PASTA CHICKEN SALAT", "ready_meal"),
        ("edeka", "PASTA CHICK SAL", "ready_meal"),
        ("edeka", "CLASSIC PAPRIKA", "crisps"),
        ("other", "ZQX BUTTERK. ZARTBITTER", "cheese_sliced"),
        ("other", "ZQX BUTTERK. 200G", "cheese_sliced"),
        ("other", "MEI.MILCH 1L", "sausages"),
        ("other", "ZQX MEXICO MIX GEWUERZ", "frozen_vegetables"),
    ],
)
def test_short_forms_need_the_right_till_and_product(
    store: str, printed: str, wrong_food: str
) -> None:
    match = receipt_match(printed, store)
    assert not match or match.preferred != built_in_food_id(wrong_food)
