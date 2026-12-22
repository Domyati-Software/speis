from typing import Any

import pytest

from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, NOW, SALT, Home, command, join, receipt_pdf

HAM = str(built_in_food_id("ham"))
LINE = "MEERSALZSCHINKEN"
RECEIPT = receipt_pdf("MEERSALZSCHINKEN    2,49 B")
CODE = "4001513000613"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def me(home: Home) -> str:
    return (await home.client.get("/api/me")).json()["id"]


async def receipt_links(home: Home) -> list[dict[str, Any]]:
    response = await home.client.get(f"/api/households/{home.id}/receipts/links")
    assert response.status_code == 200, response.text
    return response.json()


async def barcode_links(home: Home) -> list[dict[str, Any]]:
    response = await home.client.get(f"/api/households/{home.id}/barcodes")
    assert response.status_code == 200, response.text
    return response.json()


async def first_match(home: Home) -> dict[str, Any]:
    return (await home.read_receipt(RECEIPT)).json()["items"][0]["match"]


async def add_from_receipt_as_salt(home: Home) -> dict[str, Any]:
    """What the phone sends when a member keeps the guess salt for the ham line."""
    await home.send(
        home.add(SALT, location_id=home.pantry, variant=LINE, receipt_text=LINE),
        command(
            "link_receipt_text", text=LINE, food_id=SALT, variant=LINE, picked=False, store="rewe"
        ),
    )
    return home.key(SALT, location_id=home.pantry, variant=LINE)


async def test_a_receipt_names_its_store(anna: Home) -> None:
    assert (await anna.read_receipt(RECEIPT)).json()["store"] == "rewe"


async def test_a_lot_remembers_the_line_it_came_from(anna: Home) -> None:
    await add_from_receipt_as_salt(anna)

    [lot] = await anna.lots()
    assert (lot["food_id"], lot["receipt_text"], lot["barcode"]) == (SALT, LINE, None)


async def test_a_kept_guess_is_listed_with_who_kept_it(anna: Home) -> None:
    await add_from_receipt_as_salt(anna)

    [link] = await receipt_links(anna)
    assert link == {
        "text": LINE,
        "name": LINE,
        "store": "rewe",
        "food_id": SALT,
        "variant": LINE,
        "linked_by": await me(anna),
        "linked_at": "2026-12-04T17:30:00Z",
        "picked": False,
    }


async def test_fixing_a_lot_moves_it_to_the_right_food_and_the_next_receipt_knows(
    anna: Home,
) -> None:
    salt = await add_from_receipt_as_salt(anna)

    [result] = await anna.send(command("set_food", lot=salt, food_id=HAM))

    assert result["status"] == "applied"
    [lot] = await anna.lots()
    assert (lot["food_id"], lot["location_id"], lot["variant"]) == (HAM, anna.pantry, LINE)
    assert await first_match(anna) == {"type": "known", "food_id": HAM, "variant": LINE}
    [link] = await receipt_links(anna)
    assert (link["food_id"], link["picked"], link["store"]) == (HAM, True, "rewe")


async def test_undoing_a_fix_brings_back_the_lot_and_the_link(anna: Home) -> None:
    salt = await add_from_receipt_as_salt(anna)
    fix = command("set_food", lot=salt, food_id=HAM)
    await anna.send(fix)

    await anna.send(command("undo", event_id=fix["id"]))

    [lot] = await anna.lots()
    assert lot["food_id"] == SALT
    assert await first_match(anna) == {"type": "known", "food_id": SALT, "variant": LINE}
    [link] = await receipt_links(anna)
    assert (link["food_id"], link["picked"]) == (SALT, False)


async def test_a_line_that_is_not_food_leaves_the_stock_and_is_remembered(anna: Home) -> None:
    salt = await add_from_receipt_as_salt(anna)

    await anna.send(command("set_food", lot=salt, food_id=None))

    assert await anna.lots() == []
    assert await first_match(anna) == {"type": "not_food"}
    stats = (await anna.client.get(f"/api/households/{anna.id}/stats")).json()
    assert stats["this_month"]["thrown_away"] == 0


async def test_fixing_a_scanned_lot_relinks_its_code_and_keeps_the_pack_size(anna: Home) -> None:
    await anna.send(
        anna.add(SALT, barcode=CODE),
        command("link_barcode", barcode=CODE, food_id=SALT, pack_size=6, picked=False),
    )

    await anna.send(command("set_food", lot=anna.key(SALT), food_id=HAM))

    [link] = await barcode_links(anna)
    assert (link["food_id"], link["pack_size"], link["picked"]) == (HAM, 6, True)


