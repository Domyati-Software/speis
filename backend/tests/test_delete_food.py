from uuid import uuid4

import pytest

from tests.conftest import MakeUser
from tests.stock_helpers import CREAM, MILK, Home, command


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


@pytest.mark.parametrize("alias_name", ["Milk", "Vollmilch"])
async def test_only_a_matching_catalog_food_is_allowed(anna: Home, alias_name: str) -> None:
    source = await custom(anna, "Fresh mILK")
    other = await custom(anna, "Fresh milk")
    alias = await custom(anna, alias_name)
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


async def test_migration_requires_compatible_stock_units(anna: Home) -> None:
    source = await custom(anna, "Eggs")
    target = (await foods(anna))[source]["catalog_match_id"]
    await anna.send(anna.add(source, units=2), anna.add(target, units=10, pack_size=10))

    migrate = command("delete_food", food_id=source, replacement_id=target)
    assert (await anna.send(migrate))[0]["reason"] == "incompatible_units"
    assert {(lot["food_id"], lot["units"]) for lot in await anna.lots()} == {
        (source, 2),
        (target, 10),
    }

    await anna.send(command("set_pack_size", food_id=source, pack_size=6))
    assert {(lot["food_id"], lot["units"]) for lot in await anna.lots()} == {
        (source, 12),
        (target, 10),
    }
    assert (await anna.send(migrate))[0]["status"] == "applied"
    assert [(lot["food_id"], lot["units"]) for lot in await anna.lots()] == [(target, 22)]


@pytest.mark.parametrize("stock", [2, 5])
async def test_custom_minimum_and_automatic_list_use_combined_stock(anna: Home, stock: int) -> None:
    source = await custom(anna)
    await anna.send(
        anna.add(MILK, units=stock), command("set_min_quantity", food_id=source, min_quantity=5)
    )

    await anna.send(command("delete_food", food_id=source, replacement_id=MILK))

    assert (await foods(anna))[MILK]["min_quantity"] == 5
    assert [(e["food_id"], e["quantity"], e["auto"]) for e in await anna.shopping()] == (
        [(MILK, 3, True)] if stock == 2 else []
    )


async def test_explicit_catalog_minimum_wins_even_if_equal_to_default(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        command("set_min_quantity", food_id=source, min_quantity=5),
        command("set_min_quantity", food_id=MILK, min_quantity=1),
        command("delete_food", food_id=source, replacement_id=MILK),
    )

    assert source not in await foods(anna)
    assert (await foods(anna))[MILK]["min_quantity"] == 1
    assert [(e["food_id"], e["quantity"]) for e in await anna.shopping()] == [(MILK, 1)]


async def test_migration_preserves_minimum_set_during_stock_check(anna: Home) -> None:
    source = await custom(anna)
    check = command(
        "check_stock",
        food_id=source,
        edits=[{"lot": anna.key(source)}],
        minimum={"previous": 1, "quantity": 5},
    )
    results = await anna.send(
        anna.add(MILK, units=2),
        anna.add(source),
        check,
        command("delete_food", food_id=source, replacement_id=MILK),
    )
    assert all(result["status"] == "applied" for result in results)
    assert (await foods(anna))[MILK]["min_quantity"] == 5
    assert [(e["food_id"], e["quantity"]) for e in await anna.shopping()] == [(MILK, 2)]
    [undo] = await anna.send(command("undo", event_id=check["id"]))
    assert undo["reason"] == "cannot_undo"


async def test_old_minimum_undo_cannot_change_the_catalog_minimum(anna: Home) -> None:
    source = await custom(anna)
    minimum = command("set_min_quantity", food_id=source, min_quantity=2)
    results = await anna.send(
        anna.add(source, units=4),
        command("set_min_quantity", food_id=MILK, min_quantity=3),
        minimum,
        command("delete_food", food_id=source, replacement_id=MILK),
        command("undo", event_id=minimum["id"]),
    )
    assert results[-1]["reason"] == "cannot_undo"
    assert (await foods(anna))[MILK]["min_quantity"] == 3


