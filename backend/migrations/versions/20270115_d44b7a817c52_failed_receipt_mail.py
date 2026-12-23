"""Keep only the reason and arrival of failed household receipt mail."""

import sqlalchemy as sa
from alembic import op

revision = "d44b7a817c52"
down_revision = "d2f8b6a4c913"


def upgrade() -> None:
    op.create_table(
        "failed_receipt_mail",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("households.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column(
            "received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
    )


def downgrade() -> None:
    op.drop_table("failed_receipt_mail")
