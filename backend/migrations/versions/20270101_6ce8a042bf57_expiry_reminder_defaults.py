"""Use the main household as the default for expiry reminders."""

import sqlalchemy as sa
from alembic import op

revision = "6ce8a042bf57"
down_revision = "b73cde01f462"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("memberships", "notify_expiry", existing_type=sa.Boolean(), nullable=True)
    op.execute("UPDATE memberships SET notify_expiry = NULL")


def downgrade() -> None:
    op.execute("""
        UPDATE memberships m SET notify_expiry = (m.household_id = u.main_household_id)
        FROM users u WHERE u.id = m.user_id AND m.notify_expiry IS NULL
    """)
    op.alter_column("memberships", "notify_expiry", existing_type=sa.Boolean(), nullable=False)
