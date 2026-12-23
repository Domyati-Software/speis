"""Fingerprints of a waiting receipt, so a repeated upload finds the receipt already waiting.

`upload_digest` is the SHA-256 of the uploaded file or photos, `content_digest` that of the
lines read. Both are nullable and unindexed beyond the household index, so the previous app
version keeps inserting rows without them while this one rolls out.

Revision ID: d2f8b6a4c913
Revises: c7e3a9d1f428
Create Date: 2027-01-15 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d2f8b6a4c913"
down_revision: str | Sequence[str] | None = "c7e3a9d1f428"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("waiting_receipts", sa.Column("upload_digest", sa.LargeBinary(), nullable=True))
    op.add_column("waiting_receipts", sa.Column("content_digest", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("waiting_receipts", "content_digest")
    op.drop_column("waiting_receipts", "upload_digest")
