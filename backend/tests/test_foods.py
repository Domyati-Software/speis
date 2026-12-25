import asyncio
from uuid import uuid4

import msgspec
import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.cli import run_sync_foods
from speis.config import Settings
from speis.db.models import Location
from speis.foods import sync
from speis.foods.catalog import (
    RETIRED_CATEGORIES,
    built_in_categories,
    built_in_food_id,
    category_named,
    load_catalog,
)
from speis.foods.locations import infer_category_default_locations
from speis.foods.sync import sync_foods
from tests.conftest import MakeUser
from tests.stock_helpers import Home, command, main_household

MILK = str(built_in_food_id("milk"))


async def catalog(client: AsyncTestClient) -> dict:
    return (await client.get(f"/api/households/{await main_household(client)}/foods")).json()


async def search(client: AsyncTestClient, q: str) -> list[str | None]:
    household_id = await main_household(client)
    response = await client.get(f"/api/households/{household_id}/foods/search", params={"q": q})
    assert response.status_code == 200
    return [food["key"] for food in response.json()]


async def test_the_catalog_describes_every_built_in_food(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    household = (await anna.get(f"/api/households/{await main_household(anna)}")).json()
    locations = {loc["kind"]: loc["id"] for loc in household["locations"]}

    body = await catalog(anna)

    milk = next(food for food in body["foods"] if food["id"] == MILK)
    assert milk == {
        "id": MILK,
        "key": "milk",
        "custom": False,
        "catalog_match_id": None,
        "name": {"de": "Milch", "en": "Fresh milk"},
        "short": {"de": "Mi", "en": "Fr"},
        "icon": "milk",
        "default_icon": "milk",
        "aliases": [
            "Milk",
            "Frischmilch",
            "Vollmilch",
            "fettarme Milch",
            "Leichtmilch",
            "Kuhmilch",
            "whole milk",
        ],
        "category": "dairy",
        "location_kind": "fridge",
        "shelf_life_days": {"fridge": 8, "freezer": 90},
        "opened_days": 3,
        "date_kind": "best_before",
        "add_count": 0,
        "min_quantity": 1,
        "default_location_id": locations["fridge"],
        "predictions": {
            locations["fridge"]: {"fixed": None, "learned": None, "built_in": 8},
            locations["freezer"]: {"fixed": None, "learned": None, "built_in": 90},
        },
        "variants": ["1,5 %", "3,5 %", "3,8 %"],
        "needs_variant": False,
        "pack_size": None,
        "default_pack_size": None,
        "variant_pack_sizes": {},
        "cadence_days": None,
    }
    assert len(body["foods"]) == len(load_catalog().foods)
    assert body["categories"][0] == {
        "key": "dairy",
        "name": {"de": "Milchprodukte & Eier", "en": "Dairy & eggs"},
        "tile": "blue",
        "icon": "milk",
        "shelf_life_days": {"fridge": 7, "freezer": 60, "pantry": 30},
        "opened_days": 3,
        "date_kind": "best_before",
        "location_kind": "fridge",
    }


@pytest.mark.parametrize(
    ("key", "opened_days"),
    [
        ("baby_jar", 1),
        ("fruit_pouch", 1),
        ("bottled_formula", 1),
        ("baby_porridge", 2),
        ("infant_formula", 21),
    ],
)
async def test_opened_baby_food_keeps_only_as_long_as_its_pack_allows(
    make_user: MakeUser, key: str, opened_days: int
) -> None:
    anna = await make_user("Anna")
    food = next(food for food in (await catalog(anna))["foods"] if food["key"] == key)
    assert food["category"] == "baby_food"
    assert food["opened_days"] == opened_days


async def test_custom_categories_are_reusable_and_scoped_to_the_household(
    make_user: MakeUser,
) -> None:
    anna = await Home.of(await make_user("Anna"))
    ben = await Home.of(await make_user("Ben"))
    create = command("create_category", name="  Für   Gäste  ")
    key = create["id"]
    food = command("create_food", name="Olivenmix", category=key, location_kind="pantry")
    add = anna.add(food["id"], location_id=anna.pantry, expires_on=None)

    assert [r["status"] for r in await anna.send(create, food, add, create)] == [
        "applied",
        "applied",
        "applied",
        "duplicate",
    ]
    assert (await anna.lots())[0]["expires_on"] is None

    body = await catalog(anna.client)
    assert next(c for c in body["categories"] if c["key"] == key)["name"] == {
        "de": "Für Gäste",
        "en": "Für Gäste",
    }
    assert next(food for food in body["foods"] if food["key"] == "cake")["category"] == "bread"
    assert next(f for f in body["foods"] if f["id"] == food["id"])["category"] == key
    assert key not in {category["key"] for category in (await catalog(ben.client))["categories"]}
    assert (await ben.send(food))[0]["status"] == "rejected"


async def test_custom_category_and_food_validation_rejects_bad_entries(
    make_user: MakeUser,
) -> None:
    anna = await Home.of(await make_user("Anna"))
    bad_commands = [
        command("create_category", name="   "),
        command("create_category", name="Bad\x00Name"),
        command("create_category", id=MILK, name="Squatted"),
        command("create_food", name="Ghost", category="unknown_key", location_kind="pantry"),
        command("create_food", name="Ghost", category=MILK, location_kind="pantry"),
        command("create_food", name="Bad\x00Food", category="baking", location_kind="pantry"),
    ]

    results = await anna.send(*bad_commands)

    assert [(r["status"], r["reason"]) for r in results] == [
        ("rejected", "invalid_entry"),
    ] * len(bad_commands)


async def test_new_built_in_categories_provide_shelf_life_estimates_for_custom_foods(
    make_user: MakeUser,
) -> None:
    anna = await Home.of(await make_user("Anna"))
    cake = command("create_food", name="Erdbeerkuchen", category="bread", location_kind="pantry")
    salami = command(
        "create_food",
        name="Trüffelsalami",
        category="cold_cuts",
        location_kind="fridge",
        date_kind="use_by",
    )
    assert [r["status"] for r in await anna.send(cake, salami)] == ["applied", "applied"]

    body = await catalog(anna.client)
    by_id = {food["id"]: food for food in body["foods"]}
    assert by_id[cake["id"]]["predictions"][anna.pantry]["built_in"] == 3
    assert by_id[cake["id"]]["predictions"][anna.fridge]["built_in"] == 5
    assert by_id[salami["id"]]["predictions"][anna.fridge]["built_in"] == 7


async def test_the_catalog_suggests_the_types_of_flour(make_user: MakeUser) -> None:
    body = await catalog(await make_user("Anna"))

    flour = next(food for food in body["foods"] if food["key"] == "flour")
    assert flour["variants"] == ["405", "550", "630", "1050", "Tipo 00"]
    assert "Type 405" not in flour["aliases"]


async def test_the_catalog_asks_for_the_variety_of_spices_and_tea(make_user: MakeUser) -> None:
    body = await catalog(await make_user("Anna"))

    asking = {food["key"] for food in body["foods"] if food["needs_variant"]}
    assert asking == set()


async def test_catalog_sync_reclassifies_existing_flammkuchen_dough(
    make_user: MakeUser, settings: Settings
) -> None:
    home = await Home.of(await make_user("Anna"))
    food_id = str(built_in_food_id("puff_pastry"))
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update foods set category = 'frozen', name_de = 'Frischer Teig' where id = :id"),
            {"id": food_id},
        )
    await engine.dispose()
    add = home.add(food_id)
    assert (await home.send(add))[0]["status"] == "applied"
    before = await home.lots()

    await run_sync_foods(settings.database_url)

    assert await home.lots() == before
    body = await catalog(home.client)
    dough = next(food for food in body["foods"] if food["id"] == food_id)
    flammkuchen = next(food for food in body["foods"] if food["key"] == "flammkuchen_dough")
    group = next(
        category for category in body["categories"] if category["key"] == dough["category"]
    )
    assert dough["name"] == {"de": "Blätterteig", "en": "Puff pastry"}
    assert dough["variants"] == []
    assert flammkuchen["category"] == "fresh_pasta"
    assert flammkuchen["name"] == {"de": "Flammkuchenteig", "en": "Flammkuchen dough"}
    assert group["key"] == "fresh_pasta"
    assert group["name"]["en"] == "Fresh pasta & dough"


