"""A learned capture becomes a redacted receipt of the extended set, unlinked from its household.
It goes to the training bucket only once approved, and leaves the receipts bucket only once the
training bucket holds that receipt as its manifest says."""

import hashlib
import json
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from PIL import Image

from scripts import forget_capture, promote_capture
from scripts.approve_capture import approve
from scripts.captures import REPO, Refused
from scripts.forget_capture import forget
from scripts.promote_capture import promote
from tests.test_receipt_matching import CORPUS
from tests.test_triage_captures import GEMINI, HOUSEHOLD, capture, model, reviewed, rows

RECEIPTS = "speis-belege"
TRAINING = "speis-belege-training"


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

    def put(self, bucket: str, key: str, path: Path) -> None:
        content = path.read_bytes()
        self.objects[bucket][key] = content[:-1] + b"?" if self.corrupt else content

    def remove(self, bucket: str, prefix: str) -> None:
        for key in self.etags(bucket, prefix):
            del self.objects[bucket][key]


@pytest.fixture
def roots(tmp_path: Path) -> tuple[Path, Path]:
    """The captures and the extended set, side by side."""
    return tmp_path / "captures", tmp_path / "eval"


@pytest.mark.ocr
def test_a_promoted_capture_is_a_redacted_draft_without_its_household(
    roots: tuple[Path, Path],
) -> None:
    captures, eval_set = roots
    review = [
        reviewed("HA-BRUSTFILET", food="chicken_breast"),
        reviewed("UNGAR. SALAMI", "not_food"),
    ]
    name = capture(captures, "", [model(rows("rewe-sideways"), "rewe")], GEMINI, review)
    original = CORPUS / "rewe-sideways" / "1.jpg"
    shutil.copy(original, captures / name / "1.jpg")

    target = promote(captures / name, "rewe", captures=captures, eval_set=eval_set)

    assert target.parent == eval_set / "drafts"
    assert re.fullmatch(r"rewe-[0-9a-f]{12}", target.name)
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
        promote(captures / name, "rewe", captures=captures, eval_set=eval_set)


@pytest.fixture
def unread(monkeypatch: pytest.MonkeyPatch) -> None:
    """OCR reads nothing, so a draft takes the model's rows and needs no real photo."""
    monkeypatch.setattr(promote_capture, "photo_text", lambda images: "")


def redacted_capture(captures: Path, *, images: int = 1) -> Path:
    """A capture collection redacted, read by Gemini, with `images` in its record and none on
    disk."""
    read = [model(rows("rewe-ebon"), "rewe")]
    return captures / capture(captures, "", read, GEMINI, images=images, redacted=True)


@pytest.mark.usefixtures("unread")
@pytest.mark.parametrize(("on_disk", "counted"), [([], 2), (["2.jpg"], 2), (["1.jpg"], 2)])
def test_a_capture_missing_an_image_is_refused(
    on_disk: list[str], counted: int, roots: tuple[Path, Path]
) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures, images=counted)
    for file in on_disk:
        (folder / file).write_bytes(b"jpeg")

    with pytest.raises(Refused, match=f"counts {counted} images"):
        promote(folder, "rewe", captures=captures, eval_set=eval_set)

    assert not eval_set.exists()
    assert not (captures / "promoted.tsv").exists()


