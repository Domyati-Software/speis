"""The total a waiting receipt prints, to show beside what is missing.

The receipts already waiting have none and stay without. The previous app version does not write
the column.

Revision ID: a7c3e9b5d218
Revises: c4f7a1d8e362
Create Date: 2027-01-20 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a7c3e9b5d218"
down_revision: str | Sequence[str] | None = "c4f7a1d8e362"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("waiting_receipts", sa.Column("total_cents", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("waiting_receipts", "total_cents")
