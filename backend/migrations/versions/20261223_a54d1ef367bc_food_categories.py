"""Store household food categories."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a54d1ef367bc"
down_revision: str | Sequence[str] | None = "d34c09be12af"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LEGACY_CATEGORIES = (
    "'dairy', 'cheese', 'meat', 'fish', 'vegetables', 'fruit', 'bread', 'frozen', 'leftovers', "
    "'pantry', 'spices', 'canned', 'spreads', 'sauces', 'snacks', 'drinks', 'petfood'"
)


def upgrade() -> None:
    op.create_table(
        "food_categories",
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name="fk_food_categories_household_id_households",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("household_id", "key", name="pk_food_categories"),
    )


def downgrade() -> None:
    op.execute(f"update foods set category = 'pantry' where category not in ({LEGACY_CATEGORIES})")
    op.execute("delete from events where kind = 'create_category'")
    op.execute(
        f"update events"
        f" set payload = jsonb_set(payload, '{{command,category}}', '\"pantry\"'::jsonb)"
        f" where kind = 'create_food'"
        f" and payload->'command'->>'category' not in ({LEGACY_CATEGORIES})"
    )
    op.drop_table("food_categories")
