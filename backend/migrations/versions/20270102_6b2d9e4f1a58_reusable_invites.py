"""an invite link lets anyone join for a day or two instead of one person for seven days

Revision ID: 6b2d9e4f1a58
Revises: 6ce8a042bf57
Create Date: 2027-01-02 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "6b2d9e4f1a58"
down_revision: str | Sequence[str] | None = "6ce8a042bf57"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # A used invite stays closed, and an unused one gets at most a day, so no existing link turns
    # into a week-long one that anybody can join with.
    op.execute("update invites set expires_at = least(expires_at, now()) where used_at is not null")
    op.execute("update invites set expires_at = least(expires_at, now() + interval '24 hours')")
    op.drop_column("invites", "used_by")
    op.drop_column("invites", "used_at")


def downgrade() -> None:
    op.add_column("invites", sa.Column("used_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("invites", sa.Column("used_by", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_invites_used_by_users"),
        "invites",
        "users",
        ["used_by"],
        ["id"],
        ondelete="SET NULL",
    )
