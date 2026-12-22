"""Exact bottle remainders in whole-pack stock."""

import sqlalchemy as sa
from alembic import op

revision = "d2a4b6c8e012"
down_revision = "8c2f4e1a6b73"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "lots", sa.Column("missing_bottles", sa.Integer(), nullable=False, server_default="0")
    )
    op.add_column(
        "lots", sa.Column("bottle_pack_size", sa.Integer(), nullable=False, server_default="1")
    )

    op.create_check_constraint(
        "bottle_remainder",
        "lots",
        "bottle_pack_size > 0 AND missing_bottles >= 0 AND missing_bottles < bottle_pack_size",
    )


def downgrade() -> None:
    op.drop_constraint("bottle_remainder", "lots", type_="check")
    op.drop_column("lots", "missing_bottles")
    op.drop_column("lots", "bottle_pack_size")
