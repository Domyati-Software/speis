"""link corrections: who linked a code or receipt line and whether they chose the food, and the
code or line a lot was added from

Revision ID: 5d1e7a3c9b62
Revises: 2f7a9c3e5b18
Create Date: 2026-12-20 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "5d1e7a3c9b62"
down_revision: str | Sequence[str] | None = "2f7a9c3e5b18"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Links made before this revision count as chosen: nobody knows whether a member picked the food
# or kept a guess, and a guess is what a later shared link may replace.
BACKFILL = """
update {table} a set
  linked_by = e.user_id,
  linked_at = e.occurred_at
from (
  select distinct on (household_id, payload->'command'->>'{field}')
    household_id, payload->'command'->>'{field}' as key, user_id, occurred_at
  from events
  where kind = '{kind}' and undone_by is null
  order by household_id, payload->'command'->>'{field}', seq desc
) e
where e.household_id = a.household_id and e.key = a.{column}
  and exists (select 1 from users u where u.id = e.user_id)
"""


def upgrade() -> None:
    for table in ("barcode_aliases", "receipt_aliases"):
        op.add_column(table, sa.Column("linked_by", sa.Uuid()))
        op.create_foreign_key(
            op.f(f"fk_{table}_linked_by_users"),
            table,
            "users",
            ["linked_by"],
            ["id"],
            ondelete="SET NULL",
        )
        op.add_column(
            table,
            sa.Column(
                "linked_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
        )
        op.add_column(
            table, sa.Column("picked", sa.Boolean(), server_default=sa.true(), nullable=False)
        )
    op.add_column("receipt_aliases", sa.Column("store", sa.Text()))
    op.add_column("receipt_aliases", sa.Column("name", sa.Text()))
    op.execute("update receipt_aliases set name = text")
    op.execute(
        BACKFILL.format(
            table="barcode_aliases", field="barcode", kind="link_barcode", column="barcode"
        )
    )
    op.execute(
        BACKFILL.format(
            table="receipt_aliases", field="text", kind="link_receipt_text", column="text"
        )
    )
    for table in ("barcode_aliases", "receipt_aliases"):
        op.alter_column(table, "linked_at", server_default=None)
        op.alter_column(table, "picked", server_default=None)
    op.add_column("lots", sa.Column("barcode", sa.Text()))
    op.add_column("lots", sa.Column("receipt_text", sa.Text()))


def downgrade() -> None:
    op.drop_column("lots", "receipt_text")
    op.drop_column("lots", "barcode")
    op.drop_column("receipt_aliases", "name")
    op.drop_column("receipt_aliases", "store")
    for table in ("barcode_aliases", "receipt_aliases"):
        op.drop_column(table, "picked")
        op.drop_column(table, "linked_at")
        op.drop_constraint(op.f(f"fk_{table}_linked_by_users"), table, type_="foreignkey")
        op.drop_column(table, "linked_by")
