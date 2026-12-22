import uuid
from typing import Any

import httpx
import msgspec
import pytest
import respx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.barcodes import off
from speis.barcodes.off import PRODUCT_PATH, without_brand
from speis.barcodes.rules import OffFood, is_valid_barcode, match_categories
from speis.config import Settings
from speis.foods.catalog import built_in_food_id, load_catalog
from tests.conftest import PUBLIC_URL, MakeUser
from tests.stock_helpers import CINNAMON, CREAM, MILK, PUDDING, Home, command

CODE = "4006381333931"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def open_food_facts(respx_mock: respx.Router, code: str = CODE) -> respx.Route:
    return respx_mock.get("https://world.openfoodfacts.org" + PRODUCT_PATH.format(code=code))


async def resolve(home: Home, code: str = CODE) -> httpx.Response:
    return await home.client.get(f"/api/households/{home.id}/barcodes/{code}/resolve")


@pytest.mark.parametrize(
    "code", ["4006381333931", "96385074", "036000291452", "01234565", "0012345000065"]
)
def test_valid_barcodes(code: str) -> None:
    assert is_valid_barcode(code)


@pytest.mark.parametrize(
    "code", ["4006381333932", "96385075", "123", "40063813339311", "\uff14006381333931", "abcdefgh"]
)
def test_invalid_barcodes(code: str) -> None:
    assert not is_valid_barcode(code)


def test_the_most_specific_category_wins() -> None:
    milk, cream, dairy = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    foods = [
        OffFood(dairy, ["en:dairies"], []),
        OffFood(milk, ["en:milks"], []),
        OffFood(cream, ["en:creams"], []),
    ]

    assert match_categories(["en:dairies", "en:milks", "en:whole-milks"], "", foods) == [
        milk,
        dairy,
    ]
    assert match_categories(["en:sodas"], "", foods) == []


def test_a_word_in_the_product_name_picks_the_variant_of_a_food() -> None:
    pudding, protein_pudding = uuid.uuid4(), uuid.uuid4()
    foods = [
        OffFood(pudding, ["en:puddings"], []),
        OffFood(protein_pudding, ["en:puddings"], ["protein"]),
    ]
    tags = ["en:desserts", "en:puddings"]

    assert match_categories(tags, "High-Protein-Pudding Schoko", foods) == [
        protein_pudding,
        pudding,
    ]
    assert match_categories(tags, "Schokopudding", foods) == [pudding]


@pytest.mark.parametrize(
    ("tags", "key"),
    [
        (["en:cereals-and-their-products", "en:breads", "en:bread-crumbs"], "breadcrumbs"),
        (["en:canned-foods", "en:meals", "en:canned-raviolis"], "canned_ravioli"),
        (["en:meals", "en:soups", "en:canned-meals", "en:canned-soups"], "canned_stew"),
        (["en:canned-foods", "en:canned-tunas"], "tuna_can"),
        (["en:cheeses", "en:grated-cheese", "en:grated-mozzarella"], "mozzarella"),
        (["en:cheeses", "en:italian-cheeses", "en:mozzarella"], "mozzarella"),
        (["en:cheeses", "en:grated-cheese"], "grated_cheese"),
        (["en:dairies", "en:cheeses"], "cheese"),
        (["en:canned-tomato-products", "en:tomato-pastes"], "tomato_paste"),
        (["en:sauces", "en:tomato-sauces", "en:tomato-purees"], "passata"),
        (
            ["en:canned-tomato-products", "en:canned-tomatoes", "en:peeled-tomatoes"],
            "canned_tomatoes",
        ),
        (["en:sauces", "en:tomato-sauces"], "pasta_sauce"),
        (["en:dog-and-cat-food", "en:cat-food"], "cat_wet_food"),
        (
            ["en:dog-and-cat-food", "en:cat-food", "en:wet-pet-food", "en:wet-cat-food"],
            "cat_wet_food",
        ),
        (
            ["en:dog-and-cat-food", "en:cat-food", "en:dry-pet-food", "en:dry-cat-food"],
            "cat_dry_food",
        ),
        (["en:dog-and-cat-food", "en:cat-food", "en:cat-biscuits"], "cat_treats"),
        (["en:dog-and-cat-food", "en:dog-food"], "dog_wet_food"),
        (
            ["en:dog-and-cat-food", "en:dog-food", "en:dry-pet-food", "en:dry-dog-food"],
            "dog_dry_food",
        ),
        (["en:dog-food", "en:dry-pet-food", "en:dry-dog-food", "en:dog-biscuit"], "dog_treats"),
    ],
)
def test_the_catalog_names_a_product_by_its_most_specific_category(
    tags: list[str], key: str
) -> None:
    foods = [
        OffFood(food.id, food.off_categories, food.off_name_words) for food in load_catalog().foods
    ]

    assert match_categories(tags, "", foods)[0] == built_in_food_id(key)


