"""Let a household fix how long a food keeps in a place, over Speis's estimate."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "5d3b9e1f7a24"
down_revision = "2a4e8c6f1d93"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column("fixed_shelf_lives", JSONB(), server_default="{}", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("food_habits", "fixed_shelf_lives")