async def test_a_new_household_sees_the_starter_set(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    body = await catalog(anna)

    assert body["frequent"] == [str(built_in_food_id(key)) for key in load_catalog().starter]


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("jogurt", "yogurt"),
        ("Joghurt", "yogurt"),
        ("yoghurt", "yogurt"),
        ("milk", "milk"),
        ("fresh milk", "milk"),
        ("long milk", "uht_milk"),
        ("UHT milk", "uht_milk"),
        ("Milch", "milk"),
        ("mil", "milk"),
        ("kase in scheiben", "cheese_sliced"),
        ("apfel", "apples"),
        ("Möhren", "carrots"),
        ("hack", "minced_meat"),
        ("Schlagsahne", "cream"),
        ("Proteinpudding", "protein_pudding"),
        ("protein joghurt", "protein_yogurt"),
        ("Hüttenkäse", "cottage_cheese"),
        ("Gorgonzola", "blue_cheese"),
        ("MEERSALZSCHINKEN", "ham"),
        ("Meersalz", "salt"),
        ("BERT.GRILL OLIVEN.", "olive_oil"),
        ("SUPREMA CALABRESE", "frozen_pizza"),
        ("Oliven", "olives"),
        ("Frischer Flammkuchenteig", "flammkuchen_dough"),
        ("Blätterteig", "puff_pastry"),
        ("Pfeffer", "black_pepper"),
        ("Zimt", "cinnamon"),
        ("Coca-Cola", "coca_cola"),
        ("Pepsi", "pepsi"),
        ("Fanta", "fanta"),
        ("Hefe", "fresh_yeast"),
        ("Kichererbsen", "chickpeas"),
        ("Heidelbeeren", "blueberries"),
        ("Sriracha", "hot_sauce"),
    ],
)
async def test_search_finds_both_languages_and_spellings(
    make_user: MakeUser, query: str, expected: str
) -> None:
    anna = await make_user("Anna")

    results = await search(anna, query)

    assert results[0] == expected


