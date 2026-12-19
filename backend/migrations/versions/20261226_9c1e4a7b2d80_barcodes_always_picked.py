"""mark existing barcode aliases as picked: only receipt lines (OCR/PDF) can be guessed

Revision ID: 9c1e4a7b2d80
Revises: 4e562d8cab90
Create Date: 2026-12-26 09:00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "9c1e4a7b2d80"
down_revision: str | Sequence[str] | None = "4e562d8cab90"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("update barcode_aliases set picked = true where not picked")


def downgrade() -> None:
    pass
