"""A capture leaves the receipts bucket and this machine only once the training bucket holds its
approved receipt as approval recorded it, or a person found it unlearnable, or it is a
byte-identical duplicate. Whatever goes wrong keeps it."""

import shutil
from collections.abc import Callable
from pathlib import Path
from uuid import uuid4

import pytest

from scripts import forget_capture
from scripts.captures import Ledger, Refused, Roots, read_ledger, write_ledger
from scripts.extended_receipt import manifest_of
from scripts.forget_capture import forget
from scripts.promote_capture import promote
from tests.captures.build import (
    HOUSEHOLD,
    NAME,
    RECEIPTS,
    TRAINING,
    FakeBucket,
    approved,
    capture,
    drafted,
    key_of,
    pulled,
    pulled_capture,
)
from tests.stock_helpers import kaufland_pdf


def promoted(roots: Roots, bucket: FakeBucket) -> Path:
    """A pulled capture promoted, approved and uploaded, with both folders on this machine."""
    folder, draft = drafted(roots, bucket)
    approved(bucket, roots, draft)
    return folder


def run(
    bucket: FakeBucket,
    roots: Roots,
    *folders: Path,
    receipts: str | None = RECEIPTS,
    training: str = TRAINING,
    unlearnable: str | None = None,
    duplicate_of: Path | None = None,
    local_only: bool = False,
    yes: bool = False,
) -> bool:
    return forget(
        list(folders),
        bucket,
        captures=roots.captures,
        receipts=receipts,
        training=training,
        eval_set=roots.eval_set,
        unlearnable=unlearnable,
        duplicate_of=duplicate_of,
        local_only=local_only,
        yes=yes,
    )


def test_a_dry_run_deletes_nothing(roots: Roots) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    before = {name: dict(objects) for name, objects in bucket.objects.items()}

    assert run(bucket, roots, folder, receipts=None)
    assert run(bucket, roots, folder)
    assert bucket.objects == before
    assert folder.exists()


def test_a_promoted_capture_goes_once_the_training_bucket_matches_its_manifest(
    roots: Roots, capsys: pytest.CaptureFixture[str]
) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)

    assert run(bucket, roots, folder, yes=True)

    assert bucket.objects[RECEIPTS] == {}
    assert len(bucket.objects[TRAINING]) == 5
    assert not folder.exists()
    assert read_ledger(roots.captures) == Ledger()
    assert (roots.approved / NAME).exists()
    assert (
        capsys.readouterr().out
        == f"{key_of(folder)}: deleted from s3://{RECEIPTS} and here (promoted)\n"
    )


@pytest.mark.parametrize(
    "damage",
    [
        lambda objects: objects.pop(f"{NAME}/2.jpg"),
        lambda objects: objects.update({f"{NAME}/2.jpg": b"a stale draft"}),
        lambda objects: objects.update({f"{NAME}/3.jpg": b"another page"}),
    ],
)
def test_a_capture_stays_until_the_training_bucket_matches_its_manifest(
    damage: Callable[[dict[str, bytes]], object], roots: Roots
) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    damage(bucket.objects[TRAINING])

    assert not run(bucket, roots, folder, yes=True)
    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_a_draft_never_approved_keeps_its_capture(roots: Roots) -> None:
    bucket = FakeBucket()
    folder, _ = drafted(roots, bucket)

    assert not run(bucket, roots, folder, yes=True)
    assert folder.exists()


def manifest_only(approved: Path) -> None:
    (approved / "manifest.json").write_text('{"files": []}')


def remade(approved: Path) -> None:
    """The approved folder made again without page 2, its manifest and bucket copy alike."""
    (approved / "2.jpg").unlink()
    files = [approved / name for name in ("1.jpg", "expected.json", "labels.tsv")]
    (approved / "manifest.json").write_bytes(manifest_of(files))


