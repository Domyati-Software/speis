"""Track which places still use their translated default names."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "db2307ead61b"
down_revision: str | Sequence[str] | None = "6b2d9e4f1a58"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("uses_default_name", sa.Boolean(), nullable=False, server_default="false"),
    )
    # A unique custom label identical to a legacy default is indistinguishable without
    # rename history. Leave ambiguous duplicates alone, regardless of sorting.
    op.execute(
        """
        WITH candidates AS (
            SELECT id, count(*) OVER (PARTITION BY household_id, kind) AS matches
            FROM locations
            WHERE (kind = 'fridge' AND name IN ('Kühlschrank', 'Fridge'))
               OR (kind = 'freezer' AND name IN ('Gefrierfach', 'Freezer'))
               OR (kind = 'pantry' AND name IN ('Vorratskammer', 'Pantry'))
        )
        UPDATE locations SET uses_default_name = true
        WHERE id IN (SELECT id FROM candidates WHERE matches = 1)
        """
    )


def downgrade() -> None:
    op.drop_column("locations", "uses_default_name")
