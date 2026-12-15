import json
from collections.abc import AsyncIterator
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.barcodes.routes import Resolution, Suggested, Unknown
from speis.config import Settings
from speis.foods.catalog import built_in_food_id, load_catalog
from speis.receipts.aldi import parse_aldi
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.routes import NotFood, match_receipt

RECEIPTS = Path(__file__).parent / "receipts"
CORPUS = RECEIPTS / "corpus"
LABELS = RECEIPTS / "labels.tsv"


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
    lines = LABELS.read_text().splitlines()
    result = dict(line.split("\t") for line in lines)
    assert len(result) == len(lines), "Duplicate receipt label"
    keys = {food.key for food in load_catalog().foods}
    for name, label in result.items():
        assert label == "none" or set(label.split("|")) <= keys, (name, label)
    return result


@pytest.mark.parametrize("slug", sorted(p.name for p in CORPUS.iterdir() if p.is_dir()))
async def test_every_receipt_item_matches(
    slug: str, db: AsyncSession, labels: dict[str, str]
) -> None:
    """Replay the rows checked by test_corpus with the real store and no household links."""
    data = json.loads((CORPUS / slug / "expected.json").read_text())
    lines = [ReceiptLine(**row) for row in data["rows"]]
    store = slug.split("-", 1)[0]
    receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), store)
    keys = {food.id: food.key for food in load_catalog().foods}
    errors = []
    assert lines and len(receipt.items) == len(lines)
    for row in receipt.items:
        expected = labels.get(row.name)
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
        ("MUFFINS BACKMISCHUNG", "baking_mix"),
        ("VOLLKORNBROT BACKMISCHUNG", "baking_mix"),
        ("DINKELBROT BACKMISCHUNG", "baking_mix"),
        ("BACKMISCHUNG SCHOKOKUCHEN", "baking_mix"),
        ("KARTOFFELSALAT MIT SPECK", "potato_salad"),
        ("FLEISCHSALAT MIT GURKEN", "meat_salad"),
        ("MAGGI FIX GULASCH", "meal_mix"),
        ("FIX FUER HAEHNCHEN CURRY", "meal_mix"),
        ("KUEHNE ROTKOHL FIX & FERTIG", "red_cabbage"),
        ("APPEL HERINGSFILET", "canned_herring"),
        ("HIPP ABENDBREI", "baby_jar"),
        ("HIPP MILCHBREI", "baby_porridge"),
        ("HIPP QUETSCHIE", "fruit_pouch"),
        ("APTAMIL PRE", "infant_formula"),
        ("APTAMIL TRINKFERTIG", "bottled_formula"),
        ("APTAMIL PRE 4X200ML", "bottled_formula"),
        ("BEBIVITA FOLGEMILCH", "infant_formula"),
    ],
)
async def test_receipt_names_suggest_the_newer_catalog_foods(
    db: AsyncSession, name: str, key: str
) -> None:
    match = await _match_line(db, name)
    assert isinstance(match, Suggested)
    assert match.food_ids[0] == built_in_food_id(key)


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


async def test_receipt_matching_preserves_brand_identity_and_specific_foods(
    db: AsyncSession,
) -> None:
    names = [
        "Coca-Cola Zero",
        "Pepsi Max",
        "Bizzl Orange",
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
    ]:
        match = by_name[item_name]
        assert isinstance(match, Suggested), (item_name, match)
        assert keys[match.food_ids[0]] == expected_key

    for item_name, cat, sug_name, sug_var in [
        ("Ricola Kräuter", "sweets", "Ricola", "Kräuter"),
        ("Tic Tac", "sweets", "Tic Tac", None),
        ("Fisherman's Friend", "sweets", "Fisherman's Friend", None),
        ("Snickers", "sweets", "Snickers", None),
        ("Twix", "sweets", "Twix", None),
        ("Duplo", "sweets", "Duplo", None),
        ("Ostmann Sumach", "spices", "Sumach", None),
        ("Pizzagewürz", "spices", "Pizzagewürz", None),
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