@pytest.mark.parametrize(
    ("name", "brands", "variety"),
    [
        ("Ostmann Zimt gemahlen", "Ostmann", "Zimt gemahlen"),
        ("Fuchs Ras el Hanout 40 g", "Fuchs", "Ras el Hanout"),
        ("OSTMANN Paprika edelsüß", "Ostmann,Ostmann Gewürze", "Paprika edelsüß"),
        ("Fuchs Gewürze Kurkuma gemahlen", "Fuchs, Fuchs Gewürze", "Kurkuma gemahlen"),
        ("Ja! Pfeffer schwarz gemahlen 50g", "Ja!", "Pfeffer schwarz gemahlen"),
        ("Gut & Günstig Haferflocken zart 500 g", "Gut & Günstig,Edeka", "Haferflocken zart"),
        ("Bio Kreuzkümmel - Alnatura", "Alnatura", "Bio Kreuzkümmel"),
        ("Weizenmehl Type 405, 1 kg", "Aurora", "Weizenmehl Type 405"),
        ("Jasmin Reis", "Ja!", "Jasmin Reis"),
        ("Zimt gemahlen", None, "Zimt gemahlen"),
        ("Nutella", "Nutella,Ferrero", "Nutella"),
    ],
)
def test_a_variety_from_a_product_name_leaves_out_its_brand_and_quantity(
    name: str, brands: str | None, variety: str
) -> None:
    assert without_brand(name, brands) == variety


async def test_a_scanned_spice_shows_its_name_without_the_brand(
    anna: Home, respx_mock: respx.Router
) -> None:
    route = open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Ostmann Zimt gemahlen",
                "brands": "Ostmann",
                "quantity": "40 g",
                "categories_tags": ["en:plant-based-foods", "en:condiments", "en:spices"],
            },
        }
    )

    response = await resolve(anna)

    assert response.json() == {
        "type": "suggested",
        "food_ids": [CINNAMON],
        "product": {"name": "Zimt gemahlen", "quantity": "40 g"},
    }
    assert "brands" in route.calls.last.request.url.params["fields"]


async def test_a_new_barcode_suggests_foods_and_shows_the_product(
    anna: Home, respx_mock: respx.Router
) -> None:
    route = open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Whipping cream",
                "product_name_de": "Schlagsahne 30 %",
                "quantity": "200 ml",
                "categories_tags": ["en:dairies", "en:creams", "en:whipping-creams"],
            },
        }
    )

    response = await resolve(anna)

    assert response.json() == {
        "type": "suggested",
        "food_ids": [CREAM],
        "product": {"name": "Schlagsahne 30 %", "quantity": "200 ml"},
    }
    request = route.calls.last.request
    assert request.headers["user-agent"] == f"Speis/0.1.0 ({PUBLIC_URL})"
    assert "categories_tags" in request.url.params["fields"]


async def test_an_orange_soda_is_not_a_lemonade(anna: Home, respx_mock: respx.Router) -> None:
    open_food_facts(respx_mock, "4311596436101").respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Orangen Limonade",
                "product_name_de": "Orangen Limonade",
                "brands": "GUT&GÜNSTIG",
                "categories_tags": [
                    "en:beverages-and-beverages-preparations",
                    "en:plant-based-foods-and-beverages",
                    "en:beverages",
                    "en:fruit-based-foods-and-beverages",
                    "en:non-alcoholic-beverages",
                    "en:plant-based-beverages",
                    "en:soft-drinks",
                    "en:carbonated-drinks",
                    "en:flavoured-soft-drinks",
                    "en:fruit-based-beverages",
                    "en:sodas",
                    "en:beverages-with-orange",
                    "en:sweetened-beverages",
                ],
            },
        }
    )

    response = await resolve(anna, "4311596436101")

    assert response.json()["food_ids"][0] == str(built_in_food_id("orange_soda"))