async def test_search_without_a_match_is_empty(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    assert await search(anna, "xqzv") == []


async def test_search_needs_a_query(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    household_id = await main_household(anna)

    response = await anna.get(f"/api/households/{household_id}/foods/search", params={"q": ""})

    assert response.status_code == 400


def test_every_retired_category_has_a_current_one() -> None:
    current = built_in_categories()

    assert RETIRED_CATEGORIES.keys().isdisjoint(current)
    assert set(RETIRED_CATEGORIES.values()) <= current.keys()


def test_a_households_own_category_wins_over_a_former_name() -> None:
    assert category_named("Vorrat", {}) == "baking"
    assert category_named("vorrat", {"own": "Vorrat"}) == "own"
    assert category_named("Käse", {"own": "Käse"}) == "cheese"
    assert category_named("Zauberei", {}) is None


async def test_a_phone_may_still_send_a_retired_category(make_user: MakeUser) -> None:
    home = await Home.of(await make_user("Anna"))
    sent = [
        command("create_food", name=f"Zauber {key}", category=key, location_kind="pantry")
        for key in RETIRED_CATEGORIES
    ]

    results = await home.send(*sent)

    assert {result["status"] for result in results} == {"applied"}
    foods = {food["name"]["de"]: food["category"] for food in (await home.foods())["foods"]}
    assert {key: foods[f"Zauber {key}"] for key in RETIRED_CATEGORIES} == RETIRED_CATEGORIES


async def test_syncing_moves_own_foods_out_of_retired_categories(
    make_user: MakeUser, settings: Settings
) -> None:
    home = await Home.of(await make_user("Anna"))
    names = {f"Zauber {key}": key for key in [*RETIRED_CATEGORIES, "cheese"]}
    await home.send(
        *(
            command("create_food", name=name, category="cheese", location_kind="pantry")
            for name in names
        )
    )
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update foods set category = :category where name_de = :name"),
            [{"name": name, "category": key} for name, key in names.items()],
        )
    await engine.dispose()

    await run_sync_foods(settings.database_url)

    foods = {food["name"]["de"]: food["category"] for food in (await home.foods())["foods"]}
    assert {name: foods[name] for name in names} == {
        name: RETIRED_CATEGORIES.get(key, key) for name, key in names.items()
    }


async def test_a_food_the_version_before_saves_during_a_deploy_moves_without_a_restart(
    make_user: MakeUser, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sync, "RETIRED_SECONDS", 0.02)
    home = await Home.of(await make_user("Anna"))
    await home.send(
        command("create_food", name="Zaubersuppe", category="cheese", location_kind="pantry")
    )
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update foods set category = 'soups' where name_de = 'Zaubersuppe'")
        )
    await engine.dispose()

    async def category() -> str:
        foods = (await home.foods())["foods"]
        return next(food["category"] for food in foods if food["name"]["de"] == "Zaubersuppe")

    for _ in range(500):
        if await category() != "soups":
            break
        await asyncio.sleep(0.02)
    assert await category() == "ready_meals"


