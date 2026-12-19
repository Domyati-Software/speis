"""add household mcp tokens and allow mcp event source

Revision ID: 8f2a9c4d1e63
Revises: c5f714ab8e60
Create Date: 2027-01-07 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "8f2a9c4d1e63"
down_revision: str | Sequence[str] | None = "c5f714ab8e60"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mcp_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("token_prefix", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["created_by", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name=op.f("fk_mcp_tokens_created_by_memberships"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_mcp_tokens_created_by_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name=op.f("fk_mcp_tokens_household_id_households"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mcp_tokens")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_mcp_tokens_token_hash")),
    )
    op.create_index(
        op.f("ix_mcp_tokens_household_id"), "mcp_tokens", ["household_id"], unique=False
    )
    op.drop_constraint(op.f("ck_events_source"), "events", type_="check")
    op.create_check_constraint(
        op.f("ck_events_source"), "events", "source in ('app', 'alexa', 'mcp')"
    )


def downgrade() -> None:
    op.execute("update events set source = 'app' where source = 'mcp'")
    op.drop_constraint(op.f("ck_events_source"), "events", type_="check")
    op.create_check_constraint(op.f("ck_events_source"), "events", "source in ('app', 'alexa')")
    op.drop_index(op.f("ix_mcp_tokens_household_id"), table_name="mcp_tokens")
    op.drop_table("mcp_tokens")