async def test_cat_food_is_found_in_open_pet_food_facts(
    anna: Home, respx_mock: respx.Router
) -> None:
    pet_food_facts = "https://world.openpetfoodfacts.org" + PRODUCT_PATH.format(code=CODE)
    route = open_food_facts(respx_mock).respond(302, headers={"location": pet_food_facts})
    respx_mock.get(pet_food_facts).respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Kitekat Geflügel-Allerlei",
                "quantity": "12x85g",
                "categories_tags": [
                    "en:dog-and-cat-food",
                    "en:cat-food",
                    "en:wet-pet-food",
                    "en:wet-cat-food",
                ],
            },
        }
    )

    response = await resolve(anna)

    assert response.json()["food_ids"][0] == str(built_in_food_id("cat_wet_food"))
    assert route.calls.last.request.url.params["product_type"] == "all"


async def test_a_product_of_another_open_facts_database_is_unknown_without_a_second_request(
    anna: Home, respx_mock: respx.Router
) -> None:
    beauty_facts = "https://world.openbeautyfacts.org" + PRODUCT_PATH.format(code=CODE)
    open_food_facts(respx_mock).respond(302, headers={"location": beauty_facts})
    beauty = respx_mock.get(beauty_facts)

    response = await resolve(anna)

    assert response.json() == {"type": "unknown", "product": None}
    assert not beauty.called


async def test_a_product_without_a_matching_category_is_unknown_with_a_hint(
    anna: Home, respx_mock: respx.Router
) -> None:
    open_food_facts(respx_mock).respond(
        json={"status": 1, "product": {"product_name": "Space food", "categories_tags": []}}
    )

    response = await resolve(anna)

    assert response.json() == {
        "type": "unknown",
        "product": {"name": "Space food", "quantity": None},
    }


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(404, json={"status": 0}),
        httpx.Response(200, json={"status": 0, "status_verbose": "product not found"}),
        httpx.Response(500),
        httpx.Response(200, text="<html>"),
        httpx.TimeoutException("slow"),
    ],
    ids=["404", "not-found", "500", "garbage", "timeout"],
)
async def test_open_food_facts_failures_are_unknown(
    anna: Home, respx_mock: respx.Router, reply: httpx.Response | Exception
) -> None:
    route = open_food_facts(respx_mock)
    if isinstance(reply, Exception):
        route.side_effect = reply
    else:
        route.respond(reply.status_code, content=reply.content)

    response = await resolve(anna)

    assert response.status_code == 200
    assert response.json() == {"type": "unknown", "product": None}


