"""Add optional variant to shopping_entries so households can list specific varieties."""

import sqlalchemy as sa
from alembic import op

revision = "7c1d8e4a2b31"
down_revision = "7b0e13c6a9f2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("shopping_entries", sa.Column("variant", sa.Text(), nullable=True))
    op.create_check_constraint(
        "variant_requires_food",
        "shopping_entries",
        "variant is null or food_id is not null",
    )
    op.drop_index("uq_shopping_entries_food", table_name="shopping_entries")
    op.create_index(
        "uq_shopping_entries_food",
        "shopping_entries",
        ["household_id", "food_id", "variant"],
        unique=True,
        postgresql_nulls_not_distinct=True,
        postgresql_where=sa.text("food_id is not null"),
    )


def downgrade() -> None:
    op.execute(
        "update shopping_entries s set quantity = merged.quantity from ("
        " select min(id::text)::uuid as id, sum(quantity) as quantity from shopping_entries"
        " where food_id is not null"
        " group by household_id, food_id having count(*) > 1"
        ") merged where s.id = merged.id"
    )
    op.execute(
        "delete from shopping_entries s using shopping_entries keep"
        " where s.food_id is not null and keep.food_id is not null"
        " and s.household_id = keep.household_id and s.food_id = keep.food_id"
        " and s.id::text > keep.id::text"
    )
    op.drop_index("uq_shopping_entries_food", table_name="shopping_entries")
    op.create_index(
        "uq_shopping_entries_food",
        "shopping_entries",
        ["household_id", "food_id"],
        unique=True,
        postgresql_where=sa.text("food_id is not null"),
    )
    op.drop_constraint(
        op.f("ck_shopping_entries_variant_requires_food"),
        "shopping_entries",
        type_="check",
    )
    op.drop_column("shopping_entries", "variant")
