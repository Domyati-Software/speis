"""add household count_by_piece override on food_habits

Revision ID: 3e7b1c4a9f52
Revises: 4a9e7c2b1d84
Create Date: 2027-01-09 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "3e7b1c4a9f52"
down_revision: str | Sequence[str] | None = ("4a9e7c2b1d84", "d643f3ca09ab")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("food_habits", sa.Column("count_by_piece", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("food_habits", "count_by_piece")
