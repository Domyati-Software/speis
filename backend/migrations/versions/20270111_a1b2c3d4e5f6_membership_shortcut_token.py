"""Give each membership an independent receipt shortcut link."""

import sqlalchemy as sa
from alembic import op

revision = "a1b2c3d4e5f6"
down_revision = "f8a1c3e5b709"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("memberships", sa.Column("shortcut_token", sa.Text(), nullable=True))
    op.create_unique_constraint("uq_memberships_shortcut_token", "memberships", ["shortcut_token"])


def downgrade() -> None:
    op.drop_constraint("uq_memberships_shortcut_token", "memberships", type_="unique")
    op.drop_column("memberships", "shortcut_token")
