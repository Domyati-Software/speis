"""Add household food icon override column to food_habits.

Revision ID: 7e3c5a1b9f42
Revises: d643f3ca09ab
Create Date: 2027-01-09 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "7e3c5a1b9f42"
down_revision: str | Sequence[str] | None = "d643f3ca09ab"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("food_habits", sa.Column("icon", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("food_habits", "icon")
