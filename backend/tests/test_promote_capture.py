"""A learned capture becomes a redacted receipt of the extended set, unlinked from its household,
and leaves the receipts bucket only once that receipt is in the training bucket."""

import json
import re
import shutil
from functools import partial
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image

from scripts.forget_capture import forget
from scripts.promote_capture import Refused, promote
from tests.test_receipt_matching import CORPUS
from tests.test_triage_captures import GEMINI, HOUSEHOLD, capture, model, reviewed, rows

RECEIPTS = "speis-receipts"
TRAINING = "speis-belege-training"


class FakeBucket:
    """Buckets as sets of keys."""

    def __init__(self) -> None:
        self.objects: dict[str, set[str]] = {RECEIPTS: set(), TRAINING: set()}

    def keys(self, bucket: str, prefix: str) -> set[str]:
        return {key for key in self.objects[bucket] if key.startswith(prefix)}

    def remove(self, bucket: str, prefix: str) -> None:
        self.objects[bucket] -= self.keys(bucket, prefix)


@pytest.mark.ocr
def test_a_promoted_capture_is_a_redacted_receipt_without_its_household(tmp_path: Path) -> None:
    captures, eval_set = tmp_path / "captures", tmp_path / "eval"
    review = [
        reviewed("HA-BRUSTFILET", food="chicken_breast"),
        reviewed("UNGAR. SALAMI", "not_food"),
    ]
    name = capture(captures, "", [model(rows("rewe-sideways"), "rewe")], GEMINI, review)
    original = CORPUS / "rewe-sideways" / "1.jpg"
    shutil.copy(original, captures / name / "1.jpg")

    target = promote(captures / name, "rewe", eval_set)

    assert re.fullmatch(r"rewe-[0-9a-f]{6}", target.name)
    assert sorted(path.name for path in target.iterdir()) == [
        "1.jpg",
        "expected.json",
        "labels.tsv",
    ]
    image = (target / "1.jpg").read_bytes()
    assert image != original.read_bytes()
    assert not Image.open(BytesIO(image)).getexif()
    want = json.loads((CORPUS / "rewe-sideways" / "expected.json").read_text())
    assert json.loads((target / "expected.json").read_text()) == want
    labels = (target / "labels.tsv").read_text().splitlines()
    assert labels[:3] == [
        "HA-BRUSTFILET\tchicken_breast",
        "UNGAR. SALAMI\tnone",
        "HAEHNCHENSALAMI\t?",
    ]
    for file in target.iterdir():
        assert str(HOUSEHOLD).encode() not in file.read_bytes()
        assert name.split("/")[1].encode() not in file.read_bytes()
    assert (captures / "promoted.tsv").read_text() == f"{name}\t{target.name}\n"
    with pytest.raises(Refused, match=f"already promoted to {target.name}"):
        promote(captures / name, "rewe", eval_set)


def test_a_capture_is_promoted_only_to_a_known_store(tmp_path: Path) -> None:
    name = capture(tmp_path, "", [], answered_by=None)

    with pytest.raises(Refused, match="no chain in CHAINS"):
        promote(tmp_path / name, "pennny", tmp_path / "eval")


def promoted(tmp_path: Path, bucket: FakeBucket) -> tuple[Path, Path]:
    """A pulled capture promoted to `rewe-abc123`, with the eval folder on this machine."""
    captures, eval_set = tmp_path / "captures", tmp_path / "eval"
    name = capture(captures, "", [], answered_by=None)
    folder = captures / name
    (folder / "1.jpg").write_bytes(b"jpeg")
    bucket.objects[RECEIPTS] |= {f"receipts/{name}/1.jpg", f"receipts/{name}/record.json"}
    (eval_set / "rewe-abc123").mkdir(parents=True)
    for file in ("1.jpg", "2.jpg", "expected.json", "labels.tsv"):
        (eval_set / "rewe-abc123" / file).write_text("")
    (captures / "promoted.tsv").write_text(f"{name}\trewe-abc123\n")
    return folder, eval_set


def pushed(bucket: FakeBucket, *files: str) -> None:
    bucket.objects[TRAINING] |= {f"rewe-abc123/{file}" for file in files}


def test_a_dry_run_deletes_nothing(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    pushed(bucket, "1.jpg", "2.jpg", "expected.json", "labels.tsv")
    before = {name: set(keys) for name, keys in bucket.objects.items()}

    ok = forget([folder], bucket, receipts=RECEIPTS, training=TRAINING, eval_set=eval_set)

    assert ok
    assert bucket.objects == before
    assert folder.exists()


def test_a_promoted_capture_goes_once_its_receipt_is_in_the_training_bucket(
    tmp_path: Path,
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    pushed(bucket, "1.jpg", "2.jpg", "expected.json", "labels.tsv")
    run = partial(
        forget, bucket=bucket, receipts=RECEIPTS, training=TRAINING, eval_set=eval_set, yes=True
    )

    assert run([folder])
    assert bucket.objects[RECEIPTS] == set()
    assert len(bucket.objects[TRAINING]) == 4
    assert not folder.exists()
    assert (folder.parents[1] / "promoted.tsv").read_text() == ""
    # Run again after a crash: what is gone stays gone.
    assert run([folder])


def test_a_capture_stays_until_its_whole_receipt_is_in_the_training_bucket(
    tmp_path: Path,
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    pushed(bucket, "1.jpg", "expected.json", "labels.tsv")

    ok = forget([folder], bucket, receipts=RECEIPTS, training=TRAINING, eval_set=eval_set, yes=True)

    assert not ok
    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_an_unpromoted_capture_stays_unless_it_is_unlearnable(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    (folder.parents[1] / "promoted.tsv").write_text("")
    run = partial(
        forget, bucket=bucket, receipts=RECEIPTS, training=TRAINING, eval_set=eval_set, yes=True
    )

    assert not run([folder])
    assert folder.exists()

    assert run([folder], unlearnable="blurry")
    assert bucket.objects[RECEIPTS] == set()
    assert not folder.exists()


def test_a_capture_stays_when_its_receipt_is_not_on_this_machine(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    pushed(bucket, "1.jpg", "expected.json", "labels.tsv")
    shutil.rmtree(eval_set / "rewe-abc123")

    ok = forget([folder], bucket, receipts=RECEIPTS, training=TRAINING, eval_set=eval_set, yes=True)

    assert not ok
    assert bucket.objects[RECEIPTS]
    assert folder.exists()


def test_only_a_capture_folder_can_be_forgotten(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)

    with pytest.raises(SystemExit, match="not a capture folder"):
        forget(
            [folder.parent],
            bucket,
            receipts=RECEIPTS,
            training=TRAINING,
            eval_set=eval_set,
            unlearnable="blurry",
            yes=True,
        )

    assert bucket.objects[RECEIPTS]
    assert folder.exists()
