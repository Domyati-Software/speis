"""A learned capture becomes a redacted draft receipt of the extended set, unlinked from its
household."""

import json
import re
from collections.abc import Callable, Sequence
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from PIL import Image

from scripts import promote_capture
from scripts.captures import (
    Entry,
    Ledger,
    Promotion,
    Refused,
    Roots,
    read_ledger,
    sha256,
)
from scripts.promote_capture import promote
from tests.captures.build import (
    GEMINI,
    HOUSEHOLD,
    RECEIPTS,
    FakeBucket,
    capture,
    model,
    pulled,
    reviewed,
    rows,
)
from tests.corpus import CORPUS
from tests.stock_helpers import kaufland_pdf, text_pdf


def promoting(folder: Path, store: str, roots: Roots, bucket: FakeBucket | None = None) -> Path:
    """Promote the capture `folder`, the receipts bucket holding it as pulled unless given."""
    bucket = bucket or pulled(FakeBucket(), folder)
    return promote(
        folder, store, bucket, receipts=RECEIPTS, captures=roots.captures, eval_set=roots.eval_set
    )


@pytest.mark.ocr
def test_a_promoted_capture_is_a_redacted_draft_without_its_household(roots: Roots) -> None:
    review = [
        reviewed("HA-BRUSTFILET", food="chicken_breast"),
        reviewed("UNGAR. SALAMI", "not_food"),
    ]
    original = CORPUS / "rewe-sideways" / "1.jpg"
    read = [model(rows("rewe-sideways"), "rewe")]
    name = capture(roots.captures, "", read, GEMINI, review, pages=[original.read_bytes()])

    target = promoting(roots.captures / name, "rewe", roots)

    assert target.parent == roots.drafts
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
    assert read_ledger(roots.captures).captures == {
        name: Entry(Promotion(target.name, str(roots.eval_set.resolve()), [sha256(image)]))
    }
    with pytest.raises(Refused, match=f"already promoted to {target.name}"):
        promoting(roots.captures / name, "rewe", roots)


@pytest.fixture
def unread(monkeypatch: pytest.MonkeyPatch) -> None:
    """OCR reads nothing, so a draft takes the model's rows and needs no real photo."""
    monkeypatch.setattr(promote_capture, "photo_text", lambda images: "")


def redacted_capture(
    captures: Path, pages: Sequence[bytes] = (b"jpeg",), *, images: int | None = None
) -> Path:
    """A capture collection redacted, read by Gemini, with `pages` on disk and `images` in its
    record, else as many."""
    read = [model(rows("rewe-ebon"), "rewe")]
    return captures / capture(captures, "", read, GEMINI, pages=pages, images=images, redacted=True)


@pytest.mark.usefixtures("unread")
@pytest.mark.parametrize(("on_disk", "counted"), [([], 2), (["2.jpg"], 2), (["1.jpg"], 2)])
def test_a_capture_missing_an_image_is_refused(
    on_disk: list[str], counted: int, roots: Roots
) -> None:
    folder = redacted_capture(roots.captures, [], images=counted)
    for file in on_disk:
        (folder / file).write_bytes(b"jpeg")

    with pytest.raises(Refused, match=f"counts {counted} images"):
        promoting(folder, "rewe", roots)

    assert not roots.eval_set.exists()
    assert read_ledger(roots.captures) == Ledger()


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
    folder = redacted_capture(roots.captures)
    bucket = pulled(FakeBucket(), folder)
    change(bucket.objects[RECEIPTS], f"{folder.parent.name}/{folder.name}")

    with pytest.raises(Refused, match="s3://"):
        promoting(folder, "rewe", roots, bucket)

    assert read_ledger(roots.captures) == Ledger()
    assert not roots.eval_set.exists()


def cut_short(folder: Path, store: str, roots: Roots, monkeypatch: pytest.MonkeyPatch) -> None:
    """Promote the capture `folder`, cut short as it writes the draft's `expected.json`."""

    def interrupted(*_: object) -> str:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(promote_capture, "expected", interrupted)
        with pytest.raises(KeyboardInterrupt):
            promoting(folder, store, roots)


