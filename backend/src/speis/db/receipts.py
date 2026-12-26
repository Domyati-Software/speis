from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    LargeBinary,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from speis.db.base import Base


class WaitingReceipt(Base):
    """A receipt that arrived by email or the shortcut, or was read in the app, and waits until
    someone adds it or throws it away. Only the lines read from it and two fingerprints, never
    the mail or PDF. A photo that was read incompletely waits beside it in WaitingReceiptPhoto."""

    __tablename__ = "waiting_receipts"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    store: Mapped[str]
    lines: Mapped[list[dict[str, object]]] = mapped_column(JSONB())
    # What the receipt shows was not read, as `ParsedReceipt.missing`.
    missing: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    price_note: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    total_cents: Mapped[int | None] = mapped_column(default=None)
    capture_id: Mapped[UUID | None] = mapped_column(default=None)
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())
    # SHA-256 of the uploaded bytes and of the lines read, to find a repeated upload.
    upload_digest: Mapped[bytes | None] = mapped_column(LargeBinary(), default=None)
    content_digest: Mapped[bytes | None] = mapped_column(LargeBinary(), default=None)


class WaitingReceiptPhoto(Base):
    """A page belongs to its waiting receipt or, temporarily, to the event that took it."""

    __tablename__ = "waiting_receipt_photos"
    __table_args__ = (
        UniqueConstraint("receipt_id", "page", name="uq_waiting_receipt_photos_page"),
        Index("ix_waiting_receipt_photos_household_id", "household_id", "take_id"),
        ForeignKeyConstraint(
            ["household_id", "take_id"], ["events.household_id", "events.id"], ondelete="CASCADE"
        ),
        CheckConstraint(
            "(receipt_id IS NULL) = (take_id IS NOT NULL) AND "
            "(receipt_id IS NULL) = (household_id IS NOT NULL) AND "
            "(receipt_id IS NULL) = (expires_at IS NOT NULL)",
            name="owner",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    receipt_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("waiting_receipts.id", ondelete="CASCADE")
    )
    household_id: Mapped[UUID | None]
    take_id: Mapped[UUID | None]
    expires_at: Mapped[datetime | None] = mapped_column(index=True)
    page: Mapped[int]
    boxes: Mapped[list[list[list[list[float]]]]] = mapped_column(JSONB())
    content: Mapped[bytes] = mapped_column(LargeBinary())
