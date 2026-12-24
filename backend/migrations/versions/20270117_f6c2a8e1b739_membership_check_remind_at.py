"""Let a member ask for one fridge check reminder at a time they choose.

Revision ID: f6c2a8e1b739
Revises: e5b1d7c94a26
Create Date: 2027-01-17 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "f6c2a8e1b739"
down_revision: str | Sequence[str] | None = "e5b1d7c94a26"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "memberships", sa.Column("check_remind_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("memberships", "check_remind_at")
