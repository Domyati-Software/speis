import asyncio
import importlib
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

from speis.auth.sessions import hash_token
from speis.cli import run_sync_foods
from speis.config import Settings
from speis.foods.catalog import built_in_food_id, load_catalog
from tests.conftest import MakeUser
from tests.mcp_helpers import call_tool, mcp_rpc, pkce_challenge
from tests.stock_helpers import Home, join
from tests.stock_helpers import command as stock_command


def alembic_config(settings: Settings) -> Config:
    config = Config(Path(__file__).parents[1] / "alembic.ini")
    config.attributes["database_url"] = settings.database_url
    config.attributes["configure_logging"] = False
    return config


async def test_indexed_undo_protects_history_written_before_upgrade(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    home = await Home.of(await make_user("Anna"))
    first = stock_command("shopping_add", text="Soap")
    second = stock_command("shopping_add", text="soap")
    await home.send(first, second)
    # Seed with the current API before downgrading removes memberships.shortcut_token.
    await asyncio.to_thread(command.downgrade, config, "b37c4a71d286")
    await asyncio.to_thread(command.upgrade, config, "head")

    [blocked] = await home.send(stock_command("undo", event_id=first["id"]))
    assert blocked["reason"] == "stock_changed"
    assert (await home.shopping())[0]["quantity"] == 2
    results = await home.send(
        stock_command("undo", event_id=second["id"]),
        stock_command("undo", event_id=first["id"]),
    )
    assert [r["status"] for r in results] == ["applied", "applied"]
    assert await home.shopping() == []


async def test_existing_users_get_a_main_household(settings: Settings) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "c7f87d2d2ddf")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into users (id, google_sub, email, display_name, locale) values"
                " (gen_random_uuid(), 'dev:old', 'old@dev.localhost', 'Old Dev', 'en')"
            )
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "select h.name, l.name, m.role from users u"
                " join households h on h.id = u.main_household_id"
                " join memberships m on m.user_id = u.id and m.household_id = h.id"
                " join locations l on l.household_id = h.id order by l.sort_order"
            )
        )
        assert [tuple(row) for row in rows] == [
            ("Old's household", "Fridge", "owner"),
            ("Old's household", "Freezer", "owner"),
            ("Old's household", "Pantry", "owner"),
        ]
    await engine.dispose()


async def test_existing_users_skip_the_welcome_steps(settings: Settings) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "4c2e8a1f6b90")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into households (id, name) values"
                " ('00000000-0000-0000-0000-0000000000a1', 'Old')"
            )
        )
        await connection.execute(
            text(
                "insert into users (id, google_sub, email, display_name, locale,"
                " main_household_id) values ('00000000-0000-0000-0000-0000000000b1',"
                " 'dev:older', 'older@dev.localhost', 'Older', 'en',"
                " '00000000-0000-0000-0000-0000000000a1')"
            )
        )
        await connection.execute(
            text(
                "insert into memberships (user_id, household_id, role, notify_expiry) values"
                " ('00000000-0000-0000-0000-0000000000b1',"
                " '00000000-0000-0000-0000-0000000000a1', 'owner', true)"
            )
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        row = (
            await connection.execute(
                text(
                    "select onboarded_at = created_at, digest_times[1]::text from users"
                    " where google_sub = 'dev:older'"
                )
            )
        ).one()
        assert tuple(row) == (True, "08:00:00")
    await engine.dispose()


async def test_staple_flags_become_minimum_quantities_and_back(settings: Settings) -> None:
    config = alembic_config(settings)
    milk, cream = built_in_food_id("milk"), built_in_food_id("cream")
    engine = create_async_engine(settings.database_url)

    async def habits(column: str) -> dict[Any, Any]:
        async with engine.connect() as connection:
            rows = await connection.execute(text(f"select food_id, {column} from food_habits"))
            return {food_id: value for food_id, value in rows}

    await asyncio.to_thread(command.downgrade, config, "3c7e9a1b5d42")
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into households (id, name) values"
                " ('00000000-0000-0000-0000-0000000000a2', 'Staples')"
            )
        )
        await connection.execute(
            text(
                "insert into food_habits (household_id, food_id, staple) values"
                " ('00000000-0000-0000-0000-0000000000a2', :milk, true),"
                " ('00000000-0000-0000-0000-0000000000a2', :cream, false)"
            ),
            {"milk": milk, "cream": cream},
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    upgraded = await habits("min_quantity")
    await asyncio.to_thread(command.downgrade, config, "3c7e9a1b5d42")
    downgraded = await habits("staple")
    await asyncio.to_thread(command.upgrade, config, "head")
    await engine.dispose()

    assert upgraded == {milk: 1, cream: 0}
    assert downgraded == {milk: True, cream: False}


async def test_the_models_match_the_migrations(settings: Settings) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.upgrade, config, "head")
    await asyncio.to_thread(command.check, config)


async def test_push_subscription_migration_enabled_reminders_for_joined_members(
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "6d1f4b8e2a93")
    engine = create_async_engine(settings.database_url)
    household, owner, joined = (
        "00000000-0000-0000-0000-0000000000a3",
        "00000000-0000-0000-0000-0000000000b3",
        "00000000-0000-0000-0000-0000000000b4",
    )
    async with engine.begin() as connection:
        await connection.execute(
            text("insert into households (id, name) values (:h, 'Shared')"), {"h": household}
        )
        for user, sub in ((owner, "dev:owner"), (joined, "dev:joined")):
            await connection.execute(
                text(
                    "insert into users (id, google_sub, email, display_name, locale,"
                    " main_household_id) values (:u, :sub, :sub, 'Someone', 'en', :h)"
                ),
                {"u": user, "sub": sub, "h": household},
            )
        await connection.execute(
            text(
                "insert into memberships (user_id, household_id, role, notify_expiry) values"
                " (:owner, :h, 'owner', false), (:joined, :h, 'member', false)"
            ),
            {"owner": owner, "joined": joined, "h": household},
        )
    await asyncio.to_thread(command.upgrade, config, "4b9d2f6a8e17")
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("select role, notify_expiry from memberships where household_id = :h"),
            {"h": household},
        )
        assert sorted(tuple(row) for row in rows) == [("member", True), ("owner", False)]
    await engine.dispose()
    await asyncio.to_thread(command.upgrade, config, "head")