async def test_open_food_facts_is_asked_once_for_a_barcode_until_the_answer_is_old(
    anna: Home, make_user: MakeUser, respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    ben = await Home.of(await make_user("Ben"))
    missing = open_food_facts(respx_mock).respond(json={"status": 0})
    found = open_food_facts(respx_mock, "96385074").respond(
        json={"status": 1, "product": {"product_name": "Space food"}}
    )

    answers = [await resolve(anna), await resolve(ben), await resolve(anna, "96385074")]
    answers.append(await resolve(ben, "96385074"))
    monkeypatch.setattr(off, "CACHE_SECONDS", 0.0)
    await resolve(anna)

    assert [a.json()["product"] for a in answers] == [
        None,
        None,
        *[{"name": "Space food", "quantity": None}] * 2,
    ]
    assert (missing.call_count, found.call_count) == (2, 1)


async def test_open_food_facts_is_asked_again_after_a_failure(
    anna: Home, respx_mock: respx.Router
) -> None:
    route = open_food_facts(respx_mock)
    route.side_effect = [
        httpx.TimeoutException("slow"),
        httpx.Response(200, json={"status": 1, "product": {"product_name": "Space food"}}),
    ]

    answers = [(await resolve(anna)).json()["product"] for _ in range(2)]

    assert answers == [None, {"name": "Space food", "quantity": None}]


def link_of(alias: dict[str, Any]) -> dict[str, Any]:
    """What a barcode link says, without who made it and when."""
    return {key: alias[key] for key in ("barcode", "food_id", "variant", "pack_size")}


async def test_a_linked_barcode_is_known_without_asking_open_food_facts(
    anna: Home, respx_mock: respx.Router
) -> None:
    route = open_food_facts(respx_mock)
    await anna.send(command("link_barcode", barcode=CODE, food_id=CREAM))
    await anna.send(command("link_barcode", barcode=CODE, food_id=MILK))

    response = await resolve(anna)
    aliases = await anna.client.get(f"/api/households/{anna.id}/barcodes")

    assert response.json() == {"type": "known", "food_id": MILK, "variant": None}
    assert [link_of(alias) for alias in aliases.json()] == [
        {"barcode": CODE, "food_id": MILK, "variant": None, "pack_size": None}
    ]
    assert not route.called


async def test_a_linked_barcode_remembers_its_variant(anna: Home) -> None:
    await anna.send(command("link_barcode", barcode=CODE, food_id=PUDDING, variant=" Schoko "))
    first = (await resolve(anna)).json()
    await anna.send(command("link_barcode", barcode=CODE, food_id=PUDDING))
    second = (await resolve(anna)).json()
    aliases = await anna.client.get(f"/api/households/{anna.id}/barcodes")

    assert first == {"type": "known", "food_id": PUDDING, "variant": "Schoko"}
    assert second == {"type": "known", "food_id": PUDDING, "variant": None}
    assert [link_of(alias) for alias in aliases.json()] == [
        {"barcode": CODE, "food_id": PUDDING, "variant": None, "pack_size": None}
    ]


async def test_aliases_belong_to_one_household(
    anna: Home, make_user: MakeUser, respx_mock: respx.Router
) -> None:
    ben = await Home.of(await make_user("Ben"))
    open_food_facts(respx_mock).respond(json={"status": 0})
    await anna.send(command("link_barcode", barcode=CODE, food_id=MILK))

    assert (await resolve(ben)).json()["type"] == "unknown"
    assert (await ben.client.get(f"/api/households/{ben.id}/barcodes")).json() == []


async def test_an_invalid_barcode_is_refused_before_open_food_facts(
    anna: Home, respx_mock: respx.Router
) -> None:
    route = respx_mock.get(url__startswith="https://world.openfoodfacts.org/")

    response = await resolve(anna, "4006381333932")
    rejected = await anna.send(command("link_barcode", barcode="12345", food_id=MILK))

    assert response.status_code == 422
    assert not route.called
    assert rejected[0]["reason"] == "invalid_barcode"


async def test_linking_needs_a_food_of_this_household(anna: Home) -> None:
    rejected = await anna.send(command("link_barcode", barcode=CODE, food_id=str(uuid.uuid4())))

    assert rejected[0]["reason"] == "food_not_found"


@pytest.mark.parametrize(
    ("name", "tags", "expected"),
    [
        ("Nelken ganz", ["en:Gewürze"], "cloves"),
        ("Zwiebel Granuliert", [], "onion_powder"),
        ("Safran gemahlen", [], "saffron"),
        ("Garam Masala Gewürzmischung", [], "garam_masala"),
        ("Pizzagewürz", ["en:gewürze"], "seasoning_mix"),
        ("Frischer Flammkuchenteig", ["de:Flammkuchenteig"], "flammkuchen_dough"),
        ("Kräuter Butter Salz", [], None),
        ("Cinnamon cereal", [], "muesli"),
        ("Pepper", [], None),
        ("Safran gemahlen", ["en:canned-tomatoes"], "canned_tomatoes"),
    ],
)
async def test_barcode_product_name_fallback(
    anna: Home, respx_mock: respx.Router, name: str, tags: list[str], expected: str | None
) -> None:
    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": f"Marke {name} 40 g",
                "brands": "Marke",
                "categories_tags": tags,
            },
        }
    )
    result = (await resolve(anna)).json()
    assert result["product"]["name"] == name
    if expected is None:
        assert result["type"] == "unknown"
    else:
        assert result["type"] == "suggested"
        assert result["food_ids"][0] == str(built_in_food_id(expected))