@pytest.mark.usefixtures("unread")
def test_a_promotion_cut_short_resumes_under_its_name(
    roots: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")

    def interrupted(*_: object) -> str:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(promote_capture, "expected", interrupted)
        with pytest.raises(KeyboardInterrupt):
            promote(folder, "rewe", captures=captures, eval_set=eval_set)
    reserved = (captures / "promoted.tsv").read_text().split("\t")[1].strip()
    target = promote(folder, "rewe", captures=captures, eval_set=eval_set)

    assert target.name == reserved
    assert [path.name for path in (eval_set / "drafts").iterdir()] == [reserved]
    assert (captures / "promoted.tsv").stat().st_mode & 0o777 == 0o600


def test_a_capture_is_promoted_only_to_a_known_store(roots: tuple[Path, Path]) -> None:
    captures, eval_set = roots
    name = capture(captures, "", [], answered_by=None)

    with pytest.raises(Refused, match="no chain in CHAINS"):
        promote(captures / name, "pennny", captures=captures, eval_set=eval_set)


@pytest.mark.parametrize(
    "eval_set",
    [
        lambda captures: captures,
        lambda captures: captures / "eval",
        lambda captures: captures.parent,
        lambda captures: REPO / "eval",
    ],
)
def test_the_extended_set_lies_apart_from_captures_and_repository(
    eval_set: Callable[[Path], Path], roots: tuple[Path, Path]
) -> None:
    captures, _ = roots
    name = capture(captures, "", [model(rows("rewe-ebon"), "rewe")], GEMINI, redacted=True)

    with pytest.raises(Refused, match=r"overlaps|inside the repository"):
        promote(captures / name, "rewe", captures=captures, eval_set=eval_set(captures))


def test_a_record_of_another_capture_is_refused(roots: tuple[Path, Path]) -> None:
    captures, eval_set = roots
    name = capture(captures, "", [], answered_by=None)
    moved = captures / str(HOUSEHOLD) / str(uuid4())
    (captures / name).rename(moved)

    with pytest.raises(Refused, match="record of another capture"):
        promote(moved, "rewe", captures=captures, eval_set=eval_set)


def draft(
    eval_set: Path, name: str = "rewe-0123456789ab", labels: str = "SALAMI\tsalami\n"
) -> Path:
    """A checked draft as promotion writes it, two pages long."""
    folder = eval_set / "drafts" / name
    folder.mkdir(parents=True)
    (folder / "1.jpg").write_bytes(b"page one")
    (folder / "2.jpg").write_bytes(b"page two")
    (folder / "expected.json").write_text('{"rows": [], "missing": null}\n')
    (folder / "labels.tsv").write_text(labels)
    return folder


def approved(bucket: FakeBucket, roots: tuple[Path, Path], folder: Path) -> Path:
    captures, eval_set = roots
    return approve(folder, bucket, training=TRAINING, captures=captures, eval_set=eval_set)


def test_an_approved_draft_is_uploaded_and_verified(roots: tuple[Path, Path]) -> None:
    bucket = FakeBucket()
    folder = draft(roots[1])

    target = approved(bucket, roots, folder)

    assert target == roots[1] / "approved" / folder.name
    assert not folder.exists()
    files = ["1.jpg", "2.jpg", "expected.json", "labels.tsv"]
    manifest = json.loads((target / "manifest.json").read_text())
    assert manifest["files"] == [
        {
            "name": file,
            "sha256": hashlib.sha256((target / file).read_bytes()).hexdigest(),
            "md5": hashlib.md5((target / file).read_bytes()).hexdigest(),
        }
        for file in files
    ]
    assert sorted(bucket.objects[TRAINING]) == [
        f"{folder.name}/{file}" for file in [*files, "manifest.json"]
    ]


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda folder: (folder / "labels.tsv").write_text("SALAMI\t?\n"), "no label for SALAMI"),
        (lambda folder: (folder / "expected.json").unlink(), r"lacks \['expected.json'\]"),
        (lambda folder: (folder / "record.json").write_text("{}"), "record.json"),
        (lambda folder: (folder / "1.jpg").unlink(), "not 1.jpg on"),
    ],
)
def test_an_unchecked_draft_is_not_approved(
    change: Callable[[Path], object], reason: str, roots: tuple[Path, Path]
) -> None:
    bucket = FakeBucket()
    folder = draft(roots[1])
    change(folder)

    with pytest.raises(Refused, match=reason):
        approved(bucket, roots, folder)

    assert folder.exists()
    assert not (folder / "manifest.json").exists()
    assert bucket.objects[TRAINING] == {}


