"""add recent_add_days to food_habits for household cadence learning

Revision ID: c4e9a2b7d103
Revises: f8a1c3e5b709
Create Date: 2027-01-11 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "c4e9a2b7d103"
down_revision: str | Sequence[str] | None = "f8a1c3e5b709"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "food_habits",
        sa.Column(
            "recent_add_days",
            JSONB(),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )
    op.execute(
        sa.text(
            """
            WITH add_days AS (
                SELECT
                    e.household_id,
                    e.food_id,
                    to_char((e.occurred_at AT TIME ZONE h.timezone)::date, 'YYYY-MM-DD') AS day
                FROM events e
                JOIN households h ON h.id = e.household_id
                WHERE e.kind = 'add'
                  AND e.food_id IS NOT NULL
                  AND e.undone_by IS NULL
                GROUP BY e.household_id, e.food_id, (e.occurred_at AT TIME ZONE h.timezone)::date
            ),
            ranked AS (
                SELECT
                    household_id,
                    food_id,
                    day,
                    row_number() OVER (
                        PARTITION BY household_id, food_id
                        ORDER BY day DESC
                    ) AS rn
                FROM add_days
            ),
            latest AS (
                SELECT
                    household_id,
                    food_id,
                    jsonb_agg(day ORDER BY day ASC) AS days
                FROM ranked
                WHERE rn <= 9
                GROUP BY household_id, food_id
            )
            UPDATE food_habits fh
            SET recent_add_days = latest.days
            FROM latest
            WHERE fh.household_id = latest.household_id
              AND fh.food_id = latest.food_id
            """
        )
    )


def downgrade() -> None:
    op.drop_column("food_habits", "recent_add_days")
