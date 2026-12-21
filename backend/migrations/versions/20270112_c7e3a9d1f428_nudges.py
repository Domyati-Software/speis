"""The one check a new household asks for before its next shop, and a pause for reminders.

The check is offered only to households created after this migration ran, the instant it ships:
`rollouts` keeps that instant. `households.last_trip_at` keeps the last trip start or end, so a
check stays quiet after a shop that changed no stock.

Revision ID: c7e3a9d1f428
Revises: b4d9e2a7c615
Create Date: 2027-01-12 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c7e3a9d1f428"
down_revision: str | Sequence[str] | None = "b4d9e2a7c615"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "nudges",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("food_id", sa.Uuid(), nullable=False),
        sa.Column("location_id", sa.Uuid(), nullable=False),
        sa.Column("expires_on", sa.Date(), nullable=True),
        sa.Column("variant", sa.Text(), nullable=True),
        sa.Column("due_slot", sa.DateTime(timezone=False), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("booked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("landed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("kind in ('first_check')", name="ck_nudges_kind"),
        sa.CheckConstraint(
            "state in ('booked', 'sent', 'landed', 'cancelled', 'dropped')",
            name="ck_nudges_state",
        ),
        sa.CheckConstraint(
            "(sent_at is not null) = (state in ('sent', 'landed'))", name="ck_nudges_sent"
        ),
        sa.CheckConstraint("(landed_at is not null) = (state = 'landed')", name="ck_nudges_landed"),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_nudges_user_id_users", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name="fk_nudges_household_id_households",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_nudges"),
        sa.UniqueConstraint("user_id", "household_id", "kind", name="uq_nudges_once"),
    )
    op.create_index(
        "uq_nudges_household",
        "nudges",
        ["household_id", "kind"],
        unique=True,
        postgresql_where=sa.text("state <> 'cancelled'"),
    )
    op.add_column("users", sa.Column("reminders_paused_until", sa.Date(), nullable=True))
    op.add_column(
        "households", sa.Column("last_trip_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_table(
        "rollouts",
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("name", name="pk_rollouts"),
    )
    # now() is the start of the deploy's migration transaction: households created before it
    # existed before the check did.
    op.execute("insert into rollouts (name, at) values ('first_check', now())")


def downgrade() -> None:
    op.drop_table("rollouts")
    op.drop_column("households", "last_trip_at")
    op.drop_column("users", "reminders_paused_until")
    op.drop_table("nudges")
