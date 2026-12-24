"""Let each member configure which days around an expiry date bring a reminder.

Revision ID: d4f8e2a1b603
Revises: c7e1b4f2a906
Create Date: 2027-01-18 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d4f8e2a1b603"
down_revision: str | Sequence[str] | None = "c7e1b4f2a906"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column(
            "expiry_warning_days",
            sa.ARRAY(sa.SmallInteger()),
            server_default="{2,0,-1}",
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "expiry_warning_days_nonempty",
        "memberships",
        "cardinality(expiry_warning_days) > 0",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_memberships_expiry_warning_days_nonempty"),
        "memberships",
        type_="check",
    )
    op.drop_column("memberships", "expiry_warning_days")
