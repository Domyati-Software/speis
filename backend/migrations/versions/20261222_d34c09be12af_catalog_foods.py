"""Move existing household foods onto the corresponding shared catalog records."""

import logging
from collections.abc import Sequence
from uuid import UUID, uuid5

from alembic import op
from sqlalchemy import text

revision: str = "d34c09be12af"
down_revision: str | Sequence[str] | None = "8c4f2b6e1d07"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Frozen migration inputs. The catalog sync following Alembic populates the full
# public catalog metadata. Seed only public values when a referenced target is new.
# Household name, public key, German name, English name, category, location.
FOODS = [
    ("Spaghetti", "spaghetti", "Spaghetti", "Spaghetti", "pantry", "pantry"),
    (
        "Curry Mango Sauce",
        "curry_mango_sauce",
        "Curry-Mango-Soße",
        "Curry mango sauce",
        "sauces",
        "pantry",
    ),
    ("Mortadella", "mortadella", "Mortadella", "Mortadella", "meat", "fridge"),
    (
        "Develey Süß Sauer Soße",
        "sweet_sour_sauce",
        "Süß-Sauer-Soße",
        "Sweet and sour sauce",
        "sauces",
        "pantry",
    ),
    ("Frozen chicken", "frozen_chicken", "TK-Hähnchen", "Frozen chicken", "frozen", "freezer"),
    ("Kürbis", "pumpkin", "Kürbis", "Pumpkin", "vegetables", "pantry"),
    ("Gnocchi", "gnocchi", "Gnocchi", "Gnocchi", "leftovers", "fridge"),
    ("Rocket", "rocket", "Rucola", "Rocket", "vegetables", "fridge"),
    ("ENTRECOTE", "entrecote", "Entrecôte", "Ribeye steak", "meat", "fridge"),
    ("Baguette", "baguette", "Baguette", "Baguette", "bread", "pantry"),
    ("Knoblauch", "garlic", "Knoblauch", "Garlic", "vegetables", "pantry"),
    ("Hot Chilli", "chili", "Chili", "Chili", "vegetables", "fridge"),
    ("Allioli", "aioli", "Aioli", "Aioli", "sauces", "fridge"),
    ("Rösti", "roesti", "Rösti", "Rösti", "frozen", "freezer"),
    ("Butter chicken", "butter_chicken", "Butter Chicken", "Butter chicken", "leftovers", "fridge"),
    (
        "Buttergemüse",
        "buttered_vegetables",
        "Buttergemüse",
        "Buttered vegetables",
        "frozen",
        "freezer",
    ),
    ("Chicken Slices", "chicken_slices", "Hähnchenaufschnitt", "Chicken slices", "meat", "fridge"),
    ("Nutella", "chocolate_spread", "Nussnougatcreme", "Chocolate spread", "spreads", "pantry"),
]


def upgrade() -> None:
    db = op.get_bind()
    # Prevent writes from the previous app container between selecting the rows and retiring them.
    op.execute("""lock table foods, food_habits, food_terms, lots, shopping_entries,
               recipe_ingredients, barcode_aliases, receipt_aliases, events
               in share row exclusive mode""")
    moved = 0
    for name, key, de, en, category, location in FOODS:
        sources = db.execute(
            text(
                "select id, household_id from foods where key is null and lower(trim(name_de))"
                " = lower(:name) order by household_id, id"
            ),
            {"name": name},
        ).all()
        if not sources:
            continue
        target = uuid5(UUID("6f1c7a52-3d0e-4b8e-9a51-0c8f2e7d4b19"), key)
        db.execute(
            text("""
            insert into foods (id, key, name_de, name_en, short_de, short_en,
                               category, location_kind, date_kind)
            values (:target, :key, :de, :en, left(:de, 2), left(:en, 2),
                    :category, :location, 'best_before')
            on conflict (id) do nothing
        """),
            dict(target=target, key=key, de=de, en=en, category=category, location=location),
        )
        if db.scalar(text("select key from foods where id = :id"), {"id": target}) != key:
            raise RuntimeError(f"The shared food ID for {key} is already in use")
        for source, household in sources:
            _move_food(source, target, household)
            moved += 1
    logging.getLogger("alembic.runtime.migration").info(
        "Moved %d household foods to the catalog", moved
    )


def _move_food(source: UUID, target: UUID, household: UUID) -> None:
    db = op.get_bind()
    ids = {"source": source, "target": target, "household": household}
    # Keep both usage counts when this household already used the shared food.
    # Retain its custom preferences and the newer observations at each location.
    db.execute(
        text("""
        update food_habits h set add_count = h.add_count + s.add_count,
          last_added_at = greatest(h.last_added_at, s.last_added_at),
          min_quantity = s.min_quantity, pack_size = coalesce(s.pack_size, h.pack_size),
          default_location_id = coalesce(s.default_location_id, h.default_location_id),
          recent_shelf_lives = case when h.last_added_at > s.last_added_at
            then s.recent_shelf_lives || h.recent_shelf_lives
            else h.recent_shelf_lives || s.recent_shelf_lives end
        from food_habits s where s.food_id = :source and h.food_id = :target
          and h.household_id = s.household_id
    """),
        ids,
    )
    db.execute(
        text("""
        delete from food_habits s using food_habits h where s.food_id = :source
          and h.food_id = :target and s.household_id = h.household_id
    """),
        ids,
    )
    # Unique constraints prevent silently discarding an overlapping lot, list item or
    # recipe ingredient. Any conflict rolls the entire revision back.
    for table in (
        "food_habits",
        "lots",
        "shopping_entries",
        "recipe_ingredients",
        "barcode_aliases",
        "receipt_aliases",
        "events",
    ):
        db.execute(text(f"update {table} set food_id = :target where food_id = :source"), ids)
    # PostgreSQL's jsonb text form has a single space after each colon. Replace only
    # food_id fields in commands and nested undo snapshots. A create_food event has
    # the same UUID as its original food; its command ID must survive for deduplication.
    old_field = f'"food_id": "{source}"'
    new_field = f'"food_id": "{target}"'
    db.execute(
        text("""
        update events set payload = cast(replace(payload::text, :old, :new) as jsonb)
        where household_id = :household and strpos(payload::text, :old) > 0
    """),
        {"old": old_field, "new": new_field, "household": household},
    )
    # Its household search terms cascade. sync-foods rebuilds the public search terms.
    db.execute(text("delete from foods where id = :source and household_id = :household"), ids)


def downgrade() -> None:
    """The catalog identities and their household history remain valid on the older schema."""
