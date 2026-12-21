"""Add per-household fridge check notification toggle to memberships."""

import sqlalchemy as sa
from alembic import op

revision = "b3c4d5e6f7a8"
down_revision = "a1b2c3d4e5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("notify_check", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.execute(
        """
        UPDATE memberships AS m
        SET notify_check = false
        FROM users AS u
        WHERE u.id = m.user_id
          AND NOT COALESCE(m.notify_expiry, m.household_id = u.main_household_id)
        """
    )


def downgrade() -> None:
    op.drop_column("memberships", "notify_check")
