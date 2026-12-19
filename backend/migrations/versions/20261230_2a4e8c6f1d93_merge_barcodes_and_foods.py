"""Join barcode picked and food degeneralization migrations."""

from collections.abc import Sequence

revision: str = "2a4e8c6f1d93"
down_revision: str | Sequence[str] | None = ("9c1e4a7b2d80", "9f2a4c7e1b80")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
