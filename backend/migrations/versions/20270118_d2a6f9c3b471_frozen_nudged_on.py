"""Remember the day a member was last told what has been in the freezer for long.

Revision ID: d2a6f9c3b471
Revises: c7e1b4f2a906
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d2a6f9c3b471"
down_revision: str | None = "c7e1b4f2a906"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("memberships", sa.Column("frozen_nudged_on", sa.Date(), nullable=True))
    op.add_column(
        "memberships",
        sa.Column("notify_freezer", sa.Boolean(), server_default="true", nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column("freezer_after_months", sa.SmallInteger(), server_default="3", nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column("freezer_every_days", sa.SmallInteger(), server_default="30", nullable=False),
    )
    op.create_check_constraint(
        "ck_memberships_freezer_after_months",
        "memberships",
        "freezer_after_months between 1 and 24",
    )
    op.create_check_constraint(
        "ck_memberships_freezer_every_days",
        "memberships",
        "freezer_every_days between 1 and 365",
    )


def downgrade() -> None:
    op.drop_constraint("ck_memberships_freezer_every_days", "memberships", type_="check")
    op.drop_constraint("ck_memberships_freezer_after_months", "memberships", type_="check")
    op.drop_column("memberships", "freezer_every_days")
    op.drop_column("memberships", "freezer_after_months")
    op.drop_column("memberships", "notify_freezer")
    op.drop_column("memberships", "frozen_nudged_on")