async def test_syncing_the_catalog_again_changes_nothing(settings: Settings) -> None:
    engine = create_async_engine(settings.database_url)
    query = text("select count(*), count(distinct id) from foods where key is not null")
    async with engine.connect() as connection:
        before = (await connection.execute(query)).one()

    await run_sync_foods(settings.database_url)

    async with engine.connect() as connection:
        after = (await connection.execute(query)).one()
        terms = await connection.scalar(text("select count(*) from food_terms"))
    await engine.dispose()
    assert tuple(after) == tuple(before) == (len(load_catalog().foods),) * 2
    assert terms and terms > len(load_catalog().foods) * 2


async def test_syncing_skips_a_custom_food_that_holds_a_new_built_in_id(
    make_user: MakeUser, settings: Settings
) -> None:
    """A custom food made before ids were checked may hold the id of a food a later catalog adds."""
    household_id = await main_household(await make_user("Anna"))
    squatted = built_in_food_id("tofu_smoked")
    catalog = load_catalog()
    newer = msgspec.structs.replace(
        catalog,
        foods=[*catalog.foods, msgspec.structs.replace(catalog.foods[0], key="tofu_smoked")],
    )
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into foods (id, household_id, name_de, name_en, short_de, short_en,"
                " aliases, category, location_kind, shelf_life_days, date_kind, off_categories)"
                " values (:id, :household, 'Tofu', 'Tofu', 'To', 'To', '{}', 'pantry', 'pantry',"
                " '{}', 'best_before', '{}')"
            ),
            {"id": squatted, "household": household_id},
        )

    async with AsyncSession(engine) as db, db.begin():
        await sync_foods(db, newer)

    async with engine.connect() as connection:
        row = (
            await connection.execute(
                text("select key, household_id::text, name_de from foods where id = :id"),
                {"id": squatted},
            )
        ).one()
    await engine.dispose()
    assert tuple(row) == (None, household_id, "Tofu")


async def test_same_category_from_two_devices_keeps_both_foods(make_user: MakeUser) -> None:
    home = await Home.of(await make_user("Anna"))
    first = command("create_category", name="  Für   Gäste ")
    second = command("create_category", name="für gäste")
    foods = [
        command("create_food", name=name, category=category["id"], location_kind="pantry")
        for name, category in [("Mix", first), ("Cracker", second)]
    ]
    await home.send(first, foods[0])
    await home.send(second)
    # A retried command and a later batch may both use the second phone's key.
    assert [r["status"] for r in await home.send(second, foods[1])] == ["duplicate", "applied"]
    body = await catalog(home.client)
    assert [c["key"] for c in body["categories"] if c["name"]["de"].lower() == "für gäste"] == [
        first["id"]
    ]
    by_id = {f["id"]: f for f in body["foods"]}
    assert [by_id[f["id"]]["category"] for f in foods] == [first["id"], first["id"]]
    other = await Home.of(await make_user("Ben"))
    await other.send(command("create_category", name="Für Gäste"))
    assert (await other.send(foods[1]))[0]["status"] == "rejected"
    for label in ["Reste", "LEFTOVERS", "Fleisch"]:
        assert (await home.send(command("create_category", name=label)))[0]["status"] == "rejected"


async def test_concurrent_category_creations_resolve_in_the_same_batch(make_user: MakeUser) -> None:
    home = await Home.of(await make_user("Anna"))

    async def create(label: str, food_name: str) -> str:
        category = command("create_category", name=label)
        food = command(
            "create_food", name=food_name, category=category["id"], location_kind="pantry"
        )
        assert [r["status"] for r in await home.send(category, food)] == ["applied", "applied"]
        return food["id"]

    ids = await asyncio.gather(create("Camping", "Mix"), create(" CAMPING ", "Bars"))
    body = await catalog(home.client)
    keys = [c["key"] for c in body["categories"] if c["name"]["en"].lower() == "camping"]
    assert len(keys) == 1
    by_id = {food["id"]: food for food in body["foods"]}
    assert all(by_id[food_id]["category"] == keys[0] for food_id in ids)


