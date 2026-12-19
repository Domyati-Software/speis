"""a member's other mailboxes count as theirs at the receipt address

Revision ID: 6d1f4b8e2a93
Revises: 9a4c6e8b2d35
Create Date: 2026-12-15 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "6d1f4b8e2a93"
down_revision: str | Sequence[str] | None = "9a4c6e8b2d35"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "receipt_mailboxes",
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("address", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name="fk_receipt_mailboxes_user_id_memberships",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("address = lower(address)", name="lower_case"),
        sa.PrimaryKeyConstraint("household_id", "user_id", "address", name="pk_receipt_mailboxes"),
    )


def downgrade() -> None:
    op.drop_table("receipt_mailboxes")
