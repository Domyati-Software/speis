"""Let one assistant connection reach several households of its member.

The previous version keeps running for a moment on this schema. It knows only
`mcp_tokens.household_id`, so the column stays, and a trigger links the tokens it issues.

Revision ID: e5b1d7c94a26
Revises: c7e3a9d1f428
Create Date: 2027-01-16 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e5b1d7c94a26"
down_revision: str | Sequence[str] | None = "c7e3a9d1f428"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_unique_constraint("uq_mcp_tokens_owner", "mcp_tokens", ["id", "created_by"])
    op.create_table(
        "mcp_token_households",
        sa.Column("token_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["token_id", "user_id"],
            ["mcp_tokens.id", "mcp_tokens.created_by"],
            name="fk_mcp_token_households_token",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name="fk_mcp_token_households_membership",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("token_id", "household_id", name="pk_mcp_token_households"),
    )
    op.create_index(
        "ix_mcp_token_households_household_id", "mcp_token_households", ["household_id"]
    )
    op.execute(
        "insert into mcp_token_households (token_id, user_id, household_id, created_at)"
        " select id, created_by, household_id, created_at from mcp_tokens"
    )

    # Leaving the household in the old column no longer deletes a connection to others.
    op.drop_constraint("fk_mcp_tokens_created_by_memberships", "mcp_tokens", type_="foreignkey")
    op.drop_constraint("fk_mcp_tokens_household_id_households", "mcp_tokens", type_="foreignkey")
    op.alter_column("mcp_tokens", "household_id", nullable=True)
    op.create_foreign_key(
        "fk_mcp_tokens_created_by_memberships",
        "mcp_tokens",
        "memberships",
        ["created_by", "household_id"],
        ["user_id", "household_id"],
        ondelete="SET NULL (household_id)",
    )
    op.execute(
        """
        create function link_mcp_token_household() returns trigger language plpgsql as $$
        begin
          insert into mcp_token_households (token_id, user_id, household_id, created_at)
          values (new.id, new.created_by, new.household_id, new.created_at)
          on conflict do nothing;
          return null;
        end $$
        """
    )
    op.execute(
        "create trigger link_mcp_token_household after insert on mcp_tokens"
        " for each row when (new.household_id is not null)"
        " execute function link_mcp_token_household()"
    )

    op.add_column("mcp_oauth_codes", sa.Column("household_ids", sa.ARRAY(sa.Uuid()), nullable=True))


def downgrade() -> None:
    op.drop_column("mcp_oauth_codes", "household_ids")
    op.execute("drop trigger link_mcp_token_household on mcp_tokens")
    op.execute("drop function link_mcp_token_household()")
    # The old schema holds one household per token: keep one that is still connected.
    op.execute(
        "update mcp_tokens t set household_id = (select h.household_id"
        " from mcp_token_households h where h.token_id = t.id"
        " order by h.created_at, h.household_id limit 1)"
        " where t.household_id is null"
    )
    op.execute("delete from mcp_tokens where household_id is null")
    op.drop_constraint("fk_mcp_tokens_created_by_memberships", "mcp_tokens", type_="foreignkey")
    op.alter_column("mcp_tokens", "household_id", nullable=False)
    op.create_foreign_key(
        "fk_mcp_tokens_household_id_households",
        "mcp_tokens",
        "households",
        ["household_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "fk_mcp_tokens_created_by_memberships",
        "mcp_tokens",
        "memberships",
        ["created_by", "household_id"],
        ["user_id", "household_id"],
        ondelete="CASCADE",
    )
    op.drop_table("mcp_token_households")
    op.drop_constraint("uq_mcp_tokens_owner", "mcp_tokens", type_="unique")
