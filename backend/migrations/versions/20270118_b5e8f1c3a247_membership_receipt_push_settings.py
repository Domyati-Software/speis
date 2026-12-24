"""Add per-member receipt notification and automatic eBon silent push settings.

Revision ID: b5e8f1c3a247
Revises: a4c7d2e9b153
Create Date: 2027-01-18 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b5e8f1c3a247"
down_revision: str | Sequence[str] | None = "a4c7d2e9b153"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("notify_receipts", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column(
            "receipt_push_silent", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_column("memberships", "receipt_push_silent")
    op.drop_column("memberships", "notify_receipts")
