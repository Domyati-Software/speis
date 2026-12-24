"""Let each member configure fridge-check cadence and expiry-day bundling.

Revision ID: c4d9e2a7b105
Revises: f6c2a8e1b739
Create Date: 2027-01-18 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c4d9e2a7b105"
down_revision: str | Sequence[str] | None = "f6c2a8e1b739"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("check_every_days", sa.SmallInteger(), server_default="7", nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column(
            "combine_check_with_expiry",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_memberships_check_every_days",
        "memberships",
        "check_every_days between 1 and 60",
    )


def downgrade() -> None:
    op.drop_constraint("ck_memberships_check_every_days", "memberships", type_="check")
    op.drop_column("memberships", "combine_check_with_expiry")
    op.drop_column("memberships", "check_every_days")
