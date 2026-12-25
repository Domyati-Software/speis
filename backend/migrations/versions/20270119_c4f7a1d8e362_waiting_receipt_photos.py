"""The photo of a waiting receipt that was read incompletely, one row per page, and the total the
receipt prints, to show beside what is missing.

A page goes with its receipt, however that ends. The previous app version neither reads nor writes
the table and the column. Its receipts, and those already waiting, have no photo and no total.

Revision ID: c4f7a1d8e362
Revises: d2a6f9c3b471
Create Date: 2027-01-19 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c4f7a1d8e362"
down_revision: str | Sequence[str] | None = "d2a6f9c3b471"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("waiting_receipts", sa.Column("total_cents", sa.Integer(), nullable=True))
    op.create_table(
        "waiting_receipt_photos",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("receipt_id", sa.Uuid(), nullable=False),
        sa.Column("page", sa.Integer(), nullable=False),
        sa.Column("boxes", postgresql.JSONB(), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(
            ["receipt_id"],
            ["waiting_receipts.id"],
            name=op.f("fk_waiting_receipt_photos_receipt_id_waiting_receipts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_waiting_receipt_photos")),
        sa.UniqueConstraint("receipt_id", "page", name="uq_waiting_receipt_photos_page"),
    )


def downgrade() -> None:
    op.drop_table("waiting_receipt_photos")
    op.drop_column("waiting_receipts", "total_cents")