async def test_existing_links_keep_who_linked_them_and_count_as_chosen(settings: Settings) -> None:
    config = alembic_config(settings)
    household, anna = "00000000-0000-0000-0000-0000000000a3", "00000000-0000-0000-0000-0000000000b3"
    milk = built_in_food_id("milk")
    await asyncio.to_thread(command.downgrade, config, "2f7a9c3e5b18")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("insert into households (id, name) values (:h, 'Links')"), {"h": household}
        )
        await connection.execute(
            text(
                "insert into users (id, google_sub, email, display_name, locale,"
                " main_household_id) values (:u, 'dev:links', 'links@dev.localhost', 'Links',"
                " 'en', :h)"
            ),
            {"u": anna, "h": household},
        )
        await connection.execute(
            text(
                "insert into memberships (user_id, household_id, role, notify_expiry)"
                " values (:u, :h, 'owner', true)"
            ),
            {"u": anna, "h": household},
        )
        await connection.execute(
            text(
                "insert into receipt_aliases (household_id, text, food_id) values"
                " (:h, 'H-MILCH', :milk), (:h, 'TRAGETASCHE', null)"
            ),
            {"h": household, "milk": milk},
        )
        await connection.execute(
            text(
                "insert into events (id, household_id, user_id, source, kind, payload,"
                " occurred_at) values (gen_random_uuid(), :h, :u, 'app', 'link_receipt_text',"
                " jsonb_build_object('command', jsonb_build_object('text', 'H-MILCH')),"
                " '2026-11-02T10:00:00Z')"
            ),
            {"h": household, "u": anna},
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "select text, name, linked_by::text, linked_at = '2026-11-02T10:00:00Z', picked"
                " from receipt_aliases where household_id = :h order by text"
            ),
            {"h": household},
        )
        assert [tuple(row) for row in rows] == [
            ("H-MILCH", "H-MILCH", anna, True, True),
            ("TRAGETASCHE", "TRAGETASCHE", None, False, True),
        ]
    await engine.dispose()


async def test_old_aldi_links_are_named_by_their_variety_not_their_number(
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    household = "00000000-0000-0000-0000-0000000000a4"
    ham, milk = built_in_food_id("ham"), built_in_food_id("milk")
    await asyncio.to_thread(command.downgrade, config, "2f7a9c3e5b18")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("insert into households (id, name) values (:h, 'Aldi')"), {"h": household}
        )
        await connection.execute(
            text(
                "insert into receipt_aliases (household_id, text, food_id, variant) values"
                " (:h, 'ALDI 317329', :ham, 'MEERSALZSCHINKEN'), (:h, 'ALDI 665935', null, null),"
                " (:h, 'H-MILCH', :milk, 'Fettarm')"
            ),
            {"h": household, "ham": ham, "milk": milk},
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "select text, name, store from receipt_aliases where household_id = :h"
                " order by text"
            ),
            {"h": household},
        )
        assert [tuple(row) for row in rows] == [
            ("ALDI 317329", "MEERSALZSCHINKEN", "aldi"),
            ("ALDI 665935", None, "aldi"),
            ("H-MILCH", "H-MILCH", None),
        ]
    await engine.dispose()


