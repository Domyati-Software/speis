"""Add per-user icon column to memberships."""

import sqlalchemy as sa
from alembic import op

revision = "d8e4a1f2b3c4"
down_revision = "c5f714ab8e60"
branch_labels = None
depends_on = None

ICON_CHECK = (
    "icon in ('cottage', 'apartment', 'cabin', 'beach', 'camper', 'garden', "
    "'office', 'farmhouse', 'cats', 'dogs', 'pets')"
)


def upgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("icon", sa.Text(), nullable=False, server_default="cottage"),
    )
    op.create_check_constraint("ck_memberships_icon", "memberships", ICON_CHECK)


def downgrade() -> None:
    op.drop_constraint("ck_memberships_icon", "memberships", type_="check")
    op.drop_column("memberships", "icon")
