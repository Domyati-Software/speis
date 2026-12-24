from sqlalchemy import case, delete, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodReferencePrice, FoodTerm
from speis.foods.catalog import RETIRED_CATEGORIES, Catalog, tile_label
from speis.foods.terms import insert_terms


async def sync_foods(db: AsyncSession, catalog: Catalog) -> int:
    """Upserts the built-in foods, DE reference prices, and search terms, and moves households' own
    foods out of retired categories."""
    categories = {c.key: c for c in catalog.categories}
    rows = [
        {
            "id": food.id,
            "key": food.key,
            "household_id": None,
            "name_de": food.name.de,
            "name_en": food.name.en,
            "short_de": food.short.de if food.short else tile_label(food.name.de),
            "short_en": food.short.en if food.short else tile_label(food.name.en),
            "aliases": food.aliases,
            "category": food.category,
            "location_kind": food.location,
            "shelf_life_days": {
                kind: days
                for kind, days in (
                    ("fridge", food.shelf_life_days.fridge),
                    ("freezer", food.shelf_life_days.freezer),
                    ("pantry", food.shelf_life_days.pantry),
                )
                if days is not None
            },
            "opened_days": food.opened_days,
            "date_kind": food.date_kind,
            "off_categories": food.off_categories,
            "off_name_words": food.off_name_words,
            "variants": food.variants,
            "needs_variant": food.needs_variant,
            "pack_size": food.pack_size,
        }
        for food in catalog.foods
    ]
    statement = insert(Food).values(rows)
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[Food.id],
            set_={
                column: statement.excluded[column]
                for column in rows[0]
                if column not in ("id", "household_id")
            },
            where=Food.household_id.is_(None),
        )
    )
    # At every start, as the version before may still create foods while this one starts.
    await db.execute(
        update(Food)
        .where(Food.category.in_(RETIRED_CATEGORIES))
        .values(category=case(RETIRED_CATEGORIES, value=Food.category))
    )
    price_rows = [
        {
            "food_id": food.id,
            "country": "DE",
            "currency": "EUR",
            "unit_price_cents": food.avg_price_cents
            if food.avg_price_cents is not None
            else categories[food.category].avg_price_cents,
            "source": "catalog",
        }
        for food in catalog.foods
    ]
    price_stmt = insert(FoodReferencePrice).values(price_rows)
    await db.execute(
        price_stmt.on_conflict_do_update(
            index_elements=[FoodReferencePrice.food_id, FoodReferencePrice.country],
            set_={
                "currency": price_stmt.excluded.currency,
                "unit_price_cents": price_stmt.excluded.unit_price_cents,
            },
            where=FoodReferencePrice.source == "catalog",
        )
    )
    await db.execute(delete(FoodTerm).where(FoodTerm.household_id.is_(None)))
    await insert_terms(
        db,
        None,
        (
            (food.id, term)
            for food in catalog.foods
            for term in (food.name.de, food.name.en, *food.aliases)
        ),
    )
    return len(rows)