async def test_catalog_promotion_preserves_stock_shopping_and_undo(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    home = await Home.of(await make_user("Anna"))
    target = str(built_in_food_id("spaghetti"))
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as conn:
        # A pre-upgrade installation has never synchronized the new catalog.
        await conn.execute(text("delete from foods where id = :id"), {"id": target})
    custom = stock_command(
        "create_food", name="Spaghetti", category="pantry", location_kind="pantry"
    )
    old = custom["id"]
    add = home.add(old, units=3)
    results = await home.send(
        custom,
        add,
        stock_command("shopping_add", food_id=old, quantity=2),
        stock_command("link_barcode", barcode="4006381333931", food_id=old),
        stock_command(
            "save_recipe",
            recipe_id=str(uuid4()),
            name="Dinner",
            servings=2,
            ingredients=[{"food_id": old, "amount": "200 g"}],
        ),
        stock_command("link_receipt_text", text="PASTA", food_id=old),
    )
    assert all(r["status"] == "applied" for r in results)

    # Seed through the current API before the downgrade removes shopping_entries.variant.
    await asyncio.to_thread(command.downgrade, config, "8c4f2b6e1d07")
    await asyncio.to_thread(command.upgrade, config, "head")
    await run_sync_foods(settings.database_url)

    assert [(lot["food_id"], lot["units"]) for lot in await home.lots()] == [(target, 3)]
    assert [(row["food_id"], row["quantity"]) for row in await home.shopping()] == [(target, 2)]
    async with engine.connect() as conn:
        for table in ("receipt_aliases", "barcode_aliases", "food_habits", "recipe_ingredients"):
            assert str(await conn.scalar(text(f"select food_id from {table}"))) == target
        assert not await conn.scalar(text("select 1 from foods where id = :id"), {"id": old})
        event = (
            await conn.execute(
                text("select food_id, payload from events where id = :id"), {"id": old}
            )
        ).one()
        assert str(event.food_id) == target
        assert event.payload["command"]["id"] == old
    await engine.dispose()
    assert (await home.send(stock_command("undo", event_id=add["id"])))[0]["status"] == "applied"
    assert await home.lots() == []


async def test_food_categories_migration_downgrades_foods_and_events(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    home = await Home.of(await make_user("Anna"))
    create_cat = stock_command("create_category", name="Reiseproviant")
    custom_food = stock_command(
        "create_food", name="Reisemix", category=create_cat["id"], location_kind="pantry"
    )
    cake_food = stock_command(
        "create_food", name="Apfelstrudel", category="cake", location_kind="pantry"
    )
    results = await home.send(create_cat, custom_food, cake_food)
    assert all(r["status"] == "applied" for r in results)

    await asyncio.to_thread(command.downgrade, config, "d34c09be12af")
    engine = create_async_engine(settings.database_url)
    async with engine.connect() as conn:
        categories = (
            await conn.execute(
                text("select id::text, category from foods where id in (:a, :b)"),
                {"a": custom_food["id"], "b": cake_food["id"]},
            )
        ).all()
        assert dict(categories) == {custom_food["id"]: "pantry", cake_food["id"]: "pantry"}
        assert (
            await conn.scalar(text("select count(*) from events where kind = 'create_category'"))
            == 0
        )
        event_cats = (
            await conn.execute(
                text(
                    "select id::text, payload->'command'->>'category'"
                    " from events where id in (:a, :b)"
                ),
                {"a": custom_food["id"], "b": cake_food["id"]},
            )
        ).all()
        assert dict(event_cats) == {custom_food["id"]: "pantry", cake_food["id"]: "pantry"}
        assert await conn.scalar(text("select to_regclass('public.food_categories')")) is None
    await engine.dispose()

    await asyncio.to_thread(command.upgrade, config, "head")


async def test_unique_categories_merge_existing_foods_and_keep_offline_keys(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    home = await Home.of(await make_user("Anna"))
    categories = [stock_command("create_category", name=n) for n in ("Camping", "Festival")]
    foods = [
        stock_command("create_food", name=n, category=c["id"], location_kind="pantry")
        for c, n in zip(categories, ("Mix", "Crackers"), strict=True)
    ]
    assert all(r["status"] == "applied" for r in await home.send(*categories, *foods))
    await asyncio.to_thread(command.downgrade, config, "a54d1ef367bc")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as conn:
        await conn.execute(
            text("update food_categories set name = 'camping' where name = 'Festival'")
        )
        await conn.execute(
            text("""
            update events set payload = jsonb_set(payload, '{command,name}', '"camping"'::jsonb)
            where kind = 'create_category' and payload->'command'->>'name' = 'Festival'
        """)
        )
    await engine.dispose()
    await asyncio.to_thread(command.upgrade, config, "head")
    keep, retired = sorted(c["id"] for c in categories)
    later = stock_command("create_food", name="Trail bar", category=retired, location_kind="pantry")
    assert (await home.send(later))[0]["status"] == "applied"
    body = (await home.client.get(f"/api/households/{home.id}/foods")).json()
    assert [c["key"] for c in body["categories"] if c["name"]["en"].lower() == "camping"] == [keep]
    by_id = {food["id"]: food for food in body["foods"]}
    assert all(by_id[f["id"]]["category"] == keep for f in [*foods, later])


def test_degeneralize_migration_frozen_targets_match_catalog() -> None:
    mod = importlib.import_module("migrations.versions.20261229_9f2a4c7e1b80_degeneralize_foods")
    catalog_by_key = {food.key: food for food in load_catalog().foods}
    for source_key, rules in mod.RULES.items():
        if source_key in mod.RETIRED_UMBRELLA_KEYS:
            assert source_key not in catalog_by_key
        else:
            assert source_key in catalog_by_key
        for rule in rules:
            assert rule.target in mod.TARGET_FOODS, f"Missing {rule.target} in TARGET_FOODS"
            food = catalog_by_key[rule.target]
            name_de, name_en, _, _, category, location, date_kind = mod.TARGET_FOODS[rule.target]
            assert (name_de, name_en, category, location, date_kind) == (
                food.name.de,
                food.name.en,
                food.category,
                food.location,
                food.date_kind,
            )


async def _seed_legacy_umbrellas(conn: AsyncConnection, keys: tuple[str, ...]) -> None:
    # A pre-upgrade database still holds the retired umbrella built-in rows.
    for key in keys:
        await conn.execute(
            text(
                "insert into foods (id, key, name_de, name_en, short_de, short_en,"
                " category, location_kind, date_kind)"
                " values (:id, :key, :key, :key, left(:key, 2), left(:key, 2),"
                " 'pantry', 'pantry', 'best_before')"
                " on conflict (id) do nothing"
            ),
            {"id": built_in_food_id(key), "key": key},
        )


async def test_degeneralize_foods_migrates_spices_drinks_custom_foods_and_aliases(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.upgrade, config, "head")

    engine = create_async_engine(settings.database_url)
    split_targets = [
        "black_pepper",
        "coca_cola",
        "pepsi",
        "fanta",
        "pizza_dough",
        "flammkuchen_dough",
        "shortcrust_dough",
        "yeast_dough",
    ]
    async with engine.begin() as conn:
        # Simulate a pre-upgrade DB before sync-foods has seeded newly split built-in foods
        # while the retired umbrella built-in rows still exist.
        await conn.execute(
            text("delete from foods where id = any(:ids)"),
            {"ids": [built_in_food_id(k) for k in split_targets]},
        )
        await _seed_legacy_umbrellas(conn, ("spices", "soft_drinks"))

    home = await Home.of(await make_user("Anna"))
    spices = str(built_in_food_id("spices"))
    soft_drinks = str(built_in_food_id("soft_drinks"))
    puff_pastry = str(built_in_food_id("puff_pastry"))

    b1, b2, b3, b4 = "4001111000015", "4001111000022", "4001111000039", "4001111000046"
    add_pfeffer = home.add(spices, variant="Pfeffer", unit_price_cents=199)
    results = await home.send(
        add_pfeffer,
        home.add(spices, variant="Pfeffer schwarz"),
        home.add(spices, variant="Sumach"),
        home.add(spices, variant=None),
        home.add(soft_drinks, variant="Coca-Cola Zero"),
        home.add(soft_drinks, variant="Pepsi Max"),
        home.add(soft_drinks, variant="Fanta"),
        home.add(soft_drinks, variant="Bizzl Orange"),
        home.add(puff_pastry, variant="Pizzateig"),
        home.add(puff_pastry, variant="Flammkuchenteig"),
        home.add(puff_pastry, variant="Quicheteig"),
        home.add(puff_pastry, variant="Hefeteig"),
        home.add(puff_pastry, variant=None),
        stock_command("shopping_add", food_id=spices, variant="Pfeffer", quantity=1),
        stock_command("shopping_add", food_id=spices, variant="Pfeffer schwarz", quantity=2),
        stock_command("shopping_add", food_id=spices, variant="sumach", quantity=1),
        stock_command("shopping_add", food_id=soft_drinks, variant="Coca-Cola Zero", quantity=2),
        stock_command("shopping_add", food_id=soft_drinks, variant="Pepsi Max", quantity=1),
        stock_command("shopping_add", food_id=soft_drinks, variant="Fanta", quantity=3),
        stock_command("link_barcode", barcode=b1, food_id=spices, variant="Pfeffer"),
        stock_command("link_barcode", barcode=b2, food_id=spices, variant="Pfeffer schwarz"),
        stock_command("link_barcode", barcode=b3, food_id=soft_drinks, variant="Coca-Cola Zero"),
        stock_command("link_barcode", barcode=b4, food_id=soft_drinks, variant="Pepsi Max"),
        stock_command(
            "link_receipt_text", text="PFEFFER SCHWARZ", food_id=spices, variant="Pfeffer schwarz"
        ),
        stock_command("link_receipt_text", text="PFEFFER", food_id=spices, variant="Pfeffer"),
        stock_command(
            "link_receipt_text", text="BIZZL ORANGE", food_id=soft_drinks, variant="Bizzl Orange"
        ),
    )
    assert all(r["status"] == "applied" for r in results), results

    await asyncio.to_thread(command.downgrade, config, "7c1d8e4a2b31")
    await asyncio.to_thread(command.upgrade, config, "head")
    await run_sync_foods(settings.database_url)

    black_pepper = built_in_food_id("black_pepper")
    coca_cola = built_in_food_id("coca_cola")
    pepsi = built_in_food_id("pepsi")
    fanta = built_in_food_id("fanta")
    pizza_dough = built_in_food_id("pizza_dough")
    flammkuchen_dough = built_in_food_id("flammkuchen_dough")
    shortcrust_dough = built_in_food_id("shortcrust_dough")
    yeast_dough = built_in_food_id("yeast_dough")

    async with engine.connect() as conn:
        custom_rows = (
            await conn.execute(
                text(
                    "select id, name_de, category, location_kind from foods"
                    " where household_id = :h order by name_de"
                ),
                {"h": home.id},
            )
        ).all()
        assert [(r.name_de, r.category, r.location_kind) for r in custom_rows] == [
            ("Bizzl Orange", "drinks", "pantry"),
            ("Sumach", "spices", "pantry"),
        ]
        custom_by_name = {r.name_de: r.id for r in custom_rows}
        sumach_id = custom_by_name["Sumach"]
        bizzl_id = custom_by_name["Bizzl Orange"]

        terms = set(
            await conn.scalars(
                text("select term from food_terms where household_id = :h"), {"h": home.id}
            )
        )
        assert terms == {"sumach", "bizzl orange"}

        lot_pairs = {
            (row.food_id, row.variant)
            for row in await conn.execute(
                text("select food_id, variant from lots where household_id = :h"), {"h": home.id}
            )
        }
        assert lot_pairs == {
            (black_pepper, None),
            (black_pepper, "schwarz"),
            (sumach_id, None),
            (UUID(spices), None),
            (coca_cola, "Zero"),
            (pepsi, "Max"),
            (fanta, None),
            (bizzl_id, None),
            (pizza_dough, None),
            (flammkuchen_dough, None),
            (shortcrust_dough, None),
            (yeast_dough, None),
            (UUID(puff_pastry), None),
        }

        price_pairs = {
            (row.food_id, row.variant, row.unit_price_cents)
            for row in await conn.execute(
                text(
                    "select food_id, variant, unit_price_cents from lot_prices"
                    " where household_id = :h"
                ),
                {"h": home.id},
            )
        }
        assert price_pairs == {(black_pepper, None, 199)}

        shopping_pairs = {
            (row.food_id, row.variant, row.quantity)
            for row in await conn.execute(
                text(
                    "select food_id, variant, quantity from shopping_entries"
                    " where household_id = :h"
                ),
                {"h": home.id},
            )
        }
        assert shopping_pairs == {
            (black_pepper, None, 1),
            (black_pepper, "schwarz", 2),
            (sumach_id, None, 1),
            (coca_cola, "Zero", 2),
            (pepsi, "Max", 1),
            (fanta, None, 3),
        }

        barcode_rows = {
            row.barcode: (row.food_id, row.variant)
            for row in await conn.execute(
                text(
                    "select barcode, food_id, variant from barcode_aliases where household_id = :h"
                ),
                {"h": home.id},
            )
        }
        assert barcode_rows == {
            b1: (black_pepper, None),
            b2: (black_pepper, "schwarz"),
            b3: (coca_cola, "Zero"),
            b4: (pepsi, "Max"),
        }

        receipt_rows = {
            row.text: (row.food_id, row.variant)
            for row in await conn.execute(
                text("select text, food_id, variant from receipt_aliases where household_id = :h"),
                {"h": home.id},
            )
        }
        assert receipt_rows == {
            "PFEFFER": (black_pepper, None),
            "PFEFFER SCHWARZ": (black_pepper, "schwarz"),
            "BIZZL ORANGE": (bizzl_id, None),
        }

        event = (
            await conn.execute(
                text("select food_id, payload from events where household_id = :h and id = :id"),
                {"h": home.id, "id": add_pfeffer["id"]},
            )
        ).one()
        assert event.food_id == black_pepper
        assert event.payload["command"]["food_id"] == str(black_pepper)
        assert event.payload["command"]["variant"] is None

    await engine.dispose()

    await asyncio.to_thread(command.upgrade, config, "head")
    # Undo on a migrated add event must remove the migrated destination lot cleanly.
    undo_result = await home.send(stock_command("undo", event_id=add_pfeffer["id"]))
    assert undo_result[0]["status"] == "applied"
    remaining_pepper = [
        lot
        for lot in await home.lots()
        if lot["food_id"] == str(black_pepper) and lot["variant"] is None
    ]
    assert remaining_pepper == []


async def test_degeneralize_foods_merges_conflicts_and_roundtrips_downgrade(
    make_user: MakeUser, settings: Settings
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.upgrade, config, "head")

    seed_engine = create_async_engine(settings.database_url)
    async with seed_engine.begin() as conn:
        await _seed_legacy_umbrellas(
            conn,
            (
                "spices",
                "oil",
                "tea",
                "herbs",
                "berries",
                "nuts",
                "dried_fruit",
                "melon",
                "beans_can",
                "vinegar",
                "juice",
                "wine",
                "fresh_pasta",
                "cold_cuts",
                "salty_snacks",
                "canned_fruit",
                "canned_vegetables",
                "canned_meal",
                "meat_substitute",
                "salad",
                "cabbage",
            ),
        )
    await seed_engine.dispose()

    home = await Home.of(await make_user("Anna"))
    spices = str(built_in_food_id("spices"))
    oil = str(built_in_food_id("oil"))
    tea = str(built_in_food_id("tea"))
    herbs = str(built_in_food_id("herbs"))
    berries = str(built_in_food_id("berries"))
    nuts = str(built_in_food_id("nuts"))
    dried_fruit = str(built_in_food_id("dried_fruit"))
    melon = str(built_in_food_id("melon"))
    beans_can = str(built_in_food_id("beans_can"))
    vinegar = str(built_in_food_id("vinegar"))
    juice = str(built_in_food_id("juice"))
    wine = str(built_in_food_id("wine"))
    fresh_pasta = str(built_in_food_id("fresh_pasta"))
    cold_cuts = str(built_in_food_id("cold_cuts"))
    salty_snacks = str(built_in_food_id("salty_snacks"))
    canned_fruit = str(built_in_food_id("canned_fruit"))
    canned_vegetables = str(built_in_food_id("canned_vegetables"))
    canned_meal = str(built_in_food_id("canned_meal"))
    meat_substitute = str(built_in_food_id("meat_substitute"))
    salad = str(built_in_food_id("salad"))
    cabbage = str(built_in_food_id("cabbage"))
    black_pepper = str(built_in_food_id("black_pepper"))

    expiry = "2027-06-01"
    destination = home.add(black_pepper, units=2, expires_on=expiry, unit_price_cents=249)
    source = home.add(spices, units=3, expires_on=expiry, variant="Pfeffer", unit_price_cents=199)
    shopping = stock_command("shopping_add", food_id=spices, variant="pepper", quantity=5)
    results = await home.send(
        # Destination lot + shopping entry + two colliding umbrella rows
        destination,
        source,
        home.add(spices, units=4, expires_on=expiry, variant="pepper", unit_price_cents=299),
        stock_command("shopping_add", food_id=black_pepper, quantity=1),
        stock_command("shopping_add", food_id=spices, variant="Pfeffer", quantity=2),
        shopping,
        # Single-target oil for food_habits & food_price_habits migration
        home.add(oil, units=1, variant="Olivenöl", unit_price_cents=799),
        # Coverage across the remaining umbrella categories
        home.add(tea, units=1, variant="Earl Grey"),
        home.add(herbs, units=1, variant="Basilikum"),
        home.add(berries, units=1, variant="Blaubeeren"),
        home.add(nuts, units=1, variant="Walnüsse"),
        home.add(dried_fruit, units=1, variant="Rosinen"),
        home.add(melon, units=1, variant="Wassermelone"),
        home.add(beans_can, units=1, variant="Kichererbsen"),
        home.add(vinegar, units=1, variant="Balsamico"),
        home.add(juice, units=1, variant="Apfelschorle"),
        home.add(wine, units=1, variant="Prosecco"),
        home.add(fresh_pasta, units=1, variant="Spätzle"),
        home.add(cold_cuts, units=1, variant="Putenaufschnitt"),
        home.add(salty_snacks, units=1, variant="Cracker"),
        home.add(salty_snacks, units=1, variant="Sesamstangen"),
        home.add(canned_fruit, units=1, variant="Apfelmus"),
        home.add(canned_vegetables, units=1, variant="Rote Bete"),
        home.add(canned_meal, units=1, variant="Linseneintopf"),
        home.add(meat_substitute, units=1, variant="Veggie-Hack"),
        home.add(salad, units=1, variant="Eisbergsalat"),
        home.add(cabbage, units=1, variant="Rotkohl"),
    )
    assert all(r["status"] == "applied" for r in results)

    await asyncio.to_thread(command.downgrade, config, "7c1d8e4a2b31")
    await asyncio.to_thread(command.upgrade, config, "head")
    await asyncio.to_thread(command.downgrade, config, "7c1d8e4a2b31")
    await asyncio.to_thread(command.upgrade, config, "head")
    await run_sync_foods(settings.database_url)

    engine = create_async_engine(settings.database_url)
    async with engine.connect() as conn:
        pepper_lots = (
            await conn.execute(
                text("select units, variant from lots where household_id = :h and food_id = :f"),
                {"h": home.id, "f": built_in_food_id("black_pepper")},
            )
        ).all()
        assert [(r.units, r.variant) for r in pepper_lots] == [(9, None)]

        pepper_prices = (
            await conn.execute(
                text(
                    "select unit_price_cents from lot_prices"
                    " where household_id = :h and food_id = :f"
                ),
                {"h": home.id, "f": built_in_food_id("black_pepper")},
            )
        ).all()
        assert len(pepper_prices) == 1

        pepper_shopping = (
            await conn.execute(
                text(
                    "select quantity, variant from shopping_entries"
                    " where household_id = :h and food_id = :f"
                ),
                {"h": home.id, "f": built_in_food_id("black_pepper")},
            )
        ).all()
        assert [(r.quantity, r.variant) for r in pepper_shopping] == [(8, None)]

        olive_habit = await conn.scalar(
            text("select add_count from food_habits where household_id = :h and food_id = :f"),
            {"h": home.id, "f": built_in_food_id("olive_oil")},
        )
        assert olive_habit == 1
        olive_price_habit = await conn.scalar(
            text(
                "select recent_unit_prices_cents from food_price_habits"
                " where household_id = :h and food_id = :f"
            ),
            {"h": home.id, "f": built_in_food_id("olive_oil")},
        )
        assert olive_price_habit == [799]

        migrated_food_keys = set(
            await conn.scalars(
                text(
                    "select f.key from lots l join foods f on f.id = l.food_id"
                    " where l.household_id = :h"
                ),
                {"h": home.id},
            )
        )
        assert {
            "black_pepper",
            "olive_oil",
            "black_tea",
            "basil",
            "blueberries",
            "walnuts",
            "raisins",
            "watermelon",
            "chickpeas",
            "balsamic_vinegar",
            "apple_spritzer",
            "sparkling_wine",
            "spaetzle",
            "turkey_slices",
            "crackers",
            "pretzel_sticks",
            "applesauce",
            "beetroot",
            "canned_stew",
            "veggie_mince",
            "iceberg_lettuce",
            "red_cabbage",
        }.issubset(migrated_food_keys)

        sesam_variant = await conn.scalar(
            text(
                "select variant from lots where household_id = :h and food_id = :f"
                " and variant is not null"
            ),
            {"h": home.id, "f": built_in_food_id("pretzel_sticks")},
        )
        assert sesam_variant == "Sesamstangen"
    await engine.dispose()

    # Neither side's original snapshot can safely restore the combined row.
    undos = await home.send(
        *(stock_command("undo", event_id=c["id"]) for c in (destination, source, shopping))
    )
    assert [r["reason"] for r in undos] == ["cannot_undo"] * 3
    assert [lot["units"] for lot in await home.lots() if lot["food_id"] == black_pepper] == [9]
    assert [row["quantity"] for row in await home.shopping() if row["food_id"] == black_pepper] == [
        8
    ]


async def test_reminder_schedule_preserves_the_previous_time_and_last_send(
    make_user: MakeUser, settings: Settings
) -> None:
    await make_user("Anna")
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "5d3b9e1f7a24")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as conn:
        await conn.execute(text("update users set digest_time = '17:35'"))
        await conn.execute(text("update memberships set digest_sent_on = '2026-12-10'"))
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as conn:
        assert await conn.scalar(
            text(
                "select digest_times = array[time '17:35']"
                " and last_digest_slot = timestamp '2026-12-10 17:35'"
                " from users join memberships on memberships.user_id = users.id"
            )
        )
    await engine.dispose()


async def test_expiry_reminder_migration_uses_main_household_instead_of_seeded_flags(
    make_user: MakeUser, settings: Settings
) -> None:
    anna = await Home.of(await make_user("Anna"))
    ben = await Home.of(await make_user("Ben"))
    await join(ben, anna.client)
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "b73cde01f462")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as conn:
        await conn.execute(
            text("update memberships set notify_expiry = true where role = 'member'")
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as conn:
        assert await conn.scalar(text("select bool_and(notify_expiry is null) from memberships"))
    await engine.dispose()

    me = (await anna.client.get("/api/me")).json()
    assert {h["id"]: h["notify_expiry"] for h in me["households"]} == {
        anna.id: True,
        ben.id: False,
    }


async def test_invites_from_before_reusable_links_close_or_last_a_day_at_most(
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "6ce8a042bf57")
    engine = create_async_engine(settings.database_url)
    household, owner, guest = (
        "00000000-0000-0000-0000-0000000000a6",
        "00000000-0000-0000-0000-0000000000b6",
        "00000000-0000-0000-0000-0000000000b7",
    )
    async with engine.begin() as connection:
        await connection.execute(
            text("insert into households (id, name) values (:h, 'Shared')"), {"h": household}
        )
        for user, sub in ((owner, "dev:inviter"), (guest, "dev:guest")):
            await connection.execute(
                text(
                    "insert into users (id, google_sub, email, display_name, locale,"
                    " main_household_id) values (:u, :sub, :sub, 'Someone', 'en', :h)"
                ),
                {"u": user, "sub": sub, "h": household},
            )
        await connection.execute(
            text(
                "insert into memberships (user_id, household_id, role, notify_expiry) values"
                " (:owner, :h, 'owner', true), (:guest, :h, 'member', true)"
            ),
            {"owner": owner, "guest": guest, "h": household},
        )
        await connection.execute(
            text(
                "insert into invites (code_hash, household_id, created_by, expires_at, used_at,"
                " used_by) values"
                " ('used', :h, :owner, now() + interval '5 days', now(), :guest),"
                " ('week', :h, :owner, now() + interval '6 days', null, null),"
                " ('hour', :h, :owner, now() + interval '1 hour', null, null)"
            ),
            {"h": household, "owner": owner, "guest": guest},
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "select convert_from(code_hash, 'UTF8'), expires_at <= now(),"
                " expires_at - now() between interval '23 hours' and interval '24 hours'"
                " from invites where household_id = :h order by 1"
            ),
            {"h": household},
        )
        assert [tuple(row) for row in rows] == [
            ("hour", False, False),
            ("used", True, False),
            ("week", False, True),
        ]
    await engine.dispose()


async def test_existing_default_location_names(settings: Settings) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "6b2d9e4f1a58")
    engine = create_async_engine(settings.database_url)
    household = uuid4()
    async with engine.begin() as connection:
        await connection.execute(
            text("insert into households (id, name) values (:h, 'Shared')"), {"h": household}
        )
        await connection.execute(
            text(
                "insert into locations (id, household_id, name, kind, sort_order) values"
                " (gen_random_uuid(), :h, 'Pantry', 'pantry', 0),"
                " (gen_random_uuid(), :h, 'Kühlschrank', 'fridge', 1),"
                " (gen_random_uuid(), :h, 'Cellar', 'pantry', 2),"
                " (gen_random_uuid(), :h, 'Fridge', 'other', 3),"
                " (gen_random_uuid(), :h, 'Freezer', 'freezer', 4),"
                " (gen_random_uuid(), :h, 'Gefrierfach', 'freezer', 5)"
            ),
            {"h": household},
        )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        flags = await connection.scalars(
            text(
                "select uses_default_name from locations"
                " where household_id = :h order by sort_order"
            ),
            {"h": household},
        )
        assert list(flags) == [True, True, False, False, False, False]
    await engine.dispose()


