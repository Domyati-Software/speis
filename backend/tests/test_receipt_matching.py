from pathlib import Path
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.barcodes.routes import Suggested, Unknown
from speis.config import Settings
from speis.foods.catalog import load_catalog
from speis.receipts.aldi import parse_aldi
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.routes import match_receipt

LABELS = Path(__file__).parent / "receipts" / "labels.tsv"


async def test_first_suggestion_on_labelled_receipt_names(settings: Settings) -> None:
    labels = dict(line.split("\t") for line in LABELS.read_text().splitlines())
    lines = [ReceiptLine(text=name, name=name, units=1) for name in labels]
    engine = create_async_engine(settings.database_url)
    try:
        async with AsyncSession(engine) as db:
            receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), "other")
    finally:
        await engine.dispose()

    keys = {food.id: food.key for food in load_catalog().foods}
    by_name = {row.name: row.match for row in receipt.items}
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
    assert by_name["BIZZL ORANGE"] == Unknown(
        product=None,
        suggested_category="drinks",
        suggested_name="Bizzl",
        suggested_variant="ORANGE",
    )
    assert by_name["DEIT TROP.FRÜCHTE"] == Unknown(
        product=None,
        suggested_category="drinks",
        suggested_name="Deit",
        suggested_variant="TROP.FRÜCHTE",
    )
    foods = {name: label.split("|") for name, label in labels.items() if label not in {"?", "none"}}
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
    assert correct >= 250
    assert nonfood_errors == 0


async def test_receipt_matching_preserves_brand_identity_and_specific_foods(
    settings: Settings,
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
    engine = create_async_engine(settings.database_url)
    try:
        async with AsyncSession(engine) as db:
            receipt = await match_receipt(db, UUID(int=0), ParsedReceipt(lines), "other")
    finally:
        await engine.dispose()

    keys = {food.id: food.key for food in load_catalog().foods}
    by_name = {row.name: row.match for row in receipt.items}

    for item_name, expected_key in [
        ("Coca-Cola Zero", "coca_cola"),
        ("Pepsi Max", "pepsi"),
        ("Flying Goose Sriracha", "hot_sauce"),
        ("Alpro Mandeldrink", "almond_milk"),
    ]:
        match = by_name[item_name]
        assert isinstance(match, Suggested), (item_name, match)
        assert keys[match.food_ids[0]] == expected_key

    for item_name, cat, sug_name, sug_var in [
        ("Bizzl Orange", "drinks", "Bizzl", "Orange"),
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


async def test_brand_and_pack_on_an_aldi_receipt(settings: Settings) -> None:
    receipt = parse_aldi(
        "ALDI SÜD\n"
        "755937 Winter-Access.,3er  9,99 B\n"
        "755119 Kinder Haaracce  4,99 B\n"
        "321892 Kinder Weihn. 110g  2,99 A\n"
        "784286 Milka Multipack  3,99 A\n"
        "286613 Kinder Bueno 6+2  3,29 A\n"
        "Summe  25,25"
    )
    engine = create_async_engine(settings.database_url)
    try:
        async with AsyncSession(engine) as db:
            result = await match_receipt(db, UUID(int=0), receipt, "aldi")
    finally:
        await engine.dispose()
    keys = {food.id: food.key for food in load_catalog().foods}
    assert [
        keys[row.match.food_ids[0]] if isinstance(row.match, Suggested) else None
        for row in result.items
    ] == [None, None, "chocolate", "chocolate", "chocolate"]
