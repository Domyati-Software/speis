"""a catalog food can ask for its variety, as spices do

Revision ID: 8c3e5a7d2f41
Revises: 4e8a2c6f1b37
Create Date: 2026-12-18 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "8c3e5a7d2f41"
down_revision: str | Sequence[str] | None = "4e8a2c6f1b37"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "foods",
        sa.Column("needs_variant", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("foods", "needs_variant")
