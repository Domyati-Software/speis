"""Consolidate small food categories (40 -> 32).

Revision ID: c8a4f2d1e903
Revises: e5a7c1d9b326
Create Date: 2027-01-17 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c8a4f2d1e903"
down_revision: str | Sequence[str] | None = ("e5a7c1d9b326", "a37ed615b802")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BY_CATEGORY = (
    ("mushrooms", "vegetables"),
    ("cake", "bread"),
    ("frozen_produce", "frozen"),
    ("ice_cream", "frozen"),
    ("soups", "ready_meals"),
    ("mixes", "sauces"),
    ("pantry", "baking"),
    ("snacks", "sweets"),
)


def upgrade() -> None:
    # Built-in foods are synced by `litestar speis sync-foods`; this updates custom household foods
    # and cached identified_lines rows.
    for old, target in _BY_CATEGORY:
        op.execute(
            sa.text("update foods set category = :target where category = :old").bindparams(
                target=target, old=old
            )
        )
        op.execute(
            sa.text(
                "update identified_lines set category = :target where category = :old"
            ).bindparams(target=target, old=old)
        )


def downgrade() -> None:
    # Target categories exist in the previous catalog too; no reverse split is possible.
    pass