def test_a_prefix_holding_another_receipt_is_left_alone(roots: tuple[Path, Path]) -> None:
    bucket = FakeBucket()
    folder = draft(roots[1])
    bucket.objects[TRAINING][f"{folder.name}/1.jpg"] = b"another receipt"

    with pytest.raises(Refused, match="already holds other content"):
        approved(bucket, roots, folder)

    assert bucket.objects[TRAINING] == {f"{folder.name}/1.jpg": b"another receipt"}


def test_an_upload_that_does_not_verify_is_refused(roots: tuple[Path, Path]) -> None:
    with pytest.raises(Refused, match="has other content"):
        approved(FakeBucket(corrupt=True), roots, draft(roots[1]))


def test_an_upload_cut_short_completes_on_the_approved_folder(roots: tuple[Path, Path]) -> None:
    bucket = FakeBucket()
    target = approved(bucket, roots, draft(roots[1]))
    del bucket.objects[TRAINING][f"{target.name}/2.jpg"]

    assert approved(bucket, roots, target) == target
    assert len(bucket.objects[TRAINING]) == 5


def test_promotion_and_forgetting_import_no_database() -> None:
    loaded = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys, scripts.promote_capture, scripts.approve_capture, scripts.forget_capture;"
            "print(*sorted({m.split('.')[0] for m in sys.modules} & {'alembic', 'tests'}))",
        ],
        cwd=REPO / "backend",
        capture_output=True,
        text=True,
        check=True,
    )

    assert loaded.stdout.strip() == ""


def promoted(tmp_path: Path, bucket: FakeBucket) -> tuple[Path, Path]:
    """A pulled capture promoted, approved and uploaded, with both folders on this machine."""
    roots = captures, eval_set = tmp_path / "captures", tmp_path / "eval"
    name = capture(captures, "", [], answered_by=None)
    folder = captures / name
    (folder / "1.jpg").write_bytes(b"jpeg")
    bucket.objects[RECEIPTS] |= {f"receipts/{name}/1.jpg": b"", f"receipts/{name}/record.json": b""}
    (captures / "promoted.tsv").write_text(f"{name}\trewe-0123456789ab\n")
    approved(bucket, roots, draft(eval_set))
    return folder, eval_set


def run(
    bucket: FakeBucket,
    folder: Path,
    eval_set: Path,
    *,
    receipts: str | None = RECEIPTS,
    unlearnable: str | None = None,
    yes: bool = False,
) -> bool:
    return forget(
        [folder],
        bucket,
        captures=folder.parents[1],
        receipts=receipts,
        training=TRAINING,
        eval_set=eval_set,
        unlearnable=unlearnable,
        yes=yes,
    )