async def test_recent_add_days_migration_backfills_last_nine_local_days(
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "f8a1c3e5b709")
    engine = create_async_engine(settings.database_url)
    household = uuid4()
    milk = built_in_food_id("milk")
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "insert into households (id, name, timezone)"
                " values (:h, 'Cadence', 'Europe/Berlin')"
            ),
            {"h": household},
        )
        await connection.execute(
            text("insert into food_habits (household_id, food_id) values (:h, :f)"),
            {"h": household, "f": milk},
        )
        # 11 distinct local days in Europe/Berlin (Dec 1 at 23:30Z is Dec 2 local),
        # plus a same-day duplicate and an undone add that must be ignored.
        stamps = [
            ("2026-11-20T10:00:00Z", None),
            ("2026-11-22T10:00:00Z", None),
            ("2026-11-24T10:00:00Z", None),
            ("2026-11-26T10:00:00Z", None),
            ("2026-11-28T10:00:00Z", None),
            ("2026-11-30T10:00:00Z", None),
            ("2026-12-01T23:30:00Z", None),  # 2026-12-02 in Europe/Berlin
            ("2026-12-02T12:00:00Z", None),  # same local day duplicate
            ("2026-12-04T10:00:00Z", None),
            ("2026-12-06T10:00:00Z", None),
            ("2026-12-08T10:00:00Z", None),
            ("2026-12-10T10:00:00Z", None),
            ("2026-12-12T10:00:00Z", uuid4()),  # undone add: ignored
        ]
        for occurred_at, undone_by in stamps:
            await connection.execute(
                text(
                    "insert into events (id, household_id, kind, payload, occurred_at, food_id,"
                    " undone_by) values (gen_random_uuid(), :h, 'add', '{}'::jsonb,"
                    " :at, :f, :undone)"
                ),
                {
                    "h": household,
                    "f": milk,
                    "at": datetime.fromisoformat(occurred_at),
                    "undone": undone_by,
                },
            )
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.connect() as connection:
        days = await connection.scalar(
            text(
                "select recent_add_days from food_habits where household_id = :h and food_id = :f"
            ),
            {"h": household, "f": milk},
        )
        assert days == [
            "2026-11-24",
            "2026-11-26",
            "2026-11-28",
            "2026-11-30",
            "2026-12-02",
            "2026-12-04",
            "2026-12-06",
            "2026-12-08",
            "2026-12-10",
        ]
    await asyncio.to_thread(command.downgrade, config, "f8a1c3e5b709")
    await asyncio.to_thread(command.upgrade, config, "head")
    await engine.dispose()


