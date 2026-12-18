"""Track the original owner's eligibility to personalize a new household."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "671e39c4d2a8"
down_revision: str | Sequence[str] | None = "db2307ead61b"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Existing names may have been chosen explicitly, even "Home" and "Zuhause".
    op.add_column(
        "memberships",
        sa.Column("has_starter_name", sa.Boolean(), nullable=False, server_default="false"),
    )


def downgrade() -> None:
    op.drop_column("memberships", "has_starter_name")
