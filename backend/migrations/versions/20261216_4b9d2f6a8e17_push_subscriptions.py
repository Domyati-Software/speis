"""phones sign up for pushes, and memberships remember the last daily reminder

Revision ID: 4b9d2f6a8e17
Revises: 6d1f4b8e2a93
Create Date: 2026-12-16 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "4b9d2f6a8e17"
down_revision: str | Sequence[str] | None = "6d1f4b8e2a93"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "push_subscriptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("p256dh", sa.Text(), nullable=False),
        sa.Column("auth", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("last_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_push_subscriptions_user_id_users",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_push_subscriptions"),
        sa.UniqueConstraint("endpoint", name="uq_push_subscriptions_endpoint"),
    )
    op.create_index("ix_push_subscriptions_user_id", "push_subscriptions", ["user_id"])
    op.add_column("memberships", sa.Column("digest_sent_on", sa.Date(), nullable=True))
    op.add_column("memberships", sa.Column("unsure_nudged_on", sa.Date(), nullable=True))
    # Joining used to leave the reminder off, with no way to turn it on. Now it starts on.
    op.execute("update memberships set notify_expiry = true where role = 'member'")


def downgrade() -> None:
    op.drop_column("memberships", "unsure_nudged_on")
    op.drop_column("memberships", "digest_sent_on")
    op.drop_table("push_subscriptions")
