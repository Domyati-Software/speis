from uuid import uuid4

import pytest

from tests.conftest import MakeUser
from tests.stock_helpers import CREAM, MILK, Home, command


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def custom(home: Home, name: str = " Milch ") -> str:
    create = command("create_food", name=name, category="dairy", location_kind="fridge")
    await home.send(create)
    return create["id"]


async def foods(home: Home) -> dict:
    response = await home.client.get(f"/api/households/{home.id}/foods")
    return {f["id"]: f for f in response.json()["foods"]}


async def test_delete_is_household_scoped_and_removes_search_terms(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    source = await custom(anna, "Hafertrunk")
    remove = command("delete_food", food_id=source)
    assert (await ben.send(remove))[0]["reason"] == "food_not_found"
    assert source in await foods(anna)
    assert (await anna.send(command("delete_food", food_id=MILK)))[0]["reason"] == "food_not_found"
    assert (await anna.send(remove))[0]["status"] == "applied"
    assert (await anna.send(remove))[0]["status"] == "duplicate"
    assert source not in await foods(anna)
    search = await anna.client.get(f"/api/households/{anna.id}/foods/search?q=Hafertrunk")
    assert source not in [f["id"] for f in search.json()]


async def test_only_a_matching_catalog_food_is_allowed(anna: Home) -> None:
    source = await custom(anna, "mILK")
    other = await custom(anna, "Milk")
    alias = await custom(anna, "Vollmilch")
    catalog = await foods(anna)
    assert catalog[source]["catalog_match_id"] == MILK
    assert catalog[alias]["catalog_match_id"] is None
    results = await anna.send(
        command("delete_food", food_id=source, replacement_id=other),
        command("delete_food", food_id=source, replacement_id=CREAM),
        command("delete_food", food_id=alias, replacement_id=MILK),
    )
    assert [r["reason"] for r in results] == ["invalid_entry"] * 3
    assert source in await foods(anna)


async def test_migration_combines_lots_and_list_and_keeps_history_and_links(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        original := anna.add(units=2, unit_price_cents=95),
        added := anna.add(source, units=3, unit_price_cents=95),
        anna.add(source, variant="Bio", unit_price_cents=100),
        command("shopping_add", food_id=source),
        command("shopping_add", food_id=MILK, quantity=2),
        command("link_barcode", food_id=source, barcode="4006381333931"),
        command("link_receipt_text", food_id=source, text="MILCH"),
        command(
            "save_recipe",
            recipe_id=str(uuid4()),
            name="Kakao",
            servings=2,
            ingredients=[{"food_id": source, "amount": "1 l"}],
        ),
    )
    assert (await anna.send(command("delete_food", food_id=source)))[0]["reason"] == "food_in_use"
    migrate = command("delete_food", food_id=source, replacement_id=MILK)
    assert (await anna.send(migrate))[0]["status"] == "applied"
    assert (await anna.send(migrate))[0]["status"] == "duplicate"
    results = await anna.send(
        command("undo", event_id=added["id"]),
        command("undo", event_id=original["id"]),
        command("gone", lot=anna.key(source)),
    )
    assert [r["reason"] for r in results] == ["cannot_undo", "cannot_undo", "food_not_found"]
    assert {(lot["food_id"], lot["variant"], lot["units"]) for lot in await anna.lots()} == {
        (MILK, None, 5),
        (MILK, "Bio", 1),
    }
    assert [(e["food_id"], e["quantity"]) for e in await anna.shopping()] == [(MILK, 3)]
    catalog = await foods(anna)
    assert source not in catalog
    assert catalog[MILK]["add_count"] == 3
    base = f"/api/households/{anna.id}"
    for path in ("barcodes", "receipts/links"):
        assert (await anna.client.get(f"{base}/{path}")).json()[0]["food_id"] == MILK
    recipes = (await anna.client.get(f"{base}/recipes")).json()
    assert recipes[0]["ingredients"] == [{"food_id": MILK, "amount": "1 l", "staple": False}]
    events = (await anna.client.get(f"{base}/events?food_id={MILK}")).json()["events"]
    assert added["id"] in [e["id"] for e in events]


async def test_shared_recipe_blocks_deletion_and_migration_without_changing_stock(
    anna: Home,
) -> None:
    source = await custom(anna)
    await anna.send(
        command(
            "save_recipe",
            recipe_id=str(uuid4()),
            name="Kakao",
            servings=2,
            ingredients=[{"food_id": source}, {"food_id": MILK}],
        ),
    )
    assert (await anna.send(command("delete_food", food_id=source)))[0]["reason"] == "food_in_use"
    await anna.send(anna.add(source))
    migration = command("delete_food", food_id=source, replacement_id=MILK)
    assert (await anna.send(migration))[0]["reason"] == "recipe_conflict"
    assert (await anna.lots())[0]["food_id"] == source