@pytest.mark.parametrize("replace", [manifest_only, remade])
def test_a_replaced_approved_receipt_deletes_nothing(
    replace: Callable[[Path], None], roots: Roots
) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    target = roots.approved / NAME
    replace(target)
    bucket.objects[TRAINING] = {
        f"{NAME}/{path.name}": path.read_bytes() for path in target.iterdir()
    }

    assert not run(bucket, roots, folder, yes=True)
    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_an_unpromoted_capture_stays_unless_it_is_unlearnable(
    roots: Roots, capsys: pytest.CaptureFixture[str]
) -> None:
    bucket = FakeBucket()
    folder = pulled_capture(roots, bucket)

    assert not run(bucket, roots, folder, yes=True)
    assert folder.exists()
    with pytest.raises(Refused, match="needs a reason"):
        run(bucket, roots, folder, yes=True, unlearnable=" ")
    assert folder.exists()

    assert run(bucket, roots, folder, yes=True, unlearnable="blurry SALAMI")
    assert bucket.objects[RECEIPTS] == {}
    assert not folder.exists()
    assert "SALAMI" not in capsys.readouterr().out


def test_an_unlearnable_capture_needs_its_record_here(roots: Roots) -> None:
    bucket = FakeBucket()
    folder, _ = drafted(roots, bucket)
    (folder / "record.json").unlink()

    with pytest.raises(Refused, match=r"has no record\.json"):
        run(bucket, roots, folder, yes=True, unlearnable="blurry")

    assert len(bucket.objects[RECEIPTS]) == 2


def test_a_capture_never_here_is_not_deleted(roots: Roots) -> None:
    """A key from anywhere, such as a review's text, that names no capture on this machine."""
    bucket = FakeBucket()
    folder = roots.captures / str(HOUSEHOLD) / str(uuid4())
    bucket.objects[RECEIPTS][f"receipts/{key_of(folder)}/1.jpg"] = b""

    assert not run(bucket, roots, folder, yes=True, unlearnable="duplicate")
    bucket.objects[RECEIPTS].clear()
    assert not run(bucket, roots, folder, yes=True, unlearnable="duplicate")


def test_a_capture_gone_from_this_machine_counts_as_deleted_once_marked_and_empty(
    roots: Roots,
) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    shutil.rmtree(folder)

    assert not run(bucket, roots, folder, yes=True)
    ledger = read_ledger(roots.captures)
    ledger.captures[key_of(folder)].forgetting = True
    write_ledger(roots.captures, ledger)
    assert not run(bucket, roots, folder, yes=True)
    assert not run(bucket, roots, folder, receipts=None)

    bucket.objects[RECEIPTS].clear()
    assert run(bucket, roots, folder, yes=True)
    assert read_ledger(roots.captures) == Ledger()


def test_a_run_cut_short_after_the_bucket_completes(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    ledger = read_ledger(roots.captures)

    def denied(path: Path) -> None:
        raise PermissionError(13, "Permission denied", str(path))

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "rmtree", denied)
        assert not run(bucket, roots, folder, yes=True)
    assert bucket.objects[RECEIPTS] == {}
    assert read_ledger(roots.captures).captures[key_of(folder)].forgetting
    promotion = ledger.captures[key_of(folder)].promotion
    assert read_ledger(roots.captures).captures[key_of(folder)].promotion == promotion

    assert run(bucket, roots, folder, yes=True)
    assert not folder.exists()
    assert read_ledger(roots.captures) == Ledger()


