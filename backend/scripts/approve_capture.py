"""From backend run `uv run python -m scripts.approve_capture <draft folder> [--masked N]...`.

Approves a draft that `scripts.promote_capture` wrote, once every row, label and image was
checked, and uploads it to the training bucket, which keeps it for good. It refuses a draft that
holds a file a receipt does not have, whose `expected.json` is not the corpus's structure with at
least one row, whose `labels.tsv` does not give each row name one catalog key, keys joined by `|`,
or `none`, or whose images are not the pages promotion wrote, as the ledger records them. A page
you masked by hand differs from what promotion wrote: name it with `--masked`. A dropped page is
refused all the same.

It checks a private copy in `staging/`, never the draft itself: the images as they are, and
`expected.json` and `labels.tsv` encoded again from what it checked, so a key given twice or
anything else the check passed over stays behind. It writes the copy's `manifest.json` with each
file's sha256 and md5, runs the extended tests on the copy alone and refuses when they fail, so
you can correct the draft and run it again. It then records the manifest's sha256 in the ledger,
moves the copy to `approved/`, deletes the draft, copies the files the manifest names and then
the manifest to `s3://<training bucket>/<folder>/` and verifies them with `check_receipt`: R2
sets the ETag of a single-part upload to its md5. It refuses a prefix that holds anything else,
and a training bucket that holds any `receipts/` key, which only the receipts bucket has. Run it
again on the approved folder after an upload cut short, or on the draft after an approval cut
short before the move.

It prints the folder and what it did, never a row or a label. The buckets are $R2_BUCKET and
$R2_TRAINING_BUCKET, else `speis-belege-training`, which must differ. The aws CLI reaches them
with the R2_* values from .env through tools/r2.sh.
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Set
from pathlib import Path

from scripts.captures import (
    REPO,
    AwsCli,
    Bucket,
    Refused,
    Roots,
    buckets,
    captures_root,
    distinct,
    eval_root,
    md5,
    private_dir,
    promotion_of,
    read_ledger,
    roots,
    sha256,
    write_ledger,
    write_private,
)
from scripts.extended_receipt import (
    IMAGE,
    MANIFEST,
    check_receipt,
    checked_draft,
    layout,
    manifest_of,
)

EXTENDED_TESTS = ["tests/test_corpus.py", "tests/test_receipt_matching.py"]


def run_extended_tests(folder: Path) -> None:
    """Refuses unless the extended tests pass on `folder` alone. Their output names rows, so it
    stays out of this script's output."""
    with tempfile.TemporaryDirectory() as alone:
        (Path(alone) / folder.name).symlink_to(folder)
        command = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider"]
        done = subprocess.run(
            [*command, "-m", "extended", *EXTENDED_TESTS],
            cwd=REPO / "backend",
            env=os.environ | {"SPEIS_EXTENDED_CORPUS": alone},
            capture_output=True,
        )
    if done.returncode:
        raise Refused(
            f"the extended tests fail on {folder.name}: see why with SPEIS_EXTENDED_CORPUS=<a "
            "folder holding only a link to it> uv run pytest -m extended "
            + " ".join(EXTENDED_TESTS)
        )


def same_pages(files: dict[str, bytes], pages: list[str], masked: Set[int]) -> None:
    """Refuses images that are not the pages promotion wrote, but for the `masked` ones."""
    images = [content for name, content in files.items() if IMAGE.fullmatch(name)]
    if len(images) != len(pages):
        raise Refused(f"promotion wrote {len(pages)} pages, the draft has {len(images)}")
    if extra := sorted(masked - set(range(1, len(pages) + 1))):
        raise Refused(f"there is no page {extra} to mask")
    for number, (image, page) in enumerate(zip(images, pages, strict=True), 1):
        if number not in masked and sha256(image) != page:
            raise Refused(f"page {number} is not the page promotion wrote: pass --masked {number}")


def staged(checked: Roots, name: str, files: dict[str, bytes]) -> Path:
    """A private copy of the checked draft in `staging/`, with its manifest. It replaces what
    an approval cut short left there."""
    private_dir(checked.staging)
    stage = checked.receipt(name).staging
    shutil.rmtree(stage, ignore_errors=True)
    private_dir(stage)
    for file, content in files.items():
        write_private(stage / file, content)
    write_private(stage / MANIFEST, manifest_of(layout(stage, approved=False)))
    return stage


def approve(
    folder: Path,
    bucket: Bucket,
    *,
    receipts: str | None,
    training: str,
    captures: Path,
    eval_set: Path,
    masked: Set[int] = frozenset(),
    check: Callable[[Path], None] = run_extended_tests,
) -> Path:
    """Approve the draft `folder`, or take an approved one, upload it and return it."""
    distinct(receipts, training)
    checked = roots(captures, eval_set)
    folder = folder.resolve()
    ledger = read_ledger(checked.captures)
    promotion = promotion_of(ledger, folder.name)
    receipt = checked.receipt(folder.name)
    if folder == receipt.draft:
        if receipt.approved.exists():
            raise Refused(f"{receipt.approved} exists already")
        files = checked_draft(folder)
        same_pages(files, promotion.pages, masked)
        stage = staged(checked, folder.name, files)
        try:
            check(stage)
            approved = check_receipt(stage)
        except Refused:
            shutil.rmtree(stage)
            raise
        promotion.manifest = approved.digest
        write_ledger(checked.captures, ledger)
        private_dir(checked.approved)
        folder = stage.rename(receipt.approved)
    elif folder == receipt.approved:
        approved = check_receipt(folder)
        if approved.digest != promotion.manifest:
            raise Refused(f"{folder.name}/{MANIFEST} is not the manifest approval recorded")
    else:
        raise Refused(f"{folder} is no draft in {checked.drafts}, nor in {checked.approved}")
    shutil.rmtree(receipt.draft, ignore_errors=True)
    upload(bucket, training, folder, approved.files)
    return folder


def upload(bucket: Bucket, training: str, folder: Path, files: list[str]) -> None:
    """Copy `files` of the approved `folder` to the training bucket, the manifest last, and
    verify them."""
    if bucket.etags(training, "receipts/"):
        raise Refused(f"s3://{training} holds receipts/, so it is the receipts bucket")
    want = {f"{folder.name}/{name}": folder / name for name in files}
    have = bucket.etags(training, f"{folder.name}/")
    if other := sorted(k for k in have if k not in want or have[k] != md5(want[k].read_bytes())):
        raise Refused(f"s3://{training}/{folder.name}/ already holds other content: {other}")
    for key, path in want.items():
        if key not in have:
            bucket.put(training, key, path)
    check_receipt(folder, (bucket, training))


def main() -> None:
    args = argparse.ArgumentParser(description="Approve a checked draft and upload it")
    args.add_argument("folder", type=Path, help="the draft's folder, or an approved folder")
    args.add_argument(
        "--masked", type=int, action="append", default=[], help="a page you masked by hand"
    )
    options = args.parse_args()
    try:
        receipts, training = buckets()
        folder = approve(
            options.folder,
            AwsCli(),
            receipts=receipts,
            training=training,
            captures=captures_root(),
            eval_set=eval_root(),
            masked=set(options.masked),
        )
    except Refused as refused:
        sys.exit(f"Not approved: {refused}")
    print(f"{folder.name}: approved, s3://{training}/{folder.name}/ matches its manifest")


if __name__ == "__main__":
    main()
