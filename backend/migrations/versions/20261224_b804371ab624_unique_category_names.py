"""Consolidate same-name household categories and prevent duplicates."""

from alembic import op

revision = "b804371ab624"
down_revision = "a54d1ef367bc"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("lock table food_categories, foods in share row exclusive mode")
    # Keep one stable key per household and name. The original creation events
    # still resolve any retired keys used by phones that have been offline.
    op.execute("""
        with canonical as (
            select household_id, key,
                   min(key) over (partition by household_id, lower(name)) as keep
            from food_categories
        )
        update foods f set category = c.keep from canonical c
        where f.household_id = c.household_id and f.category = c.key and c.key <> c.keep
    """)
    op.execute("""
        delete from food_categories a using food_categories b
        where a.household_id = b.household_id and lower(a.name) = lower(b.name)
          and a.key > b.key
    """)
    op.execute("""
        create unique index uq_food_categories_household_name
        on food_categories (household_id, lower(name))
    """)


def downgrade() -> None:
    op.drop_index("uq_food_categories_household_name", table_name="food_categories")
