"""What the capture tests build: captures as `mise run captures:pull` leaves them, the two
buckets, and receipts of the extended set as promotion and approval leave them."""

import hashlib
import json
from collections.abc import Callable, Sequence, Set
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import msgspec

from scripts.approve_capture import approve
from scripts.captures import Entry, Promotion, Roots, read_ledger, sha256, write_ledger
from speis.foods.catalog import built_in_food_id
from speis.receipts.collect import (
    Capture,
    CaptureKind,
    ModelRead,
    Outcome,
    Review,
    ReviewedLine,
    ocr_read,
    pdf_read,
)
from speis.receipts.gemini import MODEL as GEMINI
from speis.receipts.lines import ReceiptLine
from speis.receipts.stores import StoreReceipt
from tests.corpus import CORPUS, SALAMI, receipt

HOUSEHOLD = UUID("00000000-0000-0000-0000-00000000beef")
# A Penny receipt as OCR reads one: the name run into `Markt`. REWE's parser reads it.
PENNY = "PENNYMarkt  GmbH\nHauptstr. 5\nBANANEN  1,29 A\nH-MILCH 3,5%  1,09 A\nSUMME  EUR  2,38"
# A local shop. Its tax table prints `Netto`, and Müller is a baker, not the drugstore.
LOCAL = "Hofladen Sonnenschein\nBäckerei Müller\nBauernbrot  3,20\nSumme  3,20\nNetto  2,99"


def rows(slug: str) -> list[ReceiptLine]:
    data = json.loads((CORPUS / slug / "expected.json").read_text())
    return [ReceiptLine(**row) for row in data["rows"]]


def text(slug: str) -> str:
    return (CORPUS / slug / "receipt.txt").read_text()


def model(lines: list[ReceiptLine], store: str) -> ModelRead:
    return ModelRead(GEMINI, 9.2, StoreReceipt(lines, store=store))


def reviewed(
    name: str,
    outcome: Outcome = "added",
    food: str = "salami",
    units: int = 1,
    read_units: int = 1,
) -> ReviewedLine:
    """`food` is a catalog key, or any other key for a food the household made itself."""
    added = outcome == "added"
    return ReviewedLine(
        text=name,
        name=name,
        read_units=read_units,
        units=units,
        offered="unknown",
        offered_food_id=None,
        offered_variant=None,
        outcome=outcome,
        food_id=built_in_food_id(food) if added else None,
        food_name=food if added else None,
        variant=None,
    )


def capture(
    folder: Path,
    ocr_text: str,
    models: list[ModelRead],
    answered_by: str | None = "ocr",
    review: list[ReviewedLine] | None = None,
    *,
    household: UUID = HOUSEHOLD,
    received_at: datetime | None = None,
    pages: Sequence[bytes] = (),
    images: int | None = None,
    redacted: bool = False,
    kind: CaptureKind = "photo",
    pdf: bytes | None = None,
) -> str:
    """Write a capture as `mise run captures:pull` leaves it and return its name. `pages` are
    its photos from `1.jpg` on, `images` the count `record.json` gives, else as many, at least 1."""
    is_photo = kind == "photo"
    record = Capture(
        id=uuid4(),
        received_at=received_at or datetime.now(UTC),
        household_id=household,
        images=images if images is not None else (max(len(pages), 1) if is_photo else 0),
        redacted=redacted,
        answered_by=answered_by,
        ocr=ocr_read(ocr_text) if is_photo else pdf_read(ocr_text),
        models=models,
        kind=kind,
    )
    path = folder / str(household) / str(record.id)
    path.mkdir(parents=True)
    (path / "record.json").write_bytes(msgspec.json.encode(record))
    for number, page in enumerate(pages, 1):
        (path / f"{number}.jpg").write_bytes(page)
    if pdf is not None:
        (path / "receipt.pdf").write_bytes(pdf)
    if review is not None:
        lines = Review(record.id, household, datetime.now(UTC), review)
        (path / "review.json").write_bytes(msgspec.json.encode(lines))
    return f"{household}/{record.id}"


RECEIPTS = "speis-belege"
TRAINING = "speis-belege-training"
NAME = "rewe-0123456789ab"
PAGES = [b"page one", b"page two"]
ROWS = json.dumps({"rows": [SALAMI], "missing": None}) + "\n"
LABELS = "SALAMI\tsalami\n"


class FakeBucket:
    """Buckets as keys and their bytes."""

    def __init__(self) -> None:
        self.objects: dict[str, dict[str, bytes]] = {RECEIPTS: {}, TRAINING: {}}

    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        return {
            key: hashlib.md5(content).hexdigest()
            for key, content in self.objects[bucket].items()
            if key.startswith(prefix)
        }

    def get(self, bucket: str, key: str) -> bytes:
        return self.objects[bucket][key]

    def put(self, bucket: str, key: str, path: Path) -> None:
        self.objects[bucket][key] = path.read_bytes()

    def remove(self, bucket: str, prefix: str) -> None:
        for key in self.etags(bucket, prefix):
            del self.objects[bucket][key]


def pulled(bucket: FakeBucket, folder: Path) -> FakeBucket:
    """`bucket` holding the capture `folder` as this machine has it."""
    key = f"{folder.parent.name}/{folder.name}"
    files = folder.iterdir() if folder.is_dir() else []
    bucket.objects[RECEIPTS] |= {f"receipts/{key}/{path.name}": path.read_bytes() for path in files}
    return bucket


def passes(folder: Path) -> None:
    """The extended tests, passing."""


def pulled_capture(roots: Roots, bucket: FakeBucket) -> Path:
    """A capture never promoted, here and in the receipts bucket alike. Returns its folder."""
    folder = roots.captures / capture(roots.captures, "", [], answered_by=None, pages=[b"jpeg"])
    pulled(bucket, folder)
    return folder


def drafted(roots: Roots, bucket: FakeBucket, name: str = NAME) -> tuple[Path, Path]:
    """A pulled capture and its checked two-page draft with its ledger entry, as promotion
    leaves them. Returns the capture's folder and the draft."""
    folder = pulled_capture(roots, bucket)
    ledger = read_ledger(roots.captures)
    pages = [sha256(page) for page in PAGES]
    ledger.captures[key_of(folder)] = Entry(Promotion(name, str(roots.eval_set.resolve()), pages))
    write_ledger(roots.captures, ledger)
    return folder, receipt(roots.drafts / name, pages=PAGES)


def approved(
    bucket: FakeBucket,
    roots: Roots,
    folder: Path,
    *,
    masked: Set[int] = frozenset(),
    check: Callable[[Path], None] = passes,
) -> Path:
    return approve(
        folder,
        bucket,
        training=TRAINING,
        captures=roots.captures,
        eval_set=roots.eval_set,
        masked=masked,
        check=check,
    )


def key_of(folder: Path) -> str:
    return f"{folder.parent.name}/{folder.name}"