@pytest.mark.parametrize(
    ("name", "tags"),
    [
        ("Bockshornklee gemahlen", []),
    ],
)
async def test_barcode_spice_hint_without_specific_food(
    anna: Home, respx_mock: respx.Router, name: str, tags: list[str]
) -> None:
    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": f"Marke {name} 40 g",
                "brands": "Marke",
                "categories_tags": tags,
            },
        }
    )
    result = (await resolve(anna)).json()
    assert result == {
        "type": "unknown",
        "product": {"name": name, "quantity": None},
        "suggested_category": "spices",
        "suggested_name": name,
    }


@pytest.mark.parametrize(
    ("brand", "name", "expected"),
    [
        ("Milka", "Multipack", "chocolate"),
        ("Milka", "Alpenmilch", "chocolate"),
        ("Milka", "Noisette", "chocolate"),
        ("Kinder", "Bueno 6+2", "chocolate"),
        ("Kinder", "Riegel", "chocolate"),
        ("Kinder", "Country", "chocolate"),
        ("Kinder", "Haaracce", None),
        ("Milka", "Ice cream sandwich", "ice_cream"),
        ("Barilla", "Girandole", "pasta"),
        ("Barilla", "Spaghetti No. 5", "spaghetti"),
        ("Barilla", "Pesto alla Genovese", "pesto"),
        ("Barilla", "Basissauce", "pasta_sauce"),
        ("Barilla", "Multipack", None),
        ("Iglo", "Erbsen", "frozen_peas"),
        ("Maggi", "Guten Appetit Waldpilz Cremesuppe", "soup"),
        ("Paulaner", "Spezi Zero", "paulaner_spezi"),
        ("Paulaner", "Multipack", None),
        ("Coca-Cola", "Coca-Cola Zero", "coca_cola"),
        ("Pepsi", "Pepsi Max", "pepsi"),
        ("Fanta", "Fanta Exotic", "fanta"),
        ("Bizzl", "Bizzl Orange", "bizzl"),
        ("Deit", "Tropische Früchte", "deit"),
        ("HOFGLÜCK", "Speckstreifen", "bacon"),
        ("Sprite", "Sprite", "sprite"),
        ("Red Bull", "Red Bull Wassermelone", "red_bull"),
        ("Monster", "Monster Mango", "monster_energy"),
        ("Gerolsteiner", "Naturell", "water"),
        ("Haribo", "Goldbären", "gummy_bears"),
        ("Haribo", "Goldbären Minis", "gummy_bears"),
        ("Ritter Sport", "Voll-Nuss", "chocolate"),
        ("Ritter Sport", "Marzipan", "chocolate"),
    ],
)
async def test_brand_can_identify_a_product_family(
    anna: Home, respx_mock: respx.Router, brand: str, name: str, expected: str | None
) -> None:
    open_food_facts(respx_mock).respond(
        json={"status": 1, "product": {"brands": brand, "product_name": name}}
    )
    result = (await resolve(anna)).json()
    if expected:
        assert result["food_ids"][0] == str(built_in_food_id(expected))
    else:
        assert result["type"] == "unknown"


@pytest.mark.parametrize(
    ("brand", "name", "tags", "suggested_category", "suggested_name", "suggested_variant"),
    [
        ("Crazy Wolf", "Crazy Wolf Mango", ["en:energy-drinks"], "drinks", "Crazy Wolf", "Mango"),
        ("VIVIL", "Vivil Classic", ["en:candies", "en:gummies"], "sweets", "VIVIL", "Classic"),
    ],
)
async def test_brand_identity_barcode_suggests_brand_and_category(
    anna: Home,
    respx_mock: respx.Router,
    brand: str,
    name: str,
    tags: list[str],
    suggested_category: str,
    suggested_name: str,
    suggested_variant: str | None,
) -> None:
    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {"brands": brand, "product_name": name, "categories_tags": tags},
        }
    )
    result = (await resolve(anna)).json()
    assert result["type"] == "unknown"
    assert result["suggested_category"] == suggested_category
    assert result["suggested_name"] == suggested_name
    assert result.get("suggested_variant") == suggested_variant


