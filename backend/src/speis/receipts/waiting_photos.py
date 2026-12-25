"""The photo of a waiting receipt that was read incompletely: which pages are worth keeping, how
they are stored with the places of the lines on them, and how they come back.

A page and the places on it belong together. They are saved and replaced in one transaction, and
a page that was replaced is gone under its old id.
"""

from collections.abc import Sequence
from typing import NamedTuple
from uuid import UUID

import anyio.to_thread
import msgspec
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import WaitingReceipt, WaitingReceiptPhoto
from speis.receipts.collect import SHRINKING
from speis.receipts.lines import ParsedReceipt
from speis.receipts.locate import Corners, PhotoBox, PrintedWord, locate_items
from speis.receipts.photo import Photo, to_keep


class PhotoPage(NamedTuple):
    """A JPEG to keep, and for each line of the receipt the corners of its words on it."""

    content: bytes
    boxes: list[list[Corners]]


class SavedPhotos(NamedTuple):
    ids: list[UUID]
    # For each line of the receipt, its places on all pages.
    boxes: list[list[PhotoBox]]


async def pages_to_keep(
    receipt: ParsedReceipt, rows: Sequence[Sequence[PrintedWord]], images: Sequence[Photo]
) -> list[PhotoPage]:
    """None unless something is missing that a member could find beside the lines marked on it."""
    if receipt.missing is None:
        return []
    async with SHRINKING:
        return await anyio.to_thread.run_sync(_pages, receipt, rows, images)


def _pages(
    receipt: ParsedReceipt, rows: Sequence[Sequence[PrintedWord]], images: Sequence[Photo]
) -> list[PhotoPage]:
    boxes = locate_items(receipt.lines, rows)
    if not any(boxes):
        return []
    return [
        PhotoPage(
            to_keep(image), [[box.corners for box in line if box.page == page] for line in boxes]
        )
        for page, image in enumerate(images)
    ]


async def replace_photos(db: AsyncSession, receipt_id: UUID, pages: Sequence[PhotoPage]) -> None:
    await db.execute(
        delete(WaitingReceiptPhoto).where(WaitingReceiptPhoto.receipt_id == receipt_id)
    )
    db.add_all(
        WaitingReceiptPhoto(
            receipt_id=receipt_id,
            page=number,
            content=page.content,
            boxes=msgspec.to_builtins(page.boxes),
        )
        for number, page in enumerate(pages)
    )
    await db.flush()


async def saved_photos(
    db: AsyncSession, receipt_id: UUID, lines: int, *, upload: bytes | None = None
) -> SavedPhotos:
    """The pages that wait with a receipt of so many lines. With `upload`, only if they are that
    upload: another request may have replaced them since its receipt was found, and the phone
    draws the places on the images it uploaded."""
    pages = (
        select(WaitingReceiptPhoto.id, WaitingReceiptPhoto.page, WaitingReceiptPhoto.boxes)
        .where(WaitingReceiptPhoto.receipt_id == receipt_id)
        .order_by(WaitingReceiptPhoto.page)
    )
    if upload is not None:
        pages = pages.join(
            WaitingReceipt, WaitingReceipt.id == WaitingReceiptPhoto.receipt_id
        ).where(WaitingReceipt.upload_digest == upload)
    saved = SavedPhotos([], [[] for _ in range(lines)])
    for photo_id, page, boxes in await db.execute(pages):
        saved.ids.append(photo_id)
        # Items added by hand come after the lines read, and have no place on the photo.
        for line, words in enumerate(msgspec.convert(boxes, list[list[Corners]])):
            saved.boxes[line] += [PhotoBox(page, corners) for corners in words]
    return saved


async def photo_content(
    db: AsyncSession, household_id: UUID, receipt_id: UUID, photo_id: UUID
) -> bytes | None:
    return await db.scalar(
        select(WaitingReceiptPhoto.content)
        .join(WaitingReceipt, WaitingReceipt.id == WaitingReceiptPhoto.receipt_id)
        .where(
            WaitingReceiptPhoto.id == photo_id,
            WaitingReceipt.id == receipt_id,
            WaitingReceipt.household_id == household_id,
        )
    )