def test_swapped_buckets_delete_nothing(roots: Roots, monkeypatch: pytest.MonkeyPatch) -> None:
    """R2_BUCKET names the training bucket: the capture is not there, so nothing goes."""
    bucket = FakeBucket()
    folder, _ = drafted(roots, bucket)

    assert not run(
        bucket, roots, folder, receipts=TRAINING, training=RECEIPTS, unlearnable="x", yes=True
    )
    assert folder.exists()
    monkeypatch.setattr(forget_capture, "AwsCli", lambda: bucket)
    monkeypatch.setenv("SPEIS_CAPTURES", str(roots.captures))
    monkeypatch.setenv("SPEIS_EVAL", str(roots.eval_set))
    monkeypatch.setenv("R2_BUCKET", TRAINING)
    monkeypatch.setenv("R2_TRAINING_BUCKET", TRAINING)
    monkeypatch.setattr("sys.argv", ["forget_capture", str(folder), "--unlearnable", "x", "--yes"])
    with pytest.raises(SystemExit, match="both name"):
        forget_capture.main()
    assert folder.exists()
    assert len(bucket.objects[RECEIPTS]) == 2


@pytest.mark.parametrize(
    "where", ["outside", "parent", "other record", "linked", "linked here", "household linked"]
)
def test_only_a_capture_folder_under_the_captures_can_be_forgotten(
    where: str, roots: Roots, tmp_path: Path
) -> None:
    bucket = FakeBucket()
    folder, _ = drafted(roots, bucket)
    if where == "outside":
        target = tmp_path / "elsewhere" / folder.parent.name / folder.name
        shutil.copytree(folder, target)
    elif where == "parent":
        target = folder.parent
    elif where == "other record":
        target = folder.parent / str(uuid4())
        shutil.copytree(folder, target)
    elif where == "linked":
        shutil.copytree(folder, tmp_path / "elsewhere" / folder.name)
        target = folder.parent / str(uuid4())
        target.symlink_to(tmp_path / "elsewhere" / folder.name)
    elif where == "linked here":
        # Another capture of the captures, valid in itself, behind the name of this one.
        target = folder.parent / str(uuid4())
        target.symlink_to(folder)
    else:
        household = roots.captures / str(uuid4())
        household.symlink_to(folder.parent)
        target = household / folder.name

    with pytest.raises(Refused, match=r"not a capture folder|record of another capture|a link"):
        run(bucket, roots, target, unlearnable="blurry", yes=True)

    assert len(bucket.objects[RECEIPTS]) == 2
    assert folder.exists()


