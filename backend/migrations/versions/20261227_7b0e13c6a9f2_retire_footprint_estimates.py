"""Allow stock events without environmental estimates, retaining existing history."""

from alembic import op

revision = "7b0e13c6a9f2"
down_revision = "9a3f1c7e4b20"
branch_labels = None
depends_on = None

_COLUMNS = ("co2e_g", "weight_g", "water_l")


def upgrade() -> None:
    for column in _COLUMNS:
        op.alter_column("event_impacts", column, nullable=True)


def downgrade() -> None:
    for column in _COLUMNS:
        op.execute(f"UPDATE event_impacts SET {column} = 0 WHERE {column} IS NULL")
        op.alter_column("event_impacts", column, nullable=False)
