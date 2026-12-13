"""add household-learned date_kind override on food_habits

Revision ID: 6b8d2f4e9a10
Revises: 2a4e8c6f1d93
Create Date: 2026-12-31 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "6b8d2f4e9a10"
down_revision: str | Sequence[str] | None = "2a4e8c6f1d93"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("food_habits", sa.Column("date_kind", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_food_habits_date_kind",
        "food_habits",
        "date_kind is null or date_kind in ('use_by', 'best_before')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_food_habits_date_kind", "food_habits", type_="check")
    op.drop_column("food_habits", "date_kind")
