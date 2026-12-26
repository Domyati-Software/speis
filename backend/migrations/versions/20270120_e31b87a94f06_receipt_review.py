"""Price notes and a temporary owner for receipt photos during undo."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "e31b87a94f06"
down_revision = "e5a7c1d9b326"
branch_labels = None
depends_on = None

pages = "waiting_receipt_photos"


def upgrade() -> None:
    op.add_column("waiting_receipts", sa.Column("price_note", postgresql.JSONB()))
    op.alter_column(pages, "receipt_id", nullable=True)
    op.add_column(pages, sa.Column("household_id", sa.Uuid()))
    op.add_column(pages, sa.Column("take_id", sa.Uuid()))
    op.add_column(pages, sa.Column("expires_at", sa.DateTime(timezone=True)))
    op.create_foreign_key(
        None,
        pages,
        "events",
        ["household_id", "take_id"],
        ["household_id", "id"],
        ondelete="CASCADE",
    )
    op.create_check_constraint(
        "owner",
        pages,
        "(receipt_id IS NULL) = (take_id IS NOT NULL) AND "
        "(receipt_id IS NULL) = (household_id IS NOT NULL) AND "
        "(receipt_id IS NULL) = (expires_at IS NOT NULL)",
    )
    op.create_index(None, pages, ["expires_at"])
    op.create_index(None, pages, ["household_id", "take_id"])


def downgrade() -> None:
    # The previous schema can only keep pages of receipts still waiting.
    op.execute("DELETE FROM waiting_receipt_photos WHERE receipt_id IS NULL")
    op.drop_constraint(op.f("ck_waiting_receipt_photos_owner"), pages)
    op.drop_constraint(op.f("fk_waiting_receipt_photos_household_id_events"), pages)
    for column in ("expires_at", "take_id", "household_id"):
        op.drop_column(pages, column)
    op.alter_column(pages, "receipt_id", nullable=False)
    op.drop_column("waiting_receipts", "price_note")