@pytest.mark.parametrize(
    "action", ["shopping_add", "shopping_set_quantity", "shopping_claim", "shopping_check"]
)
async def test_migration_keeps_automatic_entries_a_member_changed(anna: Home, action: str) -> None:
    source = await custom(anna)
    await anna.send(
        anna.add(MILK, units=5),
        command("set_min_quantity", food_id=source, min_quantity=2),
        command(
            action, food_id=source, **({"quantity": 3} if action == "shopping_set_quantity" else {})
        ),
    )
    [before] = await anna.shopping()
    await anna.send(command("delete_food", food_id=source, replacement_id=MILK))
    [entry] = await anna.shopping()
    assert entry["food_id"] == MILK
    for field in ("quantity", "checked_at", "claimed_by"):
        assert entry[field] == before[field]


async def test_migration_does_not_uncheck_items_in_the_basket(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        command("shopping_add", food_id=source),
        command("shopping_check", food_id=source),
        command("shopping_add", food_id=MILK),
    )
    before = await anna.shopping()
    [result] = await anna.send(command("delete_food", food_id=source, replacement_id=MILK))
    assert result["reason"] == "shopping_conflict"
    assert await anna.shopping() == before


async def test_undo_uses_only_changed_keys_and_deleted_references(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        add := anna.add(MILK, variant="Bio"),
        anna.add(source),
        command("link_barcode", food_id=source, barcode="4006381333931"),
        forget := command("forget_link", source="barcode", key="4006381333931"),
    )
    result = await anna.send(
        command("delete_food", food_id=source, replacement_id=MILK),
        command("undo", event_id=forget["id"]),
        command("undo", event_id=add["id"]),
    )
    assert [r["status"] for r in result] == ["applied", "rejected", "applied"]
    assert result[1]["reason"] == "cannot_undo"
    assert [(lot["food_id"], lot["variant"]) for lot in await anna.lots()] == [(MILK, None)]
    assert await anna.shopping() == []


@pytest.mark.parametrize("requested,expected", [(1, 3), (4, 4)])
async def test_manual_request_counts_toward_the_shortfall(
    anna: Home, requested: int, expected: int
) -> None:
    source = await custom(anna)
    await anna.send(
        command("shopping_add", food_id=MILK, quantity=requested),
        command("set_min_quantity", food_id=source, min_quantity=3),
        command("delete_food", food_id=source, replacement_id=MILK),
    )
    assert [(e["food_id"], e["quantity"], e["auto"]) for e in await anna.shopping()] == [
        (MILK, expected, False)
    ]


async def test_empty_switch_preserves_unrelated_undo_without_creating_demand(anna: Home) -> None:
    source = await custom(anna)
    result = await anna.send(
        add := anna.add(MILK, variant="Bio"),
        command("delete_food", food_id=source, replacement_id=MILK),
        command("undo", event_id=add["id"]),
    )
    assert [r["status"] for r in result] == ["applied", "applied", "applied"]
    assert await anna.lots() == []
    assert await anna.shopping() == []


async def test_plain_delete_blocks_same_batch_undo_of_deleted_stock(anna: Home) -> None:
    source = await custom(anna)
    result = await anna.send(
        anna.add(source),
        command("set_min_quantity", food_id=source, min_quantity=0),
        gone := command("gone", lot=anna.key(source)),
        command("delete_food", food_id=source),
        command("undo", event_id=gone["id"]),
    )
    assert result[3]["status"] == "applied"
    assert result[4]["reason"] == "cannot_undo"
    assert await anna.lots() == []


async def test_manual_variant_stays_manual_after_merging_into_an_automatic_item(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        command("set_min_quantity", food_id=source, min_quantity=2),
        command("shopping_add", food_id=source, variant="Bio", quantity=3),
        command("shopping_set_variant", food_id=source, variant="Bio", new_variant=None),
        anna.add(MILK, units=2),
        command("delete_food", food_id=source, replacement_id=MILK),
    )
    [entry] = await anna.shopping()
    assert (entry["food_id"], entry["quantity"], entry["auto"]) == (MILK, 5, False)