@pytest.mark.parametrize(
    ("code", "key"),
    [
        ("4070765022759", "oat_milk"),
        ("4001513000613", "water"),
        ("4337256765237", "lemon_juice"),
        ("4066447889772", "baby_jar"),  # Bio Tomatengemüse mit Nudeln, was pasta
        ("4018852029526", "baby_porridge"),  # Bebivita Milchbrei
        ("4066447950465", "fruit_pouch"),  # babylove Quetschie, was desserts
        ("4056631001950", "infant_formula"),  # Aptamil Anfangsmilch PRE, was milk
        ("4008638951202", "instant_noodles"),  # was pasta
        ("4021900131546", "potato_salad"),  # was mixed_salad
        ("01416220", "meat_salad"),  # was mixed_salad
        ("26026527", "meat_salad"),  # was the spreads category
        ("4013109011873", "baking_mix"),  # Kathi, was cake through the brand
        ("4020500920154", "canned_herring"),  # Appel, was fish_fillet through the brand
        ("20012472", "salami"),  # en:pork-salami, was pork
        # A species tag says the animal, not the cut: Open Food Facts lists it after en:hams or
        # en:sausages, so on a food it outranked the cold cut.
        ("20126599", "ham"),  # Sunca de porc: en:hams, en:pork; was pork
        ("4305720062267", "sausages"),  # Wiener Würstchen: en:sausages, en:pork; was pork
        ("20001506", "chicken_breast"),  # Hähnchenbrustfilet stays through en:chicken-breasts
        ("2168070000004", "pork"),  # ja! Schweine-Nackensteak, was beef through "Steak"
        ("22148780", "chicken_breast"),  # Hähnchenschnitzel, not pork through "Schnitzel"
        ("4251099601791", "baby_jar"),  # Alete Abendbrei 190g jar, was baby_porridge
        ("4056631002414", "bottled_formula"),  # Aptamil Pre 4x200ml trinkfertig
        ("4056631003411", "bottled_formula"),  # Aptamil ha pre 2x90ml, through the tags' name words
        ("8445290478153", "bottled_formula"),  # BEBA Pre Anfangsmilch 200ml, untagged, by name
        ("4002971244502", "protein_pudding"),  # Ehrmann High Protein Grieß Pudding, untagged
        ("4056489216162", "protein_pudding"),  # Lidl High Protein Pudding, was pudding by brand
        ("4000540020175", "frying_oil"),  # Biskin Reines Pflanzenöl
        ("7640161878952", "olive_oil"),  # Holle olive oil despite the baby brand
        # "Gläschen" alone does not make a dessert a baby jar.
        ("4061458142762", "pudding"),  # Dessert im Gläschen - Praliné
    ],
)
async def test_indexed_barcode_suggests_food_until_household_overrides_it(
    anna: Home, respx_mock: respx.Router, code: str, key: str
) -> None:
    upstream = open_food_facts(respx_mock, code)
    result = (await resolve(anna, code)).json()
    assert result["type"] == "suggested"
    assert result["food_ids"][0] == str(built_in_food_id(key))
    assert result["product"]["name"]

    await anna.send(command("link_barcode", barcode=code, food_id=MILK))
    assert (await resolve(anna, code)).json() == {"type": "known", "food_id": MILK, "variant": None}
    assert not upstream.called


