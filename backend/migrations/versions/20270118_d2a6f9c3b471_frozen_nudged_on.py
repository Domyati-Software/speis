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


def downgrade() -> None:
    op.drop_column("memberships", "frozen_nudged_on")
