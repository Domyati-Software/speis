"""shopping trips: who is at the store, who gets which entry, and who wants to hear about it

Revision ID: 2f7a9c3e5b18
Revises: 8c3e5a7d2f41
Create Date: 2026-12-19 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "2f7a9c3e5b18"
down_revision: str | Sequence[str] | None = "8c3e5a7d2f41"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "shopping_trips",
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name=op.f("fk_shopping_trips_user_id_memberships"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("household_id", "user_id", name=op.f("pk_shopping_trips")),
    )
    op.add_column(
        "memberships",
        sa.Column("notify_trips", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column("households", sa.Column("trip_pushed_at", sa.DateTime(timezone=True)))
    op.add_column("shopping_entries", sa.Column("claimed_by", sa.Uuid()))
    op.create_foreign_key(
        op.f("fk_shopping_entries_claimed_by_users"),
        "shopping_entries",
        "users",
        ["claimed_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_check_constraint(
        op.f("ck_shopping_entries_claim_open"),
        "shopping_entries",
        "claimed_by is null or checked_at is null",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_shopping_entries_claim_open"), "shopping_entries", type_="check")
    op.drop_constraint(
        op.f("fk_shopping_entries_claimed_by_users"), "shopping_entries", type_="foreignkey"
    )
    op.drop_column("shopping_entries", "claimed_by")
    op.drop_column("households", "trip_pushed_at")
    op.drop_column("memberships", "notify_trips")
    op.drop_table("shopping_trips")
