"""add mcp oauth dynamic client registration and authorization codes

Revision ID: 4a9e7c2b1d84
Revises: 8f2a9c4d1e63
Create Date: 2027-01-08 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "4a9e7c2b1d84"
down_revision: str | Sequence[str] | None = "8f2a9c4d1e63"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mcp_oauth_clients",
        sa.Column("client_id", sa.Text(), nullable=False),
        sa.Column("client_secret_hash", sa.LargeBinary(), nullable=True),
        sa.Column("client_name", sa.Text(), nullable=False),
        sa.Column("redirect_uris", sa.ARRAY(sa.Text()), nullable=False),
        sa.Column(
            "token_endpoint_auth_method",
            sa.Text(),
            server_default="none",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')",
            name=op.f("ck_mcp_oauth_clients_token_endpoint_auth_method"),
        ),
        sa.PrimaryKeyConstraint("client_id", name=op.f("pk_mcp_oauth_clients")),
    )
    op.create_table(
        "mcp_oauth_codes",
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column("client_id", sa.Text(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("redirect_uri", sa.Text(), nullable=False),
        sa.Column("code_challenge", sa.Text(), nullable=False),
        sa.Column("scope", sa.Text(), server_default="mcp", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["client_id"],
            ["mcp_oauth_clients.client_id"],
            name=op.f("fk_mcp_oauth_codes_client_id_mcp_oauth_clients"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name=op.f("fk_mcp_oauth_codes_household_id_households"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name=op.f("fk_mcp_oauth_codes_user_id_memberships"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_mcp_oauth_codes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("code_hash", name=op.f("pk_mcp_oauth_codes")),
    )
    op.create_index(
        op.f("ix_mcp_oauth_codes_client_id"),
        "mcp_oauth_codes",
        ["client_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_mcp_oauth_codes_expires_at"),
        "mcp_oauth_codes",
        ["expires_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_mcp_oauth_codes_expires_at"), table_name="mcp_oauth_codes")
    op.drop_index(op.f("ix_mcp_oauth_codes_client_id"), table_name="mcp_oauth_codes")
    op.drop_table("mcp_oauth_codes")
    op.drop_table("mcp_oauth_clients")
