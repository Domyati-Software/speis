"""What a language model said a printed receipt line is, shared by every household.

Revision ID: e5a7c1d9b326
Revises: d2a6f9c3b471
Create Date: 2027-01-18 20:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e5a7c1d9b326"
down_revision: str | Sequence[str] | None = "c4f7a1d8e362"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "identified_lines",
        sa.Column("till", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("food_id", sa.Uuid(), nullable=True),
        sa.Column("category", sa.Text(), nullable=True),
        sa.Column("food_name", sa.Text(), nullable=True),
        sa.Column("variant", sa.Text(), nullable=True),
        sa.Column("model", sa.Text(), nullable=False),
        sa.Column(
            "identified_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(category is null) = (food_name is null) and (food_id is null or category is null)",
            name="ck_identified_lines_one_answer",
        ),
        sa.ForeignKeyConstraint(
            ["food_id"],
            ["foods.id"],
            name="fk_identified_lines_food_id_foods",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("till", "name", name="pk_identified_lines"),
    )


def downgrade() -> None:
    op.drop_table("identified_lines")
