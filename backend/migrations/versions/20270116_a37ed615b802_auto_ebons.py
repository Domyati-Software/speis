"""Opt-in eBon imports and per-member dismissal."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a37ed615b802"
down_revision = "d2f8b6a4c913"


def upgrade() -> None:
    op.add_column(
        "households",
        sa.Column("auto_add_ebons", sa.Boolean(), server_default="false", nullable=False),
    )
    op.create_table(
        "ebon_imports",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column(
            "household_id",
            sa.UUID(),
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("store", sa.Text(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("upload_digest", sa.LargeBinary(), nullable=False),
        sa.Column("content_digest", sa.LargeBinary(), nullable=False),
        sa.Column("items", JSONB(), nullable=False),
        sa.Column("seen", sa.ARRAY(sa.UUID()), nullable=False),
        sa.Column("undone", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("household_id", "upload_digest"),
    )


def downgrade() -> None:
    op.drop_table("ebon_imports")
    op.drop_column("households", "auto_add_ebons")
