"""Join household date kinds and receipt capture migrations."""

from collections.abc import Sequence

revision: str = "c5f714ab8e60"
down_revision: str | Sequence[str] | None = ("6b8d2f4e9a10", "a4e91c3b7f20")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
