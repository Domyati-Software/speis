"""households get a receipt address, and receipts that arrive by email wait for review

Revision ID: 8b3f5d7a9c21
Revises: 5e8a2c4f6b13
Create Date: 2026-12-12 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "8b3f5d7a9c21"
down_revision: str | Sequence[str] | None = "5e8a2c4f6b13"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("households", sa.Column("receipt_address", sa.Text(), nullable=True))
    op.create_unique_constraint("uq_households_receipt_address", "households", ["receipt_address"])
    op.create_table(
        "waiting_receipts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("store", sa.Text(), nullable=False),
        sa.Column("lines", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("missing", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name="fk_waiting_receipts_household_id_households",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_waiting_receipts"),
    )
    op.create_index("ix_waiting_receipts_household_id", "waiting_receipts", ["household_id"])


def downgrade() -> None:
    op.drop_table("waiting_receipts")
    op.drop_constraint("uq_households_receipt_address", "households", type_="unique")
    op.drop_column("households", "receipt_address")