@pytest.mark.usefixtures("unread")
def test_a_promotion_cut_short_resumes_under_its_name(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = redacted_capture(roots.captures)
    cut_short(folder, "rewe", roots, monkeypatch)
    [entry] = read_ledger(roots.captures).captures.values()
    assert entry.promotion
    reserved = entry.promotion.receipt
    target = promoting(folder, "rewe", roots)

    assert target.name == reserved
    assert [path.name for path in roots.drafts.iterdir()] == [reserved]


@pytest.mark.usefixtures("unread")
def test_a_promotion_is_readable_only_by_this_user(roots: Roots) -> None:
    folder = redacted_capture(roots.captures)

    target = promoting(folder, "rewe", roots)

    for path in [roots.eval_set, roots.drafts, target]:
        assert path.stat().st_mode & 0o777 == 0o700, path
    for path in [roots.captures / "ledger.json", *target.iterdir()]:
        assert path.stat().st_mode & 0o777 == 0o600, path


def test_a_capture_is_promoted_only_to_a_known_store(roots: Roots) -> None:
    name = capture(roots.captures, "", [], answered_by=None)

    with pytest.raises(Refused, match="no chain in CHAINS"):
        promoting(roots.captures / name, "pennny", roots)


@pytest.mark.parametrize("stage", ["drafts", "approved"])
def test_a_stage_linked_elsewhere_is_refused(stage: str, roots: Roots) -> None:
    name = capture(roots.captures, "", [model(rows("rewe-ebon"), "rewe")], GEMINI, redacted=True)
    roots.eval_set.mkdir()
    (roots.eval_set / stage).symlink_to(roots.captures)

    with pytest.raises(Refused, match="is a link"):
        promoting(roots.captures / name, "rewe", roots)


def test_a_record_of_another_capture_is_refused(roots: Roots) -> None:
    name = capture(roots.captures, "", [], answered_by=None)
    moved = roots.captures / str(HOUSEHOLD) / str(uuid4())
    (roots.captures / name).rename(moved)

    with pytest.raises(Refused, match="record of another capture"):
        promoting(moved, "rewe", roots)


@pytest.mark.usefixtures("unread")
def test_a_promotion_cut_short_and_redone_for_another_store_leaves_nothing(
    roots: Roots, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = redacted_capture(roots.captures)
    cut_short(folder, "other", roots, monkeypatch)
    target = promoting(folder, "rewe", roots)

    assert [path.name for path in roots.drafts.iterdir()] == [target.name]
    [entry] = read_ledger(roots.captures).captures.values()
    assert entry.promotion
    assert entry.promotion.eval_set == str(roots.eval_set.resolve())


@pytest.mark.usefixtures("unread")
def test_a_capture_is_promoted_again_only_where_it_was_promoted(
    roots: Roots, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With SPEIS_EVAL changed since a promotion, a second one would leave the first draft where
    forget no longer looks."""
    folder = redacted_capture(roots.captures)
    cut_short(folder, "rewe", roots, monkeypatch)
    with pytest.raises(Refused, match="set SPEIS_EVAL"):
        promoting(folder, "rewe", Roots(roots.captures, tmp_path / "elsewhere"))

    [entry] = read_ledger(roots.captures).captures.values()
    assert entry.promotion
    assert entry.promotion.eval_set == str(roots.eval_set.resolve())
    assert not (tmp_path / "elsewhere" / "drafts").exists()


def test_a_pdf_capture_is_promoted_to_a_redacted_text_draft(roots: Roots) -> None:
    pdf = text_pdf(
        "Kaufland",
        "Preis EUR",
        "SALAMI 1,99 B",
        "Summe 1,99",
        "EC-Karte 1234-5678",
    )
    review = [reviewed("SALAMI", food="salami")]
    name = capture(
        roots.captures,
        "Kaufland\nPreis EUR\nSALAMI 1,99 B\nSumme 1,99\n",
        [],
        review=review,
        kind="email",
        pdf=pdf,
    )

    target = promoting(roots.captures / name, "kaufland", roots)

    assert re.fullmatch(r"kaufland-[0-9a-f]{12}", target.name)
    assert sorted(path.name for path in target.iterdir()) == [
        "expected.json",
        "labels.tsv",
        "receipt.txt",
    ]
    draft_text = (target / "receipt.txt").read_text()
    assert "SALAMI 1,99 B" in draft_text
    assert "Summe 1,99" in draft_text
    assert "EC-Karte" not in draft_text
    assert json.loads((target / "expected.json").read_text()) == {
        "rows": [{"text": "SALAMI", "name": "SALAMI", "units": 1}],
        "missing": None,
    }
    assert (target / "labels.tsv").read_text() == "SALAMI\tsalami\n"
    assert read_ledger(roots.captures).captures == {
        name: Entry(
            Promotion(target.name, str(roots.eval_set.resolve()), [sha256(draft_text.encode())])
        )
    }


def test_a_scanned_or_totalless_pdf_capture_is_refused(roots: Roots) -> None:
    scanned = capture(roots.captures, "", [], answered_by=None, kind="pdf", pdf=text_pdf())
    with pytest.raises(Refused, match="no text layer"):
        promoting(roots.captures / scanned, "rewe", roots)

    no_total = capture(
        roots.captures,
        "",
        [],
        answered_by=None,
        kind="pdf",
        pdf=text_pdf("Kaufland", "SALAMI 1,99 B"),
    )
    with pytest.raises(Refused, match="no total line"):
        promoting(roots.captures / no_total, "kaufland", roots)


def test_a_pdf_capture_with_modified_remote_pdf_is_refused(roots: Roots) -> None:
    pdf = kaufland_pdf("SALAMI 1,99 B")
    name = capture(roots.captures, "", [], answered_by=None, kind="pdf", pdf=pdf)
    folder = roots.captures / name
    bucket = pulled(FakeBucket(), folder)
    bucket.objects[RECEIPTS][f"receipts/{name}/receipt.pdf"] = b"%PDF-1.4 other"

    with pytest.raises(Refused, match="s3://"):
        promoting(folder, "kaufland", roots, bucket)