def test_a_dry_run_needs_no_receipts_bucket(
    roots: Roots, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = roots.captures / capture(roots.captures, "", [], answered_by=None)
    monkeypatch.setenv("SPEIS_CAPTURES", str(roots.captures))
    monkeypatch.setenv("SPEIS_EVAL", str(roots.eval_set))
    monkeypatch.delenv("R2_BUCKET", raising=False)

    monkeypatch.setattr("sys.argv", ["forget_capture", str(folder)])
    with pytest.raises(SystemExit) as dry:
        forget_capture.main()
    monkeypatch.setattr("sys.argv", ["forget_capture", str(folder), "--yes"])
    with pytest.raises(SystemExit, match="need R2_BUCKET"):
        forget_capture.main()

    assert dry.value.code == 1
    assert "kept: not promoted" in capsys.readouterr().out
    assert folder.exists()


def duplicates(
    roots: Roots, bucket: FakeBucket, second: list[bytes], second_there: list[bytes] | None = None
) -> tuple[Path, Path]:
    """Two two-page captures of one household, here and in the receipts bucket, the second with
    `second` here and `second_there`, else the same, in the bucket."""
    folders = []
    for here, there in (([b"page one", b"page two"],) * 2, (second, second_there or second)):
        folder = roots.captures / capture(
            roots.captures, "", [], answered_by=None, pages=here, images=2
        )
        prefix = f"receipts/{key_of(folder)}"
        bucket.objects[RECEIPTS] |= {f"{prefix}/{n}.jpg": page for n, page in enumerate(there, 1)}
        bucket.objects[RECEIPTS][f"{prefix}/record.json"] = b""
        folders.append(folder)
    return folders[0], folders[1]


@pytest.mark.parametrize(
    ("second", "second_there", "gone"),
    [
        ([b"page one", b"page two"], None, True),
        ([b"page one", b"page 2"], None, False),
        ([b"page one"], None, False),
        # Page 2 of the kept capture copied over this capture's own page 2.
        ([b"page one", b"page two"], [b"page one", b"page 2!!"], False),
        ([b"page one", b"page two"], [b"page one"], False),
        ([b"page one", b"page two"], [b"page one", b"page two", b"page three"], False),
    ],
)
def test_a_duplicate_goes_only_with_the_same_images(
    second: list[bytes], second_there: list[bytes] | None, gone: bool, roots: Roots
) -> None:
    bucket = FakeBucket()
    kept, duplicate = duplicates(roots, bucket, second, second_there)

    assert run(bucket, roots, duplicate, duplicate_of=kept, yes=True) is gone
    assert duplicate.exists() is not gone
    assert kept.exists()
    with pytest.raises(Refused, match="is the capture kept"):
        run(bucket, roots, kept, duplicate_of=kept, yes=True)


def test_a_duplicate_needs_the_kept_captures_own_images(roots: Roots) -> None:
    bucket = FakeBucket()
    kept, duplicate = duplicates(roots, bucket, [b"page one", b"page two"])
    bucket.objects[RECEIPTS][f"receipts/{key_of(kept)}/2.jpg"] = b"page 2"

    assert not run(bucket, roots, duplicate, duplicate_of=kept, yes=True)
    assert not run(bucket, roots, duplicate, duplicate_of=kept, receipts=None)
    assert duplicate.exists()


def test_a_capture_the_bucket_no_longer_has_goes_from_this_machine_alone(roots: Roots) -> None:
    bucket = FakeBucket()
    folder = pulled_capture(roots, bucket)
    incomplete = roots.captures / str(HOUSEHOLD) / str(uuid4())
    incomplete.mkdir()
    (incomplete / "1.jpg").write_bytes(b"jpeg")

    assert not run(bucket, roots, folder, local_only=True, yes=True)
    assert folder.exists()
    with pytest.raises(Refused, match="need R2_BUCKET"):
        run(bucket, roots, folder, receipts=None, local_only=True)

    bucket.objects[RECEIPTS].clear()
    assert not run(bucket, roots, folder, yes=True, unlearnable="blurry")
    assert run(bucket, roots, folder, incomplete, local_only=True, yes=True)
    assert not folder.exists()
    assert not incomplete.exists()


def test_an_unlearnable_promoted_capture_takes_its_draft_along(roots: Roots) -> None:
    bucket = FakeBucket()
    folder, draft = drafted(roots, bucket)
    other, approved_draft = drafted(roots, bucket, name="rewe-0123456789ac")
    target = approved(bucket, roots, approved_draft)

    assert run(bucket, roots, folder, other, unlearnable="blurry", yes=True)

    assert not draft.exists()
    assert target.exists()
    assert read_ledger(roots.captures) == Ledger()


def test_forgotten_captures_leave_the_details(roots: Roots) -> None:
    bucket = FakeBucket()
    folder = promoted(roots, bucket)
    other = f"{HOUSEHOLD}/{uuid4()}"
    details = roots.captures / "triage.tsv"
    details.write_text(
        f"rows_missed\trewe\t{key_of(folder)}\t\tread as other\n"
        f"units\trewe\t{other}\tSALAMI\treads 1, kept 2\n"
    )

    assert run(bucket, roots, folder, yes=True)

    assert details.read_text() == f"units\trewe\t{other}\tSALAMI\treads 1, kept 2\n"
    assert details.stat().st_mode & 0o777 == 0o600


def test_a_dry_run_after_a_run_cut_short_changes_nothing(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The capture went, its draft stayed: a dry run keeps the mark, the next run takes the
    draft and only then drops the mark."""
    bucket = FakeBucket()
    folder, draft = drafted(roots, bucket)
    rmtree = shutil.rmtree

    def draft_denied(path: Path) -> None:
        if path == draft:
            raise PermissionError(13, "Permission denied", str(path))
        rmtree(path)

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "rmtree", draft_denied)
        assert not run(bucket, roots, folder, unlearnable="blurry", yes=True)
    ledger = (roots.captures / "ledger.json").read_bytes()

    assert run(bucket, roots, folder)
    assert (roots.captures / "ledger.json").read_bytes() == ledger
    assert draft.exists()

    assert run(bucket, roots, folder, yes=True)
    assert not draft.exists()
    assert read_ledger(roots.captures) == Ledger()


def test_a_duplicate_cut_short_while_deleting_goes_on_the_next_run(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its images were found the same before deleting began, so what is left of it goes."""
    bucket = FakeBucket()
    kept, duplicate = duplicates(roots, bucket, [b"page one", b"page two"])
    first_page = f"receipts/{key_of(duplicate)}/1.jpg"

    def cut_short(name: str, prefix: str) -> None:
        del bucket.objects[name][first_page]
        raise OSError("connection reset")

    with monkeypatch.context() as patch:
        patch.setattr(bucket, "remove", cut_short)
        with pytest.raises(OSError, match="connection reset"):
            run(bucket, roots, duplicate, duplicate_of=kept, yes=True)

    assert run(bucket, roots, duplicate, duplicate_of=kept, yes=True)
    assert not duplicate.exists()
    assert not any(
        key.startswith(f"receipts/{key_of(duplicate)}/") for key in bucket.objects[RECEIPTS]
    )
    assert kept.exists()


def test_a_draft_is_looked_for_where_it_was_promoted(roots: Roots, tmp_path: Path) -> None:
    """With SPEIS_EVAL changed since promotion, forget keeps the capture rather than leave the
    draft behind unseen."""
    bucket = FakeBucket()
    folder, draft = drafted(roots, bucket)

    assert not run(
        bucket,
        Roots(roots.captures, tmp_path / "elsewhere"),
        folder,
        unlearnable="blurry",
        yes=True,
    )
    assert folder.exists()
    assert draft.exists()

    assert run(bucket, roots, folder, unlearnable="blurry", yes=True)
    assert not draft.exists()


def test_duplicate_pdf_captures_can_be_forgotten_and_cross_kind_is_refused(roots: Roots) -> None:
    bucket = FakeBucket()
    pdf = kaufland_pdf("SALAMI 1,99 B")
    kept = roots.captures / capture(roots.captures, "", [], answered_by=None, kind="pdf", pdf=pdf)
    dup = roots.captures / capture(roots.captures, "", [], answered_by=None, kind="email", pdf=pdf)
    photo = roots.captures / capture(
        roots.captures, "", [], answered_by=None, kind="photo", pages=[b"jpeg"]
    )
    for folder in (kept, dup, photo):
        pulled(bucket, folder)

    assert not run(bucket, roots, dup, duplicate_of=photo, yes=True)
    assert dup.exists()

    assert run(bucket, roots, dup, duplicate_of=kept, yes=True)
    assert not dup.exists()
    assert kept.exists()


def test_a_promoted_and_approved_pdf_capture_can_be_forgotten(roots: Roots) -> None:
    bucket = FakeBucket()
    pdf = kaufland_pdf("SALAMI 1,99 B")
    folder = roots.captures / capture(roots.captures, "", [], answered_by=None, kind="pdf", pdf=pdf)
    pulled(bucket, folder)

    draft = promote(
        folder,
        "kaufland",
        bucket,
        receipts=RECEIPTS,
        captures=roots.captures,
        eval_set=roots.eval_set,
    )
    (draft / "labels.tsv").write_text("SALAMI\tsalami\n")
    approved(bucket, roots, draft)

    assert run(bucket, roots, folder, yes=True)
    assert not folder.exists()
    assert bucket.objects[RECEIPTS] == {}
    assert (roots.approved / draft.name / "receipt.txt").is_file()