@pytest.mark.parametrize(
    ("code", "suggested_category", "suggested_name"),
    [
        # Stripping Volvic and Capri-Sun leaves varieties starting with non-food brand names.
        ("3057640503368", "drinks", "Volvic Essence"),
        ("4000177170700", "drinks", "Fairy Drink"),
        ("4001929011975", "meat", "Gourmet-Geflügel-Frikadellen"),
        ("4003246075265", "baby_food", "Fleischzubereitung Rind"),
        # Cooked Kasseler is a cold cut although en:pork comes after en:prepared-meats.
        ("20665616", "cold_cuts", "Kasselerbraten, gegart"),
        # Fresh pork tagged only by its species stays meat.
        ("20173913", "meat", "Schweine-Nackensteaks"),
        # Wolf Butterback bakes snacks; Wolf alone is a sausage brand.
        ("2781780000005", "bread", "Dinkelschleife mit Käse"),
    ],
)
async def test_indexed_category_brand_barcode_suggests_category_until_household_overrides_it(
    anna: Home,
    respx_mock: respx.Router,
    code: str,
    suggested_category: str,
    suggested_name: str,
) -> None:
    upstream = open_food_facts(respx_mock, code)
    result = (await resolve(anna, code)).json()
    assert result["type"] == "unknown"
    assert result["suggested_category"] == suggested_category
    assert result["suggested_name"] == suggested_name
    assert result["product"]["name"]
    assert not upstream.called

    await anna.send(command("link_barcode", barcode=code, food_id=MILK))
    assert (await resolve(anna, code)).json() == {"type": "known", "food_id": MILK, "variant": None}
    assert not upstream.called


async def test_a_juice_makers_carrot_is_a_carrot_juice(
    anna: Home, respx_mock: respx.Router
) -> None:
    upstream = open_food_facts(respx_mock, "4015533053849")
    result = (await resolve(anna, "4015533053849")).json()
    assert result["type"] == "suggested"
    assert result["food_ids"][0] == str(built_in_food_id("carrot_juice"))
    assert not upstream.called


@pytest.mark.parametrize(
    "code",
    [
        "4062300419391",  # HiPP Haut und Haar Waschgel
        "4058172458682",  # babylove Feuchtetücher
        "4058172434044",  # babylove Pflegecreme, was cream
    ],
)
async def test_baby_brand_care_products_are_not_baby_food(
    anna: Home, respx_mock: respx.Router, code: str
) -> None:
    open_food_facts(respx_mock, code).respond(json={"status": 0})
    result = (await resolve(anna, code)).json()
    assert result["type"] == "unknown"
    assert result.get("suggested_category") is None


async def test_indexed_barcode_preserves_leading_zeroes(
    anna: Home, respx_mock: respx.Router
) -> None:
    code = "0000448972280"
    upstream = open_food_facts(respx_mock, code)
    assert "naan" in (await resolve(anna, code)).json()["product"]["name"].lower()
    assert not upstream.called


@pytest.mark.parametrize(
    ("brand", "name", "tags"),
    [
        ("Pril", "Pril Zitrone", ["en:lemons"]),
        ("NIVEA", "Nivea Creme", ["en:creams"]),
        ("Lornamead", "CD Milde Seife Avocado", ["en:avocados"]),
        ("Happy End", "Toilettenpapier", ["en:puddings"]),
    ],
)
async def test_non_food_products_never_suggest_food_even_with_bad_tags(
    anna: Home, respx_mock: respx.Router, brand: str, name: str, tags: list[str]
) -> None:
    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {"brands": brand, "product_name": name, "categories_tags": tags},
        }
    )
    result = (await resolve(anna)).json()
    assert result["type"] == "unknown"


async def test_categoryless_retail_barcode_falls_back_to_open_food_facts(
    anna: Home, respx_mock: respx.Router
) -> None:
    # The snapshot has an Elstar variety and weight but no category.
    code = "0398830111257"
    upstream = open_food_facts(respx_mock, code).respond(
        json={"status": 1, "product": {"product_name": "Elstar", "categories_tags": ["en:apples"]}}
    )
    result = (await resolve(anna, code)).json()
    assert upstream.called
    assert result["type"] == "suggested"
    assert result["food_ids"][0] == str(built_in_food_id("apples"))


async def test_categoryless_retail_barcode_keeps_local_hint_on_miss(
    anna: Home, respx_mock: respx.Router
) -> None:
    code = "0398830111257"
    upstream = open_food_facts(respx_mock, code).respond(status_code=404)
    result = (await resolve(anna, code)).json()
    assert upstream.called
    assert result == {
        "type": "unknown",
        "product": {"name": "Elstar Bodensee", "quantity": "1 kg"},
    }


