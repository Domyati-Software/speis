"""A receipt of the extended set, as promotion drafts it, approval uploads it, forget verifies it
and the extended tests read it: the images `1.jpg` to `N.jpg`, `expected.json`, `labels.tsv` and,
once approved, `manifest.json`, and nothing else. `check_receipt` is the one check of an approved
receipt for all of them."""

import re
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated

import msgspec
from msgspec import Meta, Struct

from scripts.add_receipt import expected
from scripts.captures import Bucket, Refused, md5, page_names, sha256
from speis.foods.catalog import load_catalog
from speis.receipts.lines import AmountMissing, ItemsMissing, ParsedReceipt, ReceiptLine

TEXT = "receipt.txt"
EXPECTED = "expected.json"
LABELS = "labels.tsv"
MANIFEST = "manifest.json"
# `<store>-` and 48 random bits, as promotion names a receipt.
NAME = re.compile(r"[a-z]+-[0-9a-f]{12}")
IMAGE = re.compile(r"[1-9][0-9]*\.jpg")


class Row(Struct, frozen=True, forbid_unknown_fields=True):
    text: str | None
    name: Annotated[str, Meta(min_length=1)]
    units: Annotated[int, Meta(ge=1)]


class Expected(Struct, frozen=True, forbid_unknown_fields=True):
    """`expected.json`, as `test_corpus.py` compares it with what Speis reads."""

    rows: Annotated[list[Row], Meta(min_length=1)]
    missing: ItemsMissing | AmountMissing | None


class File(Struct, frozen=True, forbid_unknown_fields=True):
    name: str
    sha256: str
    md5: str


class Manifest(Struct, frozen=True, forbid_unknown_fields=True):
    files: list[File]


def receipt_files(images: Sequence[bytes], expected: bytes, labels: bytes) -> dict[str, bytes]:
    """A photo receipt's files by name, in `layout`'s order, without the manifest."""
    return dict(zip(page_names(len(images)), images, strict=True)) | {
        EXPECTED: expected,
        LABELS: labels,
    }


def text_receipt_files(text: bytes, expected: bytes, labels: bytes) -> dict[str, bytes]:
    """A text receipt's files by name, in `layout`'s order, without the manifest."""
    return {TEXT: text, EXPECTED: expected, LABELS: labels}


def layout(folder: Path, *, approved: bool) -> list[Path]:
    """The receipt's files in order: its images `1.jpg`..`N.jpg` or its `receipt.txt`, then
    `expected.json` and `labels.tsv`, without the manifest. Refuses both or neither, a gap in
    the images, a missing file, a link, or any other file, and the manifest in a draft or its
    absence in an approved receipt."""
    if not NAME.fullmatch(folder.name):
        raise Refused(f"{folder.name} is not named <store>-<12 hex digits>")
    present = {path.name: path for path in folder.iterdir()}
    images = sorted((name for name in present if IMAGE.fullmatch(name)), key=lambda n: int(n[:-4]))
    has_text = TEXT in present
    if has_text and images:
        raise Refused(f"{folder.name} holds both {TEXT} and images {images}")
    if has_text:
        content = [TEXT]
    elif images and images == page_names(len(images)):
        content = images
    else:
        raise Refused(f"{folder.name} has the images {images}, not 1.jpg on (and no {TEXT})")
    names = [*content, EXPECTED, LABELS, *([MANIFEST] if approved else [])]
    if others := sorted(present.keys() - set(names)):
        raise Refused(f"{folder.name} holds {others}, which a receipt does not have")
    if missing := [name for name in names if name not in present]:
        raise Refused(f"{folder.name} lacks {missing}")
    odd = sorted(name for name, path in present.items() if path.is_symlink() or not path.is_file())
    if odd:
        raise Refused(f"{folder.name} holds {odd}, which are no plain files")
    return [folder / name for name in names if name != MANIFEST]


def expected_rows(folder: Path) -> Expected:
    try:
        return msgspec.json.decode((folder / EXPECTED).read_bytes(), type=Expected)
    except msgspec.DecodeError as error:
        raise Refused(f"{folder.name}/{EXPECTED}: {error}") from None


