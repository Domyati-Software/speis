"""add per-variant pack sizes on food_habits

Revision ID: 8c2f4e1a6b73
Revises: 3e7b1c4a9f52
Create Date: 2027-01-10 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "8c2f4e1a6b73"
down_revision: str | Sequence[str] | None = "3e7b1c4a9f52"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column(
            "variant_pack_sizes",
            JSONB(),
            server_default="{}",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("food_habits", "variant_pack_sizes")
