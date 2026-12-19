"""a mail service's request to confirm forwarding waits for a member

Revision ID: 3c7e9a1b5d42
Revises: 8b3f5d7a9c21
Create Date: 2026-12-13 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "3c7e9a1b5d42"
down_revision: str | Sequence[str] | None = "8b3f5d7a9c21"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "forwarding_confirmations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("service", sa.Text(), nullable=False),
        sa.Column("requester", sa.Text(), nullable=False),
        sa.Column("link", sa.Text(), nullable=False),
        sa.Column("code", sa.Text(), nullable=True),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name="fk_forwarding_confirmations_household_id_households",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_forwarding_confirmations"),
        sa.UniqueConstraint(
            "household_id", "requester", name="uq_forwarding_confirmations_requester"
        ),
    )
    op.create_index(
        "ix_forwarding_confirmations_household_id", "forwarding_confirmations", ["household_id"]
    )


def downgrade() -> None:
    op.drop_table("forwarding_confirmations")
