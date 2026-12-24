"""Add per-member after-shop card visibility and quick check-reminder delay settings.

Revision ID: a4c7d2e9b153
Revises: f6c2a8e1b739
Create Date: 2027-01-18 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a4c7d2e9b153"
down_revision: str | Sequence[str] | None = "f6c2a8e1b739"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("show_after_shop", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column(
            "check_reminder_delay_minutes",
            sa.SmallInteger(),
            server_default=sa.text("60"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_memberships_check_reminder_delay_minutes",
        "memberships",
        "check_reminder_delay_minutes between 15 and 1440",
    )


def downgrade() -> None:
    op.drop_constraint("ck_memberships_check_reminder_delay_minutes", "memberships", type_="check")
    op.drop_column("memberships", "check_reminder_delay_minutes")
    op.drop_column("memberships", "show_after_shop")