async def test_changing_a_receipt_lots_variant_relinks_its_line_and_undo_restores_it(
    anna: Home,
) -> None:
    line = "BIO LEICHTMILCH"
    pdf = receipt_pdf(f"{line}     1,29 B")
    await anna.send(
        anna.add(MILK, variant=line, receipt_text=line),
        command(
            "link_receipt_text", text=line, food_id=MILK, variant=line, picked=False, store="rewe"
        ),
    )

    fix = command("set_variant", lot=anna.key(MILK, variant=line), variant="0,9 %")
    [result] = await anna.send(fix)

    assert result["status"] == "applied"
    assert (await anna.read_receipt(pdf)).json()["items"][0]["match"] == {
        "type": "known",
        "food_id": MILK,
        "variant": "0,9 %",
    }
    [link] = await receipt_links(anna)
    assert (link["food_id"], link["variant"], link["picked"], link["store"]) == (
        MILK,
        "0,9 %",
        True,
        "rewe",
    )

    await anna.send(command("undo", event_id=fix["id"]))

    assert (await anna.read_receipt(pdf)).json()["items"][0]["match"] == {
        "type": "known",
        "food_id": MILK,
        "variant": line,
    }
    [restored] = await receipt_links(anna)
    assert (restored["variant"], restored["picked"]) == (line, False)


async def test_changing_a_scanned_lots_variant_relinks_its_code_and_keeps_pack_size(
    anna: Home,
) -> None:
    await anna.send(
        anna.add(MILK, barcode=CODE),
        command("link_barcode", barcode=CODE, food_id=MILK, pack_size=6, picked=False),
    )

    await anna.send(command("set_variant", lot=anna.key(MILK), variant="0,9 %"))

    [link] = await barcode_links(anna)
    assert (link["food_id"], link["variant"], link["pack_size"], link["picked"]) == (
        MILK,
        "0,9 %",
        6,
        True,
    )


async def test_a_scanned_lot_that_is_not_food_forgets_its_code(anna: Home) -> None:
    await anna.send(
        anna.add(SALT, barcode=CODE), command("link_barcode", barcode=CODE, food_id=SALT)
    )

    await anna.send(command("set_food", lot=anna.key(SALT), food_id=None))

    assert await barcode_links(anna) == []


async def test_a_lot_added_by_hand_changes_food_and_links_nothing(anna: Home) -> None:
    await anna.send(anna.add(SALT))

    await anna.send(command("set_food", lot=anna.key(SALT), food_id=HAM))

    assert [lot["food_id"] for lot in await anna.lots()] == [HAM]
    assert await barcode_links(anna) == []
    assert await receipt_links(anna) == []