async def test_notify_check_migration_preserves_existing_opt_outs(
    make_user: MakeUser, settings: Settings
) -> None:
    from zoneinfo import ZoneInfo

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from speis.notifications.reminders import send_due_reminders
    from tests.conftest import FakePush
    from tests.stock_helpers import CREAM, MILK, PUDDING

    anna_main = await Home.of(await make_user("Anna", locale="en"))
    anna_sec_res = await anna_main.client.post("/api/households", json={"name": "Anna Cabin"})
    assert anna_sec_res.status_code == 201
    anna_sec = await Home.of(anna_main.client, anna_sec_res.json()["id"])

    ben_main = await Home.of(await make_user("Ben", locale="en"))
    ben_sec_res = await ben_main.client.post("/api/households", json={"name": "Ben Cabin"})
    assert ben_sec_res.status_code == 201
    ben_sec = await Home.of(ben_main.client, ben_sec_res.json()["id"])

    # Four pre-upgrade states: muted main, untouched secondary, untouched main, opted-in secondary.
    assert (
        await anna_main.client.patch(
            f"/api/households/{anna_main.id}/membership", json={"notify_expiry": False}
        )
    ).status_code == 200
    assert (
        await ben_sec.client.patch(
            f"/api/households/{ben_sec.id}/membership", json={"notify_expiry": True}
        )
    ).status_code == 200

    for home in (anna_main, anna_sec, ben_main, ben_sec):
        await home.send(
            home.add(MILK, expires_on="2027-01-03"),
            home.add(CREAM, expires_on="2027-01-05"),
            home.add(PUDDING, expires_on="2027-01-05"),
        )

    anna_ep = "https://fcm.googleapis.com/fcm/send/phone-anna"
    ben_ep = "https://fcm.googleapis.com/fcm/send/phone-ben"
    for client, ep in ((anna_main.client, anna_ep), (ben_main.client, ben_ep)):
        res = await client.put(
            "/api/me/push-subscriptions",
            json={
                "endpoint": ep,
                "expirationTime": None,
                "keys": {"p256dh": "key-1", "auth": "a1"},
            },
        )
        assert res.status_code == 204

    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "a1b2c3d4e5f6")
    await asyncio.to_thread(command.upgrade, config, "head")

    anna_me = (await anna_main.client.get("/api/me")).json()
    ben_me = (await ben_main.client.get("/api/me")).json()
    assert {h["id"]: (h["notify_expiry"], h["notify_check"]) for h in anna_me["households"]} == {
        anna_main.id: (False, False),
        anna_sec.id: (False, False),
    }
    assert {h["id"]: (h["notify_expiry"], h["notify_check"]) for h in ben_me["households"]} == {
        ben_main.id: (True, True),
        ben_sec.id: (True, True),
    }

    engine = create_async_engine(settings.database_url)
    pushes = FakePush()
    try:
        sent = await send_due_reminders(
            async_sessionmaker(engine),
            datetime(2026, 12, 31, 8, 30, tzinfo=ZoneInfo("Europe/Berlin")),
            pushes,
        )
    finally:
        await engine.dispose()

    assert sent == 2
    assert {(ep, push.url) for ep, push in pushes.sent} == {
        (ben_ep, f"/h/{ben_main.id}/check?unsure=true"),
        (ben_ep, f"/h/{ben_sec.id}/check?unsure=true"),
    }


