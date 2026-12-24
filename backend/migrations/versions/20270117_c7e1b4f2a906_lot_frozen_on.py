"""Remember the day a lot went into the freezer.

Lots already in a freezer count from the day they were added, the closest day known.

Revision ID: c7e1b4f2a906
Revises: a9d3f5c1e208
Create Date: 2027-01-17 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c7e1b4f2a906"
down_revision: str | Sequence[str] | None = "a9d3f5c1e208"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("lots", sa.Column("frozen_on", sa.Date(), nullable=True))
    op.execute(
        """
        UPDATE lots
        SET frozen_on = (lots.added_at AT TIME ZONE households.timezone)::date
        FROM locations, households
        WHERE locations.id = lots.location_id
          AND households.id = lots.household_id
          AND locations.kind = 'freezer'
        """
    )


def downgrade() -> None:
    op.drop_column("lots", "frozen_on")