@pytest.mark.parametrize("reference", ["add", "link_barcode", "link_receipt_text"])
async def test_retired_built_in_food_is_hidden_unless_household_references_it(
    make_user: MakeUser, settings: Settings, reference: str
) -> None:
    retired_id = str(built_in_food_id("retired_umbrella"))
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into foods (id, key, household_id, name_de, name_en, short_de, short_en,"
                " aliases, category, location_kind, shelf_life_days, date_kind, off_categories)"
                " values (:id, 'retired_umbrella', null, 'Alt', 'Old', 'Al', 'Ol', '{}', 'spices',"
                " 'pantry', '{}', 'best_before', '{}')"
            ),
            {"id": retired_id},
        )
    await engine.dispose()

    anna = await Home.of(await make_user("Anna"))
    ben = await Home.of(await make_user("Ben"))

    assert retired_id not in {f["id"] for f in (await catalog(anna.client))["foods"]}
    assert retired_id not in {f["id"] for f in (await catalog(ben.client))["foods"]}

    action = {
        "add": anna.add(retired_id, location_id=anna.pantry),
        "link_barcode": command("link_barcode", barcode="4006381333931", food_id=retired_id),
        "link_receipt_text": command("link_receipt_text", text="ALT", food_id=retired_id),
    }[reference]
    assert (await anna.send(action))[0]["status"] == "applied"

    assert retired_id in {f["id"] for f in (await catalog(anna.client))["foods"]}
    assert retired_id not in {f["id"] for f in (await catalog(ben.client))["foods"]}


async def test_paprika_and_paprika_powder_stay_distinct_in_catalog_search_and_shopping(
    make_user: MakeUser,
) -> None:
    home = await Home.of(await make_user("Anna"))
    body = await catalog(home.client)
    by_key = {food["key"]: food for food in body["foods"]}

    pepper = by_key["bell_pepper"]
    powder = by_key["paprika_powder"]
    assert pepper["id"] != powder["id"]
    assert pepper["name"] == {"de": "Paprika", "en": "Bell pepper"}
    assert powder["name"] == {"de": "Paprikapulver", "en": "Paprika powder"}
    assert pepper["short"]["de"] != powder["short"]["de"]
    assert pepper["icon"] == "bell-pepper"
    assert powder["icon"] == "paprika-powder"
    assert pepper["category"] == "vegetables"
    assert powder["category"] == "spices"
    assert pepper["location_kind"] == "fridge"
    assert powder["location_kind"] == "pantry"
    assert "paprika" not in {alias.casefold() for alias in powder["aliases"]}

    for fresh_query in (
        "Paprika",
        "Paprika rot",
        "Paprika gelb",
        "Paprika grün",
        "Paprika Mix",
        "Bell pepper",
    ):
        assert (await search(home.client, fresh_query))[0] == "bell_pepper", fresh_query

    for spice_query in (
        "Paprika Pulver",
        "Paprikapulver",
        "Paprika-Pulver",
        "Paprika edelsüß",
        "Paprika rosenscharf",
        "Paprika geräuchert",
        "Paprika powder",
    ):
        assert (await search(home.client, spice_query))[0] == "paprika_powder", spice_query

    # Adding both to the shopping list keeps them separate; unpacking one never fulfills the other.
    await home.send(
        command("shopping_add", food_id=pepper["id"], quantity=2),
        command("shopping_add", food_id=powder["id"], quantity=1),
    )
    entries = {entry["food_id"]: entry["quantity"] for entry in await home.shopping()}
    assert entries == {pepper["id"]: 2, powder["id"]: 1}

    await home.send(home.add(pepper["id"], location_id=home.fridge, units=2))
    remaining = {entry["food_id"]: entry["quantity"] for entry in await home.shopping()}
    assert remaining == {powder["id"]: 1}


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("Chili Pulver", "chili_powder"),
        ("Chili-Pulver", "chili_powder"),
        ("Knoblauch Pulver", "garlic_powder"),
        ("Knoblauch Pul", "garlic_powder"),
        ("Zwiebel Pulver", "onion_powder"),
        ("Back Pulver", "baking_powder"),
        ("Curry Pulver", "curry_powder"),
    ],
)
async def test_spaced_compound_queries_match_compound_foods(
    make_user: MakeUser, query: str, expected: str
) -> None:
    anna = await make_user("Anna")
    assert (await search(anna, query))[0] == expected