async def test_indexed_clothing_is_not_spaghetti(anna: Home, respx_mock: respx.Router) -> None:
    code = "4337256611305"
    upstream = open_food_facts(respx_mock, code)
    result = (await resolve(anna, code)).json()
    assert result["type"] == "unknown"
    assert "Spaghetti Top" in result["product"]["name"]
    assert not upstream.called


async def test_retired_built_in_food_is_excluded_from_barcode_matching(
    anna: Home, settings: Settings, respx_mock: respx.Router
) -> None:
    retired_id = str(built_in_food_id("retired_umbrella"))
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into foods (id, key, household_id, name_de, name_en, short_de, short_en,"
                " aliases, category, location_kind, shelf_life_days, date_kind, off_categories)"
                " values (:id, 'retired_umbrella', null, 'Alt', 'Old', 'Al', 'Ol', '{}', 'spices',"
                " 'pantry', '{}', 'best_before', :tags)"
            ),
            {"id": retired_id, "tags": ["en:retired-only-tag"]},
        )
    await engine.dispose()

    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Exotic Retired Item",
                "categories_tags": ["en:retired-only-tag"],
            },
        }
    )

    result = (await resolve(anna)).json()
    assert result == {
        "type": "unknown",
        "product": {"name": "Exotic Retired Item", "quantity": None},
    }


async def test_unknown_product_gets_category_fallback_hint_when_category_matches(
    anna: Home, respx_mock: respx.Router, monkeypatch: pytest.MonkeyPatch
) -> None:
    base = load_catalog()
    updated_categories = [
        msgspec.structs.replace(cat, off_categories=["en:exotic-teas"])
        if cat.key == "coffee_tea"
        else cat
        for cat in base.categories
    ]
    monkeypatch.setattr(
        "speis.foods.catalog.load_catalog",
        lambda: msgspec.structs.replace(base, categories=updated_categories),
    )

    open_food_facts(respx_mock).respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Kräuterhaus Hibiskusblüten",
                "brands": "Kräuterhaus",
                "quantity": "45 g",
                "categories_tags": ["en:beverages", "en:exotic-teas"],
            },
        }
    )
    food_result = (await resolve(anna)).json()
    assert food_result == {
        "type": "unknown",
        "product": {"name": "Hibiskusblüten", "quantity": "45 g"},
        "suggested_category": "coffee_tea",
        "suggested_name": "Hibiskusblüten",
    }

    # Non-food products never receive a suggested_category even with matching tags.
    open_food_facts(respx_mock, "96385074").respond(
        json={
            "status": 1,
            "product": {
                "product_name": "Pril Zitrone",
                "brands": "Pril",
                "categories_tags": ["en:exotic-teas"],
            },
        }
    )
    non_food_result = (await resolve(anna, "96385074")).json()
    assert non_food_result == {
        "type": "unknown",
        "product": {"name": "Zitrone", "quantity": None},
    }


@pytest.mark.parametrize(
    "code",
    ["4008298445110", "4043362518321", "4311501070925", "4337256533393", "4337256816823"],
)
async def test_named_nuggets_beat_generic_poultry_and_cold_cuts(anna: Home, code: str) -> None:
    result = (await resolve(anna, code)).json()
    assert result["food_ids"][0] == str(built_in_food_id("chicken_nuggets"))


@pytest.mark.parametrize(
    ("tags", "first"),
    [
        (["en:chickens"], "chicken_nuggets"),
        (["en:chicken-breasts"], "chicken_breast"),
        (["en:chickens", "en:sausages"], "sausages"),
    ],
)
async def test_nugget_name_overrides_only_a_lone_generic_chicken_match(
    anna: Home, respx_mock: respx.Router, tags: list[str], first: str
) -> None:
    open_food_facts(respx_mock).respond(
        json={"status": 1, "product": {"product_name": "Chicken Nuggets", "categories_tags": tags}}
    )
    result = (await resolve(anna)).json()
    assert result["food_ids"][0] == str(built_in_food_id(first))