def test_a_dry_run_deletes_nothing(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    before = {name: dict(objects) for name, objects in bucket.objects.items()}

    assert run(bucket, folder, eval_set, receipts=None)
    assert bucket.objects == before
    assert folder.exists()


def test_a_promoted_capture_goes_once_the_training_bucket_matches_its_manifest(
    tmp_path: Path,
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)

    assert run(bucket, folder, eval_set, yes=True)
    assert bucket.objects[RECEIPTS] == {}
    assert len(bucket.objects[TRAINING]) == 5
    assert not folder.exists()
    assert (folder.parents[1] / "promoted.tsv").read_text() == ""
    # Run again after a crash: what is gone stays gone.
    assert run(bucket, folder, eval_set, yes=True)


@pytest.mark.parametrize(
    "damage",
    [
        lambda objects: objects.pop("rewe-0123456789ab/2.jpg"),
        lambda objects: objects.update({"rewe-0123456789ab/2.jpg": b"a stale draft"}),
        lambda objects: objects.update({"rewe-0123456789ab/3.jpg": b"another page"}),
    ],
)
def test_a_capture_stays_until_the_training_bucket_matches_its_manifest(
    damage: Callable[[dict[str, bytes]], object], tmp_path: Path
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    damage(bucket.objects[TRAINING])

    assert not run(bucket, folder, eval_set, yes=True)
    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_a_draft_never_approved_keeps_its_capture(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    (folder.parents[1] / "promoted.tsv").write_text(
        f"{folder.parent.name}/{folder.name}\trewe-ba\n"
    )
    draft(eval_set, "rewe-ba")

    assert not run(bucket, folder, eval_set, yes=True)
    assert folder.exists()


def test_an_unpromoted_capture_stays_unless_it_is_unlearnable(tmp_path: Path) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    (folder.parents[1] / "promoted.tsv").write_text("")

    assert not run(bucket, folder, eval_set, yes=True)
    assert folder.exists()
    with pytest.raises(Refused, match="needs a reason"):
        run(bucket, folder, eval_set, yes=True, unlearnable=" ")
    assert folder.exists()

    assert run(bucket, folder, eval_set, yes=True, unlearnable="blurry")
    assert bucket.objects[RECEIPTS] == {}
    assert not folder.exists()


def test_a_capture_gone_from_this_machine_counts_as_deleted_only_once_the_bucket_is_empty(
    tmp_path: Path,
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    (folder.parents[1] / "promoted.tsv").write_text("")
    shutil.rmtree(folder)

    assert not run(bucket, folder, eval_set, yes=True)
    assert not run(bucket, folder, eval_set, receipts=None)
    assert bucket.objects[RECEIPTS]

    bucket.objects[RECEIPTS].clear()
    assert run(bucket, folder, eval_set, yes=True)


def test_a_capture_left_on_this_machine_fails_the_run_and_keeps_its_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    ledger = (folder.parents[1] / "promoted.tsv").read_text()

    def denied(path: Path) -> None:
        raise PermissionError(13, "Permission denied", str(path))

    monkeypatch.setattr(forget_capture.shutil, "rmtree", denied)

    assert not run(bucket, folder, eval_set, yes=True)
    assert (folder.parents[1] / "promoted.tsv").read_text() == ledger


@pytest.mark.parametrize("where", ["outside", "parent", "other record"])
def test_only_a_capture_folder_under_the_captures_can_be_forgotten(
    where: str, tmp_path: Path
) -> None:
    bucket = FakeBucket()
    folder, eval_set = promoted(tmp_path, bucket)
    captures = folder.parents[1]
    if where == "outside":
        target = tmp_path / "elsewhere" / folder.parent.name / folder.name
        shutil.copytree(folder, target)
    elif where == "parent":
        target = folder.parent
    else:
        target = folder.parent / str(uuid4())
        shutil.copytree(folder, target)

    with pytest.raises(Refused, match=r"not a capture folder|record of another capture"):
        forget(
            [target],
            bucket,
            captures=captures,
            receipts=RECEIPTS,
            training=TRAINING,
            eval_set=eval_set,
            unlearnable="blurry",
            yes=True,
        )

    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_a_dry_run_needs_no_receipts_bucket(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    captures = tmp_path / "captures"
    folder = captures / capture(captures, "", [], answered_by=None)
    monkeypatch.setenv("SPEIS_CAPTURES", str(captures))
    monkeypatch.setenv("SPEIS_EVAL", str(tmp_path / "eval"))
    monkeypatch.delenv("R2_BUCKET", raising=False)

    monkeypatch.setattr("sys.argv", ["forget_capture", str(folder)])
    with pytest.raises(SystemExit) as dry:
        forget_capture.main()
    monkeypatch.setattr("sys.argv", ["forget_capture", str(folder), "--yes"])
    with pytest.raises(SystemExit, match="deleting needs R2_BUCKET"):
        forget_capture.main()

    assert dry.value.code == 1
    assert "not promoted, so kept" in capsys.readouterr().out
    assert folder.exists()
