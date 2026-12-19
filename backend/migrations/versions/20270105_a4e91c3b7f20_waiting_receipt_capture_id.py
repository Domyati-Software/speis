"""Keep the training capture ID on waiting emailed receipts."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a4e91c3b7f20"
down_revision: str | Sequence[str] | None = "671e39c4d2a8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("waiting_receipts", sa.Column("capture_id", sa.Uuid(), nullable=True))


def downgrade() -> None:
    op.drop_column("waiting_receipts", "capture_id")
