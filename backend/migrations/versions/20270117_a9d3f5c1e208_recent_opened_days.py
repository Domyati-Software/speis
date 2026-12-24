"""Remember how long a household's foods keep once opened.

Revision ID: a9d3f5c1e208
Revises: e5b1d7c94a26
Create Date: 2027-01-17 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a9d3f5c1e208"
down_revision: str | Sequence[str] | None = "e5b1d7c94a26"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column("recent_opened_days", postgresql.JSONB(), server_default="[]", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("food_habits", "recent_opened_days")