async def test_only_households_created_after_the_first_check_shipped_get_it(
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "b4d9e2a7c615")
    engine = create_async_engine(settings.database_url)
    insert = text("insert into households (id, name) values (gen_random_uuid(), :name)")
    async with engine.begin() as connection:
        await connection.execute(insert, {"name": "Before"})
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.begin() as connection:
        await connection.execute(insert, {"name": "After"})
        rows = await connection.execute(text("select name, offers_first_check from households"))
        assert {name: offered for name, offered in rows} == {"Before": False, "After": True}
    await engine.dispose()


async def test_mcp_tokens_keep_their_household_across_the_upgrade(
    make_user: MakeUser, settings: Settings
) -> None:
    """Existing rows, tokens the previous version still issues meanwhile, and the way back."""
    config = alembic_config(settings)
    mara, ben = await make_user("Mara"), await make_user("Ben")
    city = await Home.of(mara)
    bens = await Home.of(ben)
    lake = await join(bens, mara)
    mara_id = (await mara.get("/api/me")).json()["id"]
    client_id = (
        await mara.post(
            "/api/oauth/register",
            json={"client_name": "Claude", "redirect_uris": ["https://assistant.example/cb"]},
        )
    ).json()["client_id"]
    verifier = "speis-pkce-verifier-with-sufficient-entropy-0123456789"

    async def issue_as_before(connection: AsyncConnection, name: str, *, revoked: bool) -> None:
        """What the previous version writes for a new token."""
        await connection.execute(
            text(
                "insert into mcp_tokens"
                " (id, household_id, created_by, name, token_hash, token_prefix, revoked_at)"
                " values (gen_random_uuid(), :household, :user, :name, :hash, 'speis_mcp_old',"
                " case when :revoked then now() end)"
            ),
            {
                "household": lake.id,
                "user": mara_id,
                "name": name,
                "hash": hash_token(f"speis_mcp_{name}"),
                "revoked": revoked,
            },
        )

    async def code_as_before(connection: AsyncConnection, code: str) -> None:
        await connection.execute(
            text(
                "insert into mcp_oauth_codes (code_hash, client_id, user_id, household_id,"
                " redirect_uri, code_challenge, expires_at) values (:hash, :client, :user,"
                " :household, 'https://assistant.example/cb', :challenge,"
                " now() + interval '10 minutes')"
            ),
            {
                "hash": hash_token(code),
                "client": client_id,
                "user": mara_id,
                "household": lake.id,
                "challenge": pkce_challenge(verifier),
            },
        )

    async def households_of(token: str) -> list[str]:
        result = await call_tool(mara, token, "list_households")
        return [h["id"] for h in result["structuredContent"]["households"]]

    await asyncio.to_thread(command.downgrade, config, "c7e3a9d1f428")
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await issue_as_before(connection, "before", revoked=False)
        await issue_as_before(connection, "revoked", revoked=True)
        await code_as_before(connection, "code-before")
    await asyncio.to_thread(command.upgrade, config, "head")
    async with engine.begin() as connection:
        await issue_as_before(connection, "meanwhile", revoked=False)
        await code_as_before(connection, "code-meanwhile")

    assert await households_of("speis_mcp_before") == [lake.id]
    assert await households_of("speis_mcp_meanwhile") == [lake.id]
    ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    assert (await mcp_rpc(mara, "speis_mcp_revoked", ping)).status_code == 401
    for code in ("code-before", "code-meanwhile"):
        exchanged = await mara.post(
            "/api/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "client_id": client_id,
                "redirect_uri": "https://assistant.example/cb",
                "code_verifier": verifier,
            },
        )
        assert exchanged.status_code == 200, exchanged.text
        assert await households_of(exchanged.json()["access_token"]) == [lake.id]

    # Two more connections, whose first household the member then loses.
    for name, chosen in (("Both", [lake.id, city.id]), ("Lake only", [lake.id])):
        created = await mara.post(
            f"/api/households/{lake.id}/mcp-tokens", json={"name": name, "household_ids": chosen}
        )
        assert created.status_code == 201, created.text
    removed = await ben.delete(f"/api/households/{lake.id}/members/{mara_id}")
    assert removed.status_code == 204
    await asyncio.to_thread(command.downgrade, config, "c7e3a9d1f428")
    async with engine.connect() as connection:
        kept = await connection.execute(text("select name, household_id::text from mcp_tokens"))
        assert [tuple(row) for row in kept] == [("Both", city.id)]
    await asyncio.to_thread(command.upgrade, config, "head")
    await engine.dispose()
