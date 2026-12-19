"""a household notes when a member's mail first reached its receipt address

Revision ID: 4e8a2c6f1b37
Revises: 4b9d2f6a8e17
Create Date: 2026-12-17 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "4e8a2c6f1b37"
down_revision: str | Sequence[str] | None = "4b9d2f6a8e17"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "households", sa.Column("receipt_mail_at", sa.DateTime(timezone=True), nullable=True)
    )
    # A household with a receipt waiting or a forwarding confirmation has had mail already.
    op.execute(
        """
        update households set receipt_mail_at = first.at
        from (
            select household_id, min(received_at) as at from (
                select household_id, received_at from waiting_receipts
                union all
                select household_id, received_at from forwarding_confirmations
            ) as mail
            group by household_id
        ) as first
        where households.id = first.household_id
        """
    )


def downgrade() -> None:
    op.drop_column("households", "receipt_mail_at")