async def test_a_fix_to_a_food_the_household_cannot_see_is_rejected(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    own = command("create_food", name="Bens Wurst", category="meat", location_kind="fridge")
    await ben.send(own)
    salt = await add_from_receipt_as_salt(anna)

    [result] = await anna.send(command("set_food", lot=salt, food_id=own["id"]))

    assert result == {"id": result["id"], "status": "rejected", "reason": "food_not_found"}


async def test_forgetting_a_line_asks_again_and_undo_remembers_it(anna: Home) -> None:
    await add_from_receipt_as_salt(anna)
    forget = command("forget_link", source="receipt_line", key=LINE.lower())

    await anna.send(forget)
    forgotten = await first_match(anna)
    await anna.send(command("undo", event_id=forget["id"]))

    assert forgotten["type"] == "suggested"
    assert await first_match(anna) == {"type": "known", "food_id": SALT, "variant": LINE}
    assert [link["picked"] for link in await receipt_links(anna)] == [False]


async def test_undoing_a_relinked_receipt_variant_restores_the_previous_link(anna: Home) -> None:
    await add_from_receipt_as_salt(anna)
    relink = command(
        "link_receipt_text",
        text=LINE,
        food_id=SALT,
        variant="Bio Leichtmilch 0,9 % Fett",
        picked=True,
    )

    await anna.send(relink)
    assert await first_match(anna) == {
        "type": "known",
        "food_id": SALT,
        "variant": "Bio Leichtmilch 0,9 % Fett",
    }

    [result] = await anna.send(command("undo", event_id=relink["id"]))
    assert result["status"] == "applied"
    assert await first_match(anna) == {"type": "known", "food_id": SALT, "variant": LINE}
    assert [link["picked"] for link in await receipt_links(anna)] == [False]


async def test_undoing_a_relinked_barcode_restores_the_previous_link(anna: Home) -> None:
    await anna.send(command("link_barcode", barcode=CODE, food_id=SALT, variant="Fein"))
    relink = command("link_barcode", barcode=CODE, food_id=MILK, variant="0,9 %")

    await anna.send(relink)
    [changed] = await barcode_links(anna)
    assert (changed["food_id"], changed["variant"]) == (MILK, "0,9 %")

    [result] = await anna.send(command("undo", event_id=relink["id"]))
    assert result["status"] == "applied"
    [restored] = await barcode_links(anna)
    assert (restored["food_id"], restored["variant"]) == (SALT, "Fein")


async def test_forgetting_a_code(anna: Home) -> None:
    await anna.send(command("link_barcode", barcode=CODE, food_id=SALT))

    await anna.send(command("forget_link", source="barcode", key=CODE))

    assert await barcode_links(anna) == []


async def test_the_last_member_to_link_is_the_one_listed(anna: Home, make_user: MakeUser) -> None:
    ben = await join(anna, await make_user("Ben"))
    await anna.send(command("link_barcode", barcode=CODE, food_id=SALT, picked=False))

    await ben.send(command("link_barcode", barcode=CODE, food_id=MILK, occurred_at=NOW))

    [link] = await barcode_links(anna)
    assert (link["food_id"], link["linked_by"], link["picked"]) == (MILK, await me(ben), True)


async def test_linking_a_barcode_is_never_a_guess(anna: Home) -> None:
    await anna.send(command("link_barcode", barcode=CODE, food_id=SALT, picked=False))

    [link] = await barcode_links(anna)
    assert (link["food_id"], link["picked"]) == (SALT, True)


async def test_an_add_from_a_code_that_is_no_barcode_is_added_without_it(anna: Home) -> None:
    [result] = await anna.send(anna.add(barcode="12345"))

    [lot] = await anna.lots()
    assert (result["status"], lot["barcode"]) == ("applied", None)


async def test_an_add_keeps_a_receipt_line_as_its_key(anna: Home) -> None:
    await anna.send(anna.add(receipt_text="meersalz  schinken"))

    [lot] = await anna.lots()
    assert lot["receipt_text"] == "MEERSALZ SCHINKEN"


async def test_an_aldi_line_is_never_named_by_its_article_number(anna: Home) -> None:
    await anna.send(
        command("link_receipt_text", text="ALDI 317329", food_id=HAM, name=LINE, store="aldi"),
        command("link_receipt_text", text="ALDI 402113", food_id=MILK, name="402113"),
        command("link_receipt_text", text="ALDI 665935", food_id=None),
        command("link_receipt_text", text="H-MILCH", food_id=MILK),
    )

    names = {link["text"]: link["name"] for link in await receipt_links(anna)}
    assert names == {
        "ALDI 317329": LINE,
        "ALDI 402113": None,
        "ALDI 665935": None,
        "H-MILCH": "H-MILCH",
    }


async def test_the_households_rucola_link_wins_on_a_new_receipt(anna: Home) -> None:
    own = command("create_food", name="Rucola", category="vegetables", location_kind="fridge")
    await anna.send(own, command("link_receipt_text", text="RUCOLA BIO", food_id=own["id"]))

    receipt = (await anna.read_receipt(receipt_pdf("RUCOLA BIO    2,49 B"))).json()
    assert receipt["items"][0]["match"]["food_id"] == own["id"]


@pytest.mark.parametrize(
    ("printed", "key"),
    [
        ("BAUERNSCHINKEN", "ham"),
        ("BIO TOMATEN GESCHAELT", "canned_tomatoes"),
        ("GEHACKTE TOMATEN 400G", "canned_tomatoes"),
    ],
)
async def test_new_compounds_and_preparations(anna: Home, printed: str, key: str) -> None:
    receipt = (await anna.read_receipt(receipt_pdf(f"{printed}    2,49 B"))).json()
    assert receipt["items"][0]["match"]["food_ids"][0] == str(built_in_food_id(key))


async def test_branded_flavour_keeps_household_matches_without_suggesting_fruit(anna: Home) -> None:
    pdf = receipt_pdf("SMIRNOFF APFEL    2,49 B")
    first = (await anna.read_receipt(pdf)).json()["items"][0]
    assert first["match"]["type"] == "unknown"

    drink = command("create_food", name="Smirnoff Apfel", category="drinks", location_kind="fridge")
    await anna.send(drink)
    second = (await anna.read_receipt(pdf)).json()["items"][0]
    assert second["match"]["food_ids"] == [drink["id"]]

    await anna.send(command("link_receipt_text", text=first["text"], food_id=drink["id"]))
    linked = (await anna.read_receipt(pdf)).json()["items"][0]
    assert linked["match"]["food_id"] == drink["id"]
