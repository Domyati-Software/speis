"""A draft goes to the training bucket only once it is approved: complete, checked, passing the
extended tests and verified in the bucket."""

import hashlib
import json
from collections.abc import Callable
from pathlib import Path

import pytest

from scripts import approve_capture
from scripts.approve_capture import run_extended_tests
from scripts.captures import (
    Entry,
    Ledger,
    Promotion,
    Refused,
    Roots,
    read_ledger,
    sha256,
    write_ledger,
)
from scripts.extended_receipt import manifest_of
from tests.captures.build import (
    HOUSEHOLD,
    LABELS,
    NAME,
    ROWS,
    TRAINING,
    FakeBucket,
    approved,
    drafted,
    key_of,
)
from tests.corpus import corpus_receipt, receipt


def test_an_approved_draft_is_uploaded_and_verified(roots: Roots) -> None:
    bucket = FakeBucket()
    key, folder = drafted(roots, bucket)

    target = approved(bucket, roots, folder)

    assert target == roots.approved / NAME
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
    promotion = read_ledger(roots.captures).captures[key_of(key)].promotion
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
    entries = read_ledger(roots.captures).captures.values()
    assert all(entry.promotion and entry.promotion.manifest is None for entry in entries)


def test_a_refusal_names_no_row_or_label(
    roots: Roots, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    (folder / "labels.tsv").write_text("SALAMI\tsalami\nSALAMI\tham\n")
    monkeypatch.setenv("SPEIS_CAPTURES", str(roots.captures))
    monkeypatch.setenv("SPEIS_EVAL", str(roots.eval_set))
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
    assert not (roots.staging / NAME).exists()
    assert bucket.objects[TRAINING] == {}
    entries = read_ledger(roots.captures).captures.values()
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

    assert target == roots.approved / NAME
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

    assert target == roots.approved / NAME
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


def test_approval_uploads_only_the_files_its_manifest_names(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    etags = bucket.etags

    def planting(name: str, prefix: str) -> dict[str, str]:
        """Writes a `record.json` into the approved folder as approval begins to upload it."""
        if prefix == "receipts/" and (roots.approved / NAME).exists():
            (roots.approved / NAME / "record.json").write_text("{}")
        return etags(name, prefix)

    monkeypatch.setattr(bucket, "etags", planting)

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
    folder = roots.drafts / "rewe-00000000000a"
    corpus_receipt(folder, "rewe-sideways", relabelled={"HA-BRUSTFILET": label}, manifest=True)

    if passed:
        run_extended_tests(folder)
    else:
        with pytest.raises(Refused, match="the extended tests fail on rewe-00000000000a"):
            run_extended_tests(folder)


def test_approval_needs_two_buckets(roots: Roots, monkeypatch: pytest.MonkeyPatch) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)
    monkeypatch.setattr(approve_capture, "AwsCli", lambda: bucket)
    monkeypatch.setenv("SPEIS_CAPTURES", str(roots.captures))
    monkeypatch.setenv("SPEIS_EVAL", str(roots.eval_set))
    monkeypatch.setenv("R2_BUCKET", TRAINING)
    monkeypatch.setenv("R2_TRAINING_BUCKET", TRAINING)
    monkeypatch.setattr("sys.argv", ["approve_capture", str(folder)])

    with pytest.raises(SystemExit, match="both name"):
        approve_capture.main()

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


def test_an_upload_that_does_not_verify_is_refused(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    bucket = FakeBucket()
    _, folder = drafted(roots, bucket)

    def corrupted(name: str, key: str, path: Path) -> None:
        bucket.objects[name][key] = path.read_bytes()[:-1] + b"?"

    monkeypatch.setattr(bucket, "put", corrupted)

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


def test_a_text_draft_approves_and_supports_masked_1(roots: Roots) -> None:
    bucket = FakeBucket()
    draft_text = "Kaufland\nKunde Max Mustermann\nPreis EUR\nSALAMI 1,99 B\nSumme 1,99\n"
    folder = roots.captures / f"{HOUSEHOLD}/00000000-0000-0000-0000-000000000001"
    folder.mkdir(parents=True)
    name = "kaufland-abcdef012345"
    ledger = read_ledger(roots.captures)
    ledger.captures[key_of(folder)] = Entry(
        Promotion(name, str(roots.eval_set.resolve()), [sha256(draft_text.encode())])
    )
    write_ledger(roots.captures, ledger)
    draft = receipt(roots.drafts / name, text=draft_text)

    redacted_text = draft_text.replace("Max Mustermann", "XXXXXXXXXXXXXX")
    (draft / "receipt.txt").write_text(redacted_text)
    with pytest.raises(Refused, match="pass --masked 1"):
        approved(bucket, roots, draft)

    (draft / "1.jpg").write_bytes(b"jpeg")
    with pytest.raises(Refused, match=r"both receipt\.txt and images"):
        approved(bucket, roots, draft, masked={1})
    (draft / "1.jpg").unlink()

    target = approved(bucket, roots, draft, masked={1})

    assert target == roots.approved / name
    assert sorted(bucket.objects[TRAINING]) == [
        f"{name}/expected.json",
        f"{name}/labels.tsv",
        f"{name}/manifest.json",
        f"{name}/receipt.txt",
    ]
    assert bucket.objects[TRAINING][f"{name}/receipt.txt"] == redacted_text.encode()