async def test_custom_spices_get_a_spice_icon_and_households_can_set_food_icons(
    make_user: MakeUser,
) -> None:
    anna = await Home.of(await make_user("Anna"))
    ben = await Home.of(await make_user("Ben"))

    zaatar = command("create_food", name="Za'atar", category="spices", location_kind="pantry")
    smoked_salt = command(
        "create_food",
        name="Rauchsalz",
        category="spices",
        location_kind="pantry",
        icon="salt-shaker",
    )
    bad_icon = command(
        "create_food",
        name="Unsinn",
        category="baking",
        location_kind="pantry",
        icon="not-an-icon",
    )
    results = await anna.send(zaatar, smoked_salt, bad_icon)
    assert [r["status"] for r in results] == ["applied", "applied", "rejected"]
    assert results[2]["reason"] == "invalid_entry"

    by_id = {f["id"]: f for f in (await catalog(anna.client))["foods"]}
    assert by_id[zaatar["id"]]["icon"] == "mortar-pestle"
    assert by_id[smoked_salt["id"]]["icon"] == "salt-shaker"

    # Override a custom spice icon, then reset it back to the automatic spice icon.
    assert [
        r["status"]
        for r in await anna.send(
            command("set_food_icon", food_id=zaatar["id"], icon="hot-chilli-outline"),
            command("set_food_icon", food_id=zaatar["id"], icon="not-an-icon"),
        )
    ] == ["applied", "rejected"]
    by_id = {f["id"]: f for f in (await catalog(anna.client))["foods"]}
    assert by_id[zaatar["id"]]["icon"] == "hot-chilli-outline"

    assert (await anna.send(command("set_food_icon", food_id=zaatar["id"], icon=None)))[0][
        "status"
    ] == "applied"
    by_id = {f["id"]: f for f in (await catalog(anna.client))["foods"]}
    assert by_id[zaatar["id"]]["icon"] == "mortar-pestle"

    # Override a built-in food's icon only for Anna's household, then reset it.
    assert (await anna.send(command("set_food_icon", food_id=MILK, icon="jug")))[0][
        "status"
    ] == "applied"
    anna_milk = next(f for f in (await catalog(anna.client))["foods"] if f["id"] == MILK)
    assert anna_milk["icon"] == "jug"
    assert anna_milk["default_icon"] == "milk"
    assert (
        next(f for f in (await catalog(ben.client))["foods"] if f["id"] == MILK)["icon"] == "milk"
    )

    assert (await anna.send(command("set_food_icon", food_id=MILK, icon=None)))[0][
        "status"
    ] == "applied"
    assert (
        next(f for f in (await catalog(anna.client))["foods"] if f["id"] == MILK)["icon"] == "milk"
    )


async def test_move_teaches_default_location_and_infers_category_defaults(
    make_user: MakeUser,
) -> None:
    home = await Home.of(await make_user("Anna"))
    cinnamon = str(built_in_food_id("cinnamon"))
    paprika_powder = str(built_in_food_id("paprika_powder"))

    rack_resp = await home.client.post(
        f"/api/households/{home.id}/locations",
        json={"name": "Gewürzregal", "kind": "pantry"},
    )
    assert rack_resp.status_code == 201
    rack_id = next(
        loc["id"] for loc in rack_resp.json()["locations"] if loc["name"] == "Gewürzregal"
    )

    # Adding cinnamon to pantry, then moving it to Gewürzregal teaches both cinnamon and spices.
    await home.send(home.add(cinnamon, location_id=home.pantry, expires_on=None, units=1))
    await home.send(
        command(
            "move",
            lot=home.key(cinnamon, location_id=home.pantry, expires_on=None),
            to_location_id=rack_id,
        )
    )

    by_id = {f["id"]: f for f in (await catalog(home.client))["foods"]}
    assert by_id[cinnamon]["default_location_id"] == rack_id
    assert by_id[paprika_powder]["default_location_id"] == rack_id

    search_resp = await home.client.get(
        f"/api/households/{home.id}/foods/search", params={"q": "Paprikapulver"}
    )
    assert search_resp.status_code == 200
    searched = next(f for f in search_resp.json() if f["id"] == paprika_powder)
    assert searched["default_location_id"] == rack_id

    # After consuming the last spice lot, the remembered FoodHabit still teaches Gewürzregal.
    await home.send(
        command(
            "use_up",
            lot=home.key(cinnamon, location_id=rack_id, expires_on=None),
            units=1,
        )
    )
    assert await home.lots() == []
    by_id_after = {f["id"]: f for f in (await catalog(home.client))["foods"]}
    assert by_id_after[cinnamon]["default_location_id"] == rack_id
    assert by_id_after[paprika_powder]["default_location_id"] == rack_id

    search_after = await home.client.get(
        f"/api/households/{home.id}/foods/search", params={"q": "Paprikapulver"}
    )
    assert search_after.status_code == 200
    searched_after = next(f for f in search_after.json() if f["id"] == paprika_powder)
    assert searched_after["default_location_id"] == rack_id

    # Freezing is temporary and does not overwrite a food's default location.
    await home.send(home.add(MILK, location_id=home.fridge, expires_on="2026-12-10", units=1))
    await home.send(
        command(
            "freeze",
            lot=home.key(MILK, location_id=home.fridge, expires_on="2026-12-10"),
            to_location_id=home.freezer,
            expires_on="2027-03-01",
        )
    )
    milk = next(f for f in (await catalog(home.client))["foods"] if f["id"] == MILK)
    assert milk["default_location_id"] == home.fridge


