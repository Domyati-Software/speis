"""A learned capture becomes a redacted draft receipt of the extended set, unlinked from its
household, and goes to the training bucket only once it is approved: complete, checked, passing
the extended tests and verified in the bucket."""

import hashlib
import json
import re
import shutil
import subprocess
import sys
from collections.abc import Callable, Set
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from PIL import Image

from scripts import approve_capture, promote_capture
from scripts import captures as captures_module
from scripts.approve_capture import approve, run_extended_tests
from scripts.captures import REPO, Entry, Ledger, Promotion, Refused, read_ledger, write_ledger
from scripts.extended_receipt import layout, manifest_of, sha256
from scripts.promote_capture import promote
from tests.test_receipt_matching import CORPUS
from tests.test_triage_captures import GEMINI, HOUSEHOLD, capture, model, reviewed, rows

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


@pytest.fixture
def roots(tmp_path: Path) -> Roots:
    """The captures and the extended set, side by side."""
    return tmp_path / "captures", tmp_path / "eval"


def pulled(bucket: FakeBucket, folder: Path) -> FakeBucket:
    """`bucket` holding the capture `folder` as this machine has it."""
    key = f"{folder.parent.name}/{folder.name}"
    files = folder.iterdir() if folder.is_dir() else []
    bucket.objects[RECEIPTS] |= {f"receipts/{key}/{path.name}": path.read_bytes() for path in files}
    return bucket


def promoting(folder: Path, store: str, roots: Roots, bucket: FakeBucket | None = None) -> Path:
    """Promote the capture `folder`, the receipts bucket holding it as pulled unless given."""
    captures, eval_set = roots
    bucket = bucket or pulled(FakeBucket(), folder)
    return promote(folder, store, bucket, receipts=RECEIPTS, captures=captures, eval_set=eval_set)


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


@pytest.mark.ocr
def test_a_promoted_capture_is_a_redacted_draft_without_its_household(roots: Roots) -> None:
    captures, eval_set = roots
    review = [
        reviewed("HA-BRUSTFILET", food="chicken_breast"),
        reviewed("UNGAR. SALAMI", "not_food"),
    ]
    name = capture(captures, "", [model(rows("rewe-sideways"), "rewe")], GEMINI, review)
    original = CORPUS / "rewe-sideways" / "1.jpg"
    shutil.copy(original, captures / name / "1.jpg")

    target = promoting(captures / name, "rewe", roots)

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
    assert read_ledger(captures).captures == {
        name: Entry(Promotion(target.name, str(eval_set.resolve()), [sha256(image)]))
    }
    with pytest.raises(Refused, match=f"already promoted to {target.name}"):
        promoting(captures / name, "rewe", roots)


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
    on_disk: list[str], counted: int, roots: Roots
) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures, images=counted)
    for file in on_disk:
        (folder / file).write_bytes(b"jpeg")

    with pytest.raises(Refused, match=f"counts {counted} images"):
        promoting(folder, "rewe", roots)

    assert not eval_set.exists()
    assert read_ledger(captures) == Ledger()


@pytest.mark.usefixtures("unread")
@pytest.mark.parametrize(
    "change",
    [
        lambda bucket, key: bucket.update({f"receipts/{key}/1.jpg": b"another capture's page"}),
        lambda bucket, key: bucket.pop(f"receipts/{key}/1.jpg"),
        lambda bucket, key: bucket.update({f"receipts/{key}/2.jpg": b"a page"}),
    ],
)
def test_only_the_pages_the_receipts_bucket_has_are_promoted(
    change: Callable[[dict[str, bytes], str], object], roots: Roots
) -> None:
    """A page copied over this capture's here never becomes its approved copy."""
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")
    bucket = pulled(FakeBucket(), folder)
    change(bucket.objects[RECEIPTS], f"{folder.parent.name}/{folder.name}")

    with pytest.raises(Refused, match="s3://"):
        promoting(folder, "rewe", roots, bucket)

    assert read_ledger(captures) == Ledger()
    assert not eval_set.exists()