def labels(folder: Path, rows: Expected, *, catalog: bool = True) -> dict[str, str]:
    """`labels.tsv`: each row name of `expected.json` once, with a catalog key, keys joined by
    `|`, or `none`. Without `catalog` a label may name a food today's catalog lacks, such as one
    a fix adds. The refusals name lines, never their text."""
    keys = {food.key for food in load_catalog().foods}
    names = {row.name for row in rows.rows}
    found: dict[str, str] = {}
    for number, line in enumerate((folder / LABELS).read_text().splitlines(), 1):
        where = f"{folder.name}/{LABELS} line {number}"
        fields = line.split("\t")
        if len(fields) != 2:
            raise Refused(f"{where} has {len(fields)} columns, not 2")
        name, label = fields
        if name not in names:
            raise Refused(f"{where} names no row of expected.json")
        if name in found:
            raise Refused(f"{where} repeats a row")
        if catalog and label != "none" and not set(label.split("|")) <= keys:
            raise Refused(f"{where} has no catalog key or none")
        found[name] = label
    if len(found) < len(names):
        raise Refused(f"{folder.name}/{LABELS} lacks {len(names) - len(found)} row names")
    return found


def checked_draft(folder: Path) -> dict[str, bytes]:
    """The draft's files by name once its layout, rows and labels hold: the images or
    `receipt.txt` as they are, `expected.json` and `labels.tsv` encoded again from what was
    checked, so a key given twice or anything else the check passed over stays behind."""
    files = layout(folder, approved=False)
    rows = expected_rows(folder)
    found = labels(folder, rows)
    read = [ReceiptLine(row.text, row.name, row.units) for row in rows.rows]
    expected_bytes = expected(ParsedReceipt(read, rows.missing)).encode()
    labels_bytes = "".join(f"{name}\t{label}\n" for name, label in found.items()).encode()
    if (folder / TEXT).exists():
        return text_receipt_files((folder / TEXT).read_bytes(), expected_bytes, labels_bytes)
    return receipt_files(
        [path.read_bytes() for path in files if IMAGE.fullmatch(path.name)],
        expected_bytes,
        labels_bytes,
    )


def manifest_of(files: list[Path]) -> bytes:
    entries = []
    for path in files:
        content = path.read_bytes()
        entries.append(File(path.name, sha256(content), md5(content)))
    return msgspec.json.format(msgspec.json.encode(Manifest(entries))) + b"\n"


class Approved(Struct, frozen=True):
    """An approved receipt that passed `check_receipt`: the sha256 of its `manifest.json`, and
    the files to upload, those the manifest names and then the manifest."""

    digest: str
    files: list[str]


def check_receipt(
    folder: Path, remote: tuple[Bucket, str] | None = None, *, catalog: bool = True
) -> Approved:
    """The approved receipt, once its layout, rows and labels hold, the manifest names exactly
    its files with their sha256 and md5, and, given a bucket, the bucket's `<folder>/` holds
    exactly those files and the manifest, the same. `catalog` as for `labels`."""
    files = layout(folder, approved=True)
    labels(folder, expected_rows(folder), catalog=catalog)
    content = (folder / MANIFEST).read_bytes()
    try:
        manifest = msgspec.json.decode(content, type=Manifest)
    except msgspec.DecodeError as error:
        raise Refused(f"{folder.name}/{MANIFEST}: {error}") from None
    if manifest_of(files) != content:
        listed = [file.name for file in manifest.files]
        raise Refused(f"{folder.name}/{MANIFEST} lists {listed}, not its files as they are")
    if remote:
        bucket, training = remote
        if problems := remote_problems(bucket, training, folder.name, manifest, content):
            raise Refused(f"s3://{training}/{folder.name}/ " + ", ".join(problems))
    return Approved(sha256(content), [*(file.name for file in manifest.files), MANIFEST])


def remote_problems(
    bucket: Bucket, training: str, name: str, manifest: Manifest, content: bytes
) -> list[str]:
    want = {f"{name}/{file.name}": file.md5 for file in manifest.files}
    want[f"{name}/{MANIFEST}"] = md5(content)
    have = bucket.etags(training, f"{name}/")
    problems = [
        *(f"lacks {key}" for key in want if key not in have),
        *(f"{key} has other content" for key in want if key in have and have[key] != want[key]),
        *(f"holds {key}, which the manifest does not name" for key in have if key not in want),
    ]
    if not problems and sha256(bucket.get(training, f"{name}/{MANIFEST}")) != sha256(content):
        problems.append(f"{name}/{MANIFEST} has other content")
    return problems
