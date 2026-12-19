"""Load the shared German retail barcode catalog into PostgreSQL."""

import gzip
from pathlib import Path

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncConnection

revision = "a47c8f19de32"
down_revision = "8c4f2b6e1d07"
branch_labels = None
depends_on = None

SNAPSHOT = Path(__file__).resolve().parents[1] / "data/retail_barcodes_v1.csv.gz"


async def load_snapshot(connection: AsyncConnection) -> None:
    raw = await connection.get_raw_connection()
    driver = raw.driver_connection
    assert driver is not None
    with gzip.open(SNAPSHOT, "rb") as source:
        count = await driver.copy_to_table(
            "retail_barcodes", source=source, format="csv", encoding="UTF8"
        )
    if count != "COPY 81374":
        raise ValueError(f"Incomplete initial retail barcode snapshot: {count}")


def upgrade() -> None:
    op.create_table(
        "retail_barcodes",
        sa.Column("barcode", sa.Text(), primary_key=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("name_de", sa.Text()),
        sa.Column("name_en", sa.Text()),
        sa.Column("brand", sa.Text()),
        sa.Column("quantity", sa.Text()),
        sa.Column("categories", JSONB(), nullable=False),
    )
    op.run_async(load_snapshot)
    op.execute("ANALYZE retail_barcodes")


def downgrade() -> None:
    op.drop_table("retail_barcodes")