@pytest.mark.usefixtures("unread")
def test_a_promotion_cut_short_resumes_under_its_name(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")

    def interrupted(*_: object) -> str:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(promote_capture, "expected", interrupted)
        with pytest.raises(KeyboardInterrupt):
            promoting(folder, "rewe", roots)
    [entry] = read_ledger(captures).captures.values()
    assert entry.promotion
    reserved = entry.promotion.receipt
    target = promoting(folder, "rewe", roots)

    assert target.name == reserved
    assert [path.name for path in (eval_set / "drafts").iterdir()] == [reserved]


@pytest.mark.usefixtures("unread")
def test_a_promotion_is_readable_only_by_this_user(roots: Roots) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")

    target = promoting(folder, "rewe", roots)

    for path in [eval_set, eval_set / "drafts", target]:
        assert path.stat().st_mode & 0o777 == 0o700, path
    for path in [captures / "ledger.json", *target.iterdir()]:
        assert path.stat().st_mode & 0o777 == 0o600, path


def test_a_capture_is_promoted_only_to_a_known_store(roots: Roots) -> None:
    captures = roots[0]
    name = capture(captures, "", [], answered_by=None)

    with pytest.raises(Refused, match="no chain in CHAINS"):
        promoting(captures / name, "pennny", roots)


@pytest.mark.parametrize(
    "where",
    [
        lambda captures, eval_set: (captures, captures),
        lambda captures, eval_set: (captures, captures / "eval"),
        lambda captures, eval_set: (captures, captures.parent),
        lambda captures, eval_set: (captures, REPO / "eval"),
        lambda captures, eval_set: (REPO / "captures", eval_set),
        lambda captures, eval_set: (captures, REPO.parent),
    ],
)
def test_the_roots_lie_apart_from_each_other_and_the_checkout(
    where: Callable[[Path, Path], tuple[Path, Path]], roots: Roots
) -> None:
    captures, eval_set = where(*roots)

    with pytest.raises(Refused, match=r"overlaps"):
        captures_module.roots(captures, eval_set)


@pytest.mark.parametrize("stage", ["drafts", "approved"])
def test_a_stage_linked_elsewhere_is_refused(stage: str, roots: Roots) -> None:
    captures, eval_set = roots
    name = capture(captures, "", [model(rows("rewe-ebon"), "rewe")], GEMINI, redacted=True)
    eval_set.mkdir()
    (eval_set / stage).symlink_to(captures)

    with pytest.raises(Refused, match="is a link"):
        promoting(captures / name, "rewe", roots)


def test_a_pull_into_the_checkout_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("SPEIS_EVAL", str(tmp_path / "eval"))
    monkeypatch.setenv("SPEIS_CAPTURES", str(REPO / "captures"))
    monkeypatch.setattr("sys.argv", ["captures", "captures"])
    with pytest.raises(SystemExit, match="overlaps the checkout"):
        captures_module.main()

    monkeypatch.setenv("SPEIS_CAPTURES", str(tmp_path / "captures"))
    captures_module.main()

    assert capsys.readouterr().out == f"{tmp_path / 'captures'}\n"
    assert (tmp_path / "captures").stat().st_mode & 0o777 == 0o700
    assert not (REPO / "captures").exists()


def test_a_record_of_another_capture_is_refused(roots: Roots) -> None:
    captures = roots[0]
    name = capture(captures, "", [], answered_by=None)
    moved = captures / str(HOUSEHOLD) / str(uuid4())
    (captures / name).rename(moved)

    with pytest.raises(Refused, match="record of another capture"):
        promoting(moved, "rewe", roots)


def test_an_approved_draft_is_uploaded_and_verified(roots: Roots) -> None:
    bucket = FakeBucket()
    key, folder = drafted(roots, bucket)

    target = approved(bucket, roots, folder)

    assert target == roots[1] / "approved" / NAME
    assert not folder.exists()
    files = ["1.jpg", "2.jpg", "expected.json", "labels.tsv"]
    manifest = (target / "manifest.json").read_bytes()
    assert json.loads(manifest)["files"] == [
        {
            "name": file,
            "sha256": hashlib.sha256((target / file).read_bytes()).hexdigest(),
            "md5": hashlib.md5((target / file).read_bytes()).hexdigest(),
        }
        for file in files
    ]
    assert sorted(bucket.objects[TRAINING]) == [
        f"{NAME}/{file}" for file in [*files, "manifest.json"]
    ]
    promotion = read_ledger(roots[0]).captures[f"{key.parent.name}/{key.name}"].promotion
    assert promotion
    assert promotion.manifest == hashlib.sha256(manifest).hexdigest()


def rows_of(*names: str) -> str:
    rows = [{"text": name, "name": name, "units": 1} for name in names]
    return json.dumps({"rows": rows, "missing": None})


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda f: (f / "labels.tsv").write_text("SALAMI\t?\n"), "line 1 has no catalog key"),
        (lambda f: (f / "labels.tsv").write_text(""), "lacks 1 row names"),
        (lambda f: (f / "labels.tsv").write_text("SALAMI\tsalami\tham\n"), "3 columns"),
        (lambda f: (f / "labels.tsv").write_text(f"{LABELS}{LABELS}"), "line 2 repeats a row"),
        (lambda f: (f / "labels.tsv").write_text(f"{LABELS}BROT\tnone\n"), "line 2 names no row"),
        (lambda f: (f / "expected.json").write_text(rows_of("SALAMI", "BROT")), "lacks 1 row"),
        (lambda f: (f / "expected.json").write_text(rows_of()), "rows"),
        (lambda f: (f / "expected.json").write_text("[]"), "expected.json"),
        (
            lambda f: (f / "expected.json").write_text(ROWS.replace("null", '"most"')),
            "expected.json",
        ),
        (
            lambda f: (f / "expected.json").write_text(ROWS.replace("}\n", ', "household": 1}')),
            "household",
        ),
        (lambda f: (f / "expected.json").unlink(), r"lacks \['expected.json'\]"),
        (lambda f: (f / "record.json").write_text("{}"), "record.json"),
        (lambda f: (f / "manifest.json").write_text("{}"), "manifest.json"),
        (lambda f: (f / "1.jpg").unlink(), "not 1.jpg on"),
    ],
)
def test_an_unchecked_draft_is_not_approved(
    change: Callable[[Path], object], reason: str, roots: Roots
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    change(folder)

    with pytest.raises(Refused, match=reason):
        approved(bucket, roots, folder)

    assert folder.exists()
    assert bucket.objects[TRAINING] == {}
    entries = read_ledger(roots[0]).captures.values()
    assert all(entry.promotion and entry.promotion.manifest is None for entry in entries)


def test_a_refusal_names_no_row_or_label(
    roots: Roots, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    (folder / "labels.tsv").write_text("SALAMI\tsalami\nSALAMI\tham\n")
    monkeypatch.setenv("SPEIS_CAPTURES", str(roots[0]))
    monkeypatch.setenv("SPEIS_EVAL", str(roots[1]))
    monkeypatch.setattr("sys.argv", ["approve_capture", str(folder)])

    with pytest.raises(SystemExit) as refused:
        approve_capture.main()

    assert "SALAMI" not in str(refused.value.code)
    assert "salami" not in str(refused.value.code)
    assert "ham" not in str(refused.value.code)


def test_a_draft_that_lost_a_page_is_not_approved(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    (folder / "2.jpg").unlink()

    with pytest.raises(Refused, match="promotion wrote 2 pages, the draft has 1"):
        approved(bucket, roots, folder, masked={2})

    assert bucket.objects[TRAINING] == {}


def test_a_page_differs_from_promotion_only_where_masked(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    (folder / "2.jpg").write_bytes(b"page two, masked")

    for masked in (set(), {1}):
        with pytest.raises(Refused, match="page 2 is not the page promotion wrote"):
            approved(bucket, roots, folder, masked=masked)

    assert approved(bucket, roots, folder, masked={2}).parent.name == "approved"


def test_a_draft_failing_the_extended_tests_is_not_approved(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    seen = []

    def fails(draft: Path) -> None:
        seen.append(sorted(path.name for path in draft.iterdir()))
        raise Refused("the extended tests fail")

    with pytest.raises(Refused, match="the extended tests fail"):
        approved(bucket, roots, folder, check=fails)

    assert seen == [["1.jpg", "2.jpg", "expected.json", "labels.tsv", "manifest.json"]]
    assert folder.parent.name == "drafts"
    assert folder.exists()
    assert sorted(path.name for path in folder.iterdir()) == seen[0][:-1]
    assert not (roots[1] / "staging" / NAME).exists()
    assert bucket.objects[TRAINING] == {}
    entries = read_ledger(roots[0]).captures.values()
    assert all(entry.promotion and entry.promotion.manifest is None for entry in entries)


def test_a_draft_corrected_after_failing_the_extended_tests_is_approved(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    (folder / "labels.tsv").write_text("SALAMI\tham\n")

    def labelled_salami(stage: Path) -> None:
        if (stage / "labels.tsv").read_text() != LABELS:
            raise Refused("the extended tests fail")

    with pytest.raises(Refused, match="the extended tests fail"):
        approved(bucket, roots, folder, check=labelled_salami)
    (folder / "labels.tsv").write_text(LABELS)
    target = approved(bucket, roots, folder, check=labelled_salami)

    assert target == roots[1] / "approved" / NAME
    assert not folder.exists()
    assert len(bucket.objects[TRAINING]) == 5


def test_an_approval_cut_short_before_the_move_runs_again_on_the_draft(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)

    def recorded_then_cut_short(captures: Path, ledger: Ledger) -> None:
        write_ledger(captures, ledger)
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(approve_capture, "write_ledger", recorded_then_cut_short)
        with pytest.raises(KeyboardInterrupt):
            approved(bucket, roots, folder)
    assert bucket.objects[TRAINING] == {}
    target = approved(bucket, roots, folder)

    assert target == roots[1] / "approved" / NAME
    assert not folder.exists()
    assert len(bucket.objects[TRAINING]) == 5


def test_approval_uploads_only_what_it_checked(roots: Roots) -> None:
    """`rows` given twice: the check reads the last, so the first never reaches the bucket."""
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    hidden = str(HOUSEHOLD)
    planted = json.dumps({"rows": [{"text": hidden, "name": hidden, "units": 1}]})
    (folder / "expected.json").write_text(planted[:-1] + ", " + ROWS[1:])

    target = approved(bucket, roots, folder)

    assert json.loads((target / "expected.json").read_text()) == json.loads(ROWS)
    assert all(hidden.encode() not in content for content in bucket.objects[TRAINING].values())


class Planting(FakeBucket):
    """Writes a `record.json` into the approved folder as approval begins to upload it."""

    def __init__(self, eval_set: Path) -> None:
        super().__init__()
        self.eval_set = eval_set

    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        approved = self.eval_set / "approved" / NAME
        if prefix == "receipts/" and approved.exists():
            (approved / "record.json").write_text("{}")
        return super().etags(bucket, prefix)


def test_approval_uploads_only_the_files_its_manifest_names(roots: Roots) -> None:
    bucket = Planting(roots[1])
    _, folder = drafted(roots, bucket)

    with pytest.raises(Refused, match=r"record\.json"):
        approved(bucket, roots, folder)

    files = ["1.jpg", "2.jpg", "expected.json", "labels.tsv", "manifest.json"]
    assert sorted(bucket.objects[TRAINING]) == [f"{NAME}/{file}" for file in files]


@pytest.mark.ocr
@pytest.mark.parametrize(("label", "passed"), [("chicken_breast", True), ("salami", False)])
def test_approval_runs_the_extended_tests_on_the_draft_alone(
    label: str, passed: bool, roots: Roots
) -> None:
    """A corpus photo as a draft, labelled right or with one wrong label: the extended tests read
    it with OCR and match its rows in a pytest of their own, with its labels alone."""
    folder = roots[1] / "drafts" / "rewe-00000000000a"
    folder.mkdir(parents=True)
    for file in ("1.jpg", "expected.json"):
        shutil.copy(CORPUS / "rewe-sideways" / file, folder / file)
    public = dict(
        line.split("\t") for line in (CORPUS.parent / "labels.tsv").read_text().splitlines()
    )
    rows = json.loads((folder / "expected.json").read_text())["rows"]
    labels = {row["name"]: public[row["name"]] for row in rows} | {"HA-BRUSTFILET": label}
    (folder / "labels.tsv").write_text("".join(f"{n}\t{v}\n" for n, v in labels.items()))
    (folder / "manifest.json").write_bytes(manifest_of(layout(folder, approved=False)))

    if passed:
        run_extended_tests(folder)
    else:
        with pytest.raises(Refused, match="the extended tests fail on rewe-00000000000a"):
            run_extended_tests(folder)


def test_approval_needs_two_buckets(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)

    with pytest.raises(Refused, match="both name"):
        approved(bucket, roots, folder, receipts=TRAINING)

    assert folder.parent.name == "drafts"
    assert bucket.objects[TRAINING] == {}


def test_approval_never_writes_into_the_receipts_bucket(roots: Roots) -> None:
    """The training bucket given as the receipts bucket: it holds `receipts/`."""
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    bucket.objects[TRAINING]["receipts/a/b/1.jpg"] = b"raw"

    with pytest.raises(Refused, match="holds receipts/"):
        approved(bucket, roots, folder)

    assert list(bucket.objects[TRAINING]) == ["receipts/a/b/1.jpg"]


def test_a_prefix_holding_another_receipt_is_left_alone(roots: Roots) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    bucket.objects[TRAINING][f"{NAME}/1.jpg"] = b"another receipt"

    with pytest.raises(Refused, match="already holds other content"):
        approved(bucket, roots, folder)

    assert bucket.objects[TRAINING] == {f"{NAME}/1.jpg": b"another receipt"}


def test_an_upload_that_does_not_verify_is_refused(roots: Roots) -> None:
    bucket = FakeBucket(corrupt=True)
    _, folder = drafted(roots, bucket)

    with pytest.raises(Refused, match="has other content"):
        approved(bucket, roots, folder)


def test_an_upload_cut_short_completes_on_the_approved_folder(roots: Roots) -> None:
    bucket = FakeBucket()
    target = approved(bucket, roots, drafted(roots, bucket)[1])
    del bucket.objects[TRAINING][f"{NAME}/2.jpg"]

    assert approved(bucket, roots, target) == target
    assert len(bucket.objects[TRAINING]) == 5


@pytest.mark.parametrize(
    "replace",
    [
        lambda folder: (folder / "manifest.json").write_text('{"files": []}'),
        lambda folder: (folder / "2.jpg").unlink(),
        # The whole folder made again, consistent but not what approval recorded.
        lambda folder: (
            (folder / "2.jpg").unlink(),
            (folder / "manifest.json").write_bytes(
                manifest_of([folder / "1.jpg", folder / "expected.json", folder / "labels.tsv"])
            ),
        ),
    ],
)
def test_a_replaced_approved_receipt_is_not_uploaded(
    replace: Callable[[Path], object], roots: Roots
) -> None:
    bucket = FakeBucket()
    target = approved(bucket, roots, drafted(roots, bucket)[1])
    bucket.objects[TRAINING].clear()
    replace(target)

    with pytest.raises(Refused, match="manifest"):
        approved(bucket, roots, target)

    assert bucket.objects[TRAINING] == {}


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


@pytest.mark.usefixtures("unread")
def test_a_promotion_cut_short_and_redone_for_another_store_leaves_nothing(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")

    def interrupted(*_: object) -> str:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(promote_capture, "expected", interrupted)
        with pytest.raises(KeyboardInterrupt):
            promoting(folder, "other", roots)
    target = promoting(folder, "rewe", roots)

    assert [path.name for path in (eval_set / "drafts").iterdir()] == [target.name]
    [entry] = read_ledger(captures).captures.values()
    assert entry.promotion
    assert entry.promotion.eval_set == str(eval_set.resolve())


@pytest.mark.usefixtures("unread")
def test_a_capture_is_promoted_again_only_where_it_was_promoted(
    roots: Roots, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With SPEIS_EVAL changed since a promotion, a second one would leave the first draft where
    forget no longer looks."""
    captures, eval_set = roots
    folder = redacted_capture(captures)
    (folder / "1.jpg").write_bytes(b"jpeg")

    def interrupted(*_: object) -> str:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(promote_capture, "expected", interrupted)
        with pytest.raises(KeyboardInterrupt):
            promoting(folder, "rewe", roots)
    with pytest.raises(Refused, match="set SPEIS_EVAL"):
        promoting(folder, "rewe", (captures, tmp_path / "elsewhere"))

    [entry] = read_ledger(captures).captures.values()
    assert entry.promotion
    assert entry.promotion.eval_set == str(eval_set.resolve())
    assert not (tmp_path / "elsewhere" / "drafts").exists()
