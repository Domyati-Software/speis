"""Keep OAuth registrations available for reconnecting after consent.

Existing registrations have no durable consent history, so keep them all.

Revision ID: 6c24d9b8a10e
Revises: e5a7c1d9b326
Create Date: 2027-01-19 10:00:00
"""

import sqlalchemy as sa
from alembic import op

revision: str = "6c24d9b8a10e"
down_revision: str | None = "e5a7c1d9b326"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column(
        "mcp_oauth_clients",
        sa.Column("registration_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.alter_column(
        "mcp_oauth_clients",
        "registration_expires_at",
        server_default=sa.text("now() + interval '24 hours'"),
    )


def downgrade() -> None:
    op.drop_column("mcp_oauth_clients", "registration_expires_at")
