"""What the capture tests build: captures as `mise run captures:pull` leaves them, the two
buckets, and receipts of the extended set as promotion and approval leave them."""

import hashlib
import json
from collections.abc import Callable, Set
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import msgspec

from scripts.approve_capture import approve
from scripts.captures import Entry, Promotion, read_ledger, write_ledger
from scripts.extended_receipt import sha256
from speis.foods.catalog import built_in_food_id
from speis.receipts.collect import Capture, ModelRead, Outcome, Review, ReviewedLine, ocr_read
from speis.receipts.lines import ReceiptLine
from speis.receipts.stores import StoreReceipt
from tests.corpus import CORPUS

HOUSEHOLD = UUID("00000000-0000-0000-0000-00000000beef")
GEMINI = "gemini-4-hydrogen"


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
    image: bytes | None = None,
    images: int = 1,
    redacted: bool = False,
) -> str:
    """Write a capture as `mise run captures:pull` leaves it and return its name. `image` is the
    bytes of its one photo, none without. `images` is the count `record.json` gives."""
    record = Capture(
        id=uuid4(),
        received_at=received_at or datetime.now(UTC),
        household_id=household,
        images=images,
        redacted=redacted,
        answered_by=answered_by,
        ocr=ocr_read(ocr_text),
        models=models,
    )
    path = folder / str(household) / str(record.id)
    path.mkdir(parents=True)
    (path / "record.json").write_bytes(msgspec.json.encode(record))
    if image is not None:
        (path / "1.jpg").write_bytes(image)
    if review is not None:
        lines = Review(record.id, household, datetime.now(UTC), review)
        (path / "review.json").write_bytes(msgspec.json.encode(lines))
    return f"{household}/{record.id}"


RECEIPTS = "speis-belege"
TRAINING = "speis-belege-training"
NAME = "rewe-0123456789ab"
PAGES = [b"page one", b"page two"]
ROWS = '{"rows": [{"text": "SALAMI", "name": "SALAMI", "units": 1}], "missing": null}\n'
LABELS = "SALAMI\tsalami\n"


class FakeBucket:
    """Buckets as keys and their bytes. `corrupt` stores every upload with a byte flipped."""

    def __init__(self, *, corrupt: bool = False) -> None:
        self.objects: dict[str, dict[str, bytes]] = {RECEIPTS: {}, TRAINING: {}}
        self.corrupt = corrupt

    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        return {
            key: hashlib.md5(content).hexdigest()
            for key, content in self.objects[bucket].items()
            if key.startswith(prefix)
        }

    def get(self, bucket: str, key: str) -> bytes:
        return self.objects[bucket][key]

    def put(self, bucket: str, key: str, path: Path) -> None:
        content = path.read_bytes()
        self.objects[bucket][key] = content[:-1] + b"?" if self.corrupt else content

    def remove(self, bucket: str, prefix: str) -> None:
        for key in self.etags(bucket, prefix):
            del self.objects[bucket][key]


type Roots = tuple[Path, Path]


def pulled(bucket: FakeBucket, folder: Path) -> FakeBucket:
    """`bucket` holding the capture `folder` as this machine has it."""
    key = f"{folder.parent.name}/{folder.name}"
    files = folder.iterdir() if folder.is_dir() else []
    bucket.objects[RECEIPTS] |= {f"receipts/{key}/{path.name}": path.read_bytes() for path in files}
    return bucket


def passes(folder: Path) -> None:
    """The extended tests, passing."""


def drafted(roots: Roots, bucket: FakeBucket, name: str = NAME) -> tuple[Path, Path]:
    """A pulled capture, in the receipts bucket too, and its checked two-page draft with its
    ledger entry, as promotion leaves them. Returns the capture's folder and the draft."""
    captures, eval_set = roots
    key = capture(captures, "", [], answered_by=None)
    (captures / key / "1.jpg").write_bytes(b"jpeg")
    bucket.objects[RECEIPTS] |= {f"receipts/{key}/1.jpg": b"", f"receipts/{key}/record.json": b""}
    ledger = read_ledger(captures)
    pages = [sha256(page) for page in PAGES]
    ledger.captures[key] = Entry(Promotion(name, str(eval_set.resolve()), pages))
    write_ledger(captures, ledger)
    folder = eval_set / "drafts" / name
    folder.mkdir(parents=True)
    for number, page in enumerate(PAGES, 1):
        (folder / f"{number}.jpg").write_bytes(page)
    (folder / "expected.json").write_text(ROWS)
    (folder / "labels.tsv").write_text(LABELS)
    return captures / key, folder


def approved(
    bucket: FakeBucket,
    roots: Roots,
    folder: Path,
    *,
    receipts: str = RECEIPTS,
    masked: Set[int] = frozenset(),
    check: Callable[[Path], None] = passes,
) -> Path:
    captures, eval_set = roots
    return approve(
        folder,
        bucket,
        receipts=receipts,
        training=TRAINING,
        captures=captures,
        eval_set=eval_set,
        masked=masked,
        check=check,
    )


def key_of(folder: Path) -> str:
    return f"{folder.parent.name}/{folder.name}"
