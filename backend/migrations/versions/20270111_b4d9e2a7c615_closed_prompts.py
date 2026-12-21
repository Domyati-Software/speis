"""Remember the Home offers each person closed, such as the reminder card.

Revision ID: b4d9e2a7c615
Revises: f8a1c3e5b709
Create Date: 2027-01-11 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b4d9e2a7c615"
down_revision: str | Sequence[str] | None = "f8a1c3e5b709"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "closed_prompts",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column(
            "closed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_closed_prompts_user_id_users",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "prompt", name="pk_closed_prompts"),
    )


def downgrade() -> None:
    op.drop_table("closed_prompts")