async def test_category_default_ignores_single_stray_cross_kind_and_different_location_kind(
    make_user: MakeUser,
) -> None:
    home = await Home.of(await make_user("Anna"))
    uht_milk = str(built_in_food_id("uht_milk"))
    cream = str(built_in_food_id("cream"))
    yogurt = str(built_in_food_id("yogurt"))

    # One stray fridge-dairy item in pantry + one pantry-dairy item in pantry must not flip
    # other fridge-dairy foods away from fridge.
    await home.send(
        home.add(MILK, location_id=home.pantry, expires_on="2026-12-10", units=1),
        home.add(uht_milk, location_id=home.pantry, expires_on="2027-02-01", units=2),
    )

    by_id = {f["id"]: f for f in (await catalog(home.client))["foods"]}
    assert by_id[MILK]["default_location_id"] == home.pantry
    assert by_id[uht_milk]["default_location_id"] == home.pantry
    assert by_id[yogurt]["default_location_id"] == home.fridge

    # A second fridge-dairy item in pantry (vote_count >= 2) does teach the cross-kind habit.
    await home.send(home.add(cream, location_id=home.pantry, expires_on="2026-12-15", units=1))
    by_id_after = {f["id"]: f for f in (await catalog(home.client))["foods"]}
    assert by_id_after[yogurt]["default_location_id"] == home.pantry


def test_infer_category_default_locations_edge_cases() -> None:
    household_id = uuid4()
    pantry = Location(
        id=uuid4(), household_id=household_id, name="Vorrat", kind="pantry", sort_order=0
    )
    rack = Location(
        id=uuid4(), household_id=household_id, name="Gewürzregal", kind="pantry", sort_order=1
    )
    cellar = Location(
        id=uuid4(), household_id=household_id, name="Keller", kind="other", sort_order=2
    )
    deleted_loc_id = uuid4()

    f1, f2, f3 = uuid4(), uuid4(), uuid4()
    inferred = infer_category_default_locations(
        [pantry, rack, cellar],
        stock_rows=[
            # Tie on units for f1 between rack and pantry -> lower sort_order (pantry) wins.
            (f1, "spices", "pantry", rack.id, 2),
            (f1, "spices", "pantry", pantry.id, 2),
            # Deleted location is ignored, so f2 falls back to its habit in rack.
            (f2, "spices", "pantry", deleted_loc_id, 5),
            # Single item in an "other"-kind location (Keller) teaches that bucket.
            (f3, "drinks", "pantry", cellar.id, 1),
        ],
        habit_rows=[
            (f2, "spices", "pantry", rack.id),
            (uuid4(), "drinks", "pantry", deleted_loc_id),
        ],
    )
    # spices/pantry ties 1-1 between pantry (sort_order=0) and rack (sort_order=1) -> pantry wins.
    assert inferred[("spices", "pantry")] == pantry.id
    assert inferred[("drinks", "pantry")] == cellar.id
