"""Bind pending forwarding confirmations to the current receipt address."""

import sqlalchemy as sa
from alembic import op

revision = "b37c4a71d286"
down_revision = "2a4e8c6f1d93"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("forwarding_confirmations", sa.Column("destination", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("forwarding_confirmations", "destination")
