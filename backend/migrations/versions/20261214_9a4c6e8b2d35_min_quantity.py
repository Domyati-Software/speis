"""a food's minimum quantity replaces the staple flag

Revision ID: 9a4c6e8b2d35
Revises: 3c7e9a1b5d42
Create Date: 2026-12-14 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "9a4c6e8b2d35"
down_revision: str | Sequence[str] | None = "3c7e9a1b5d42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column("min_quantity", sa.Integer(), server_default="1", nullable=False),
    )
    op.execute("update food_habits set min_quantity = case when staple then 1 else 0 end")
    op.create_check_constraint("min_quantity", "food_habits", "min_quantity >= 0")
    op.drop_column("food_habits", "staple")


def downgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column("staple", sa.Boolean(), server_default="true", nullable=False),
    )
    op.execute("update food_habits set staple = min_quantity > 0")
    op.drop_constraint("min_quantity", "food_habits", type_="check")
    op.drop_column("food_habits", "min_quantity")