@pytest.mark.parametrize("action", ["shopping_check", "shopping_claim"])
async def test_migration_must_not_lose_remaining_demand(anna: Home, action: str) -> None:
    source = await custom(anna)
    await anna.send(
        command("set_min_quantity", food_id=MILK, min_quantity=5),
        command("shopping_add", food_id=source),
        command(action, food_id=source),
    )
    before = await anna.shopping()
    [result] = await anna.send(command("delete_food", food_id=source, replacement_id=MILK))
    assert result["reason"] == "shopping_conflict"
    assert await anna.shopping() == before
    assert source in await foods(anna)


async def test_a_forgotten_shelf_life_cannot_come_back_after_its_food_is_merged(
    anna: Home,
) -> None:
    source = await custom(anna)
    forget = command("forget_shelf_life", food_id=source, location_id=anna.fridge)
    results = await anna.send(
        anna.add(source, expires_on="2026-12-30"),
        forget,
        command("delete_food", food_id=source, replacement_id=MILK),
        command("undo", event_id=forget["id"]),
    )
    assert results[-1]["reason"] == "cannot_undo"
    assert (await foods(anna))[MILK]["predictions"][anna.fridge]["learned"] is None


async def test_migration_keeps_a_label_when_the_catalog_food_has_only_estimates(anna: Home) -> None:
    source = await custom(anna)
    await anna.send(
        anna.add(estimated=True),
        anna.add(source, date_kind="use_by"),
        command("delete_food", food_id=source, replacement_id=MILK),
    )
    assert (await foods(anna))[MILK]["date_kind"] == "use_by"


async def test_migration_keeps_learned_opened_days_when_target_already_has_habits(
    anna: Home,
) -> None:
    source = await custom(anna)
    await anna.send(
        anna.add(MILK, estimated=True),
        anna.add(source, expires_on="2026-12-20", estimated=True),
        command(
            "open",
            lot=anna.key(source, expires_on="2026-12-20"),
            opened_expires_on="2026-12-07",
        ),
        command(
            "set_expiry",
            lot=anna.key(source, expires_on="2026-12-07"),
            expires_on="2026-12-10",
            date_kind="best_before",
        ),
        command("delete_food", food_id=source, replacement_id=MILK),
    )

    assert (await foods(anna))[MILK]["opened_days"] == 6


async def test_duplicate_custom_foods_can_merge_within_household(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    first = await custom(anna, "Hähnchen  Allronder")
    second = await custom(anna, "hähnchen allronder")
    unrelated = await custom(anna, "Topping Allrounder")
    bens_copy = await custom(ben, "Hähnchen Allronder")

    await anna.send(
        anna.add(first, location_id=anna.pantry, units=1),
        anna.add(second, location_id=anna.pantry, units=2),
        command("shopping_add", food_id=first, quantity=1),
        command("link_barcode", food_id=first, barcode="4006381333931"),
    )

    rejected = await anna.send(
        command("delete_food", food_id=first, replacement_id=first),
        command("delete_food", food_id=first, replacement_id=unrelated),
        command("delete_food", food_id=first, replacement_id=bens_copy),
    )
    assert [r["reason"] for r in rejected] == ["invalid_entry", "invalid_entry", "food_not_found"]

    [merged] = await anna.send(command("delete_food", food_id=first, replacement_id=second))
    assert merged["status"] == "applied"
    catalog = await foods(anna)
    assert first not in catalog
    assert second in catalog
    assert [(lot["food_id"], lot["units"]) for lot in await anna.lots()] == [(second, 3)]
    assert [(entry["food_id"], entry["quantity"]) for entry in await anna.shopping()] == [
        (second, 1)
    ]
    links = (await anna.client.get(f"/api/households/{anna.id}/barcodes")).json()
    assert [link["food_id"] for link in links] == [second]
