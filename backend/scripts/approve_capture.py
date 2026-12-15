"""From backend run `uv run python -m scripts.approve_capture <draft folder> [--masked N]...`.

Approves a draft that `scripts.promote_capture` wrote, once every row, label and image was
checked, and uploads it to the training bucket, which keeps it for good. It refuses a draft that
holds a file a receipt does not have, whose `expected.json` is not the corpus's structure with at
least one row, whose `labels.tsv` does not give each row name one catalog key, keys joined by `|`,
or `none`, or whose images are not the pages promotion wrote, as the ledger records them. A page
you masked by hand differs from what promotion wrote: name it with `--masked`. A dropped page is
refused all the same.

It then writes `manifest.json` with each file's sha256 and md5, runs the extended tests on this
draft alone and refuses when they fail, records the manifest's sha256 in the ledger, moves the
folder from `drafts/` to `approved/`, copies its files alone to `s3://<training bucket>/<folder>/`
and verifies them with `check_receipt`: R2 sets the ETag of a single-part upload to its md5. It
refuses a prefix that holds anything else, and a training bucket that holds any `receipts/` key,
which only the receipts bucket has. Run it again on the approved folder after an upload cut short.

It prints the folder and what it did, never a row or a label. The buckets are $R2_BUCKET and
$R2_TRAINING_BUCKET, else `speis-belege-training`, which must differ. The aws CLI reaches them
with the R2_* values from .env through tools/r2.sh.
"""

import argparse
import os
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
    buckets,
    captures_root,
    distinct,
    entry_of,
    eval_root,
    private_dir,
    read_ledger,
    roots,
    write_ledger,
    write_private,
)
from scripts.extended_receipt import (
    MANIFEST,
    check_receipt,
    checked_draft,
    manifest_of,
    md5,
    sha256,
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


def same_pages(files: list[Path], pages: list[str], masked: Set[int]) -> None:
    """Refuses images that are not the pages promotion wrote, but for the `masked` ones."""
    images = [path for path in files if path.suffix == ".jpg"]
    if len(images) != len(pages):
        raise Refused(f"promotion wrote {len(pages)} pages, the draft has {len(images)}")
    if extra := sorted(masked - set(range(1, len(pages) + 1))):
        raise Refused(f"there is no page {extra} to mask")
    for number, (image, page) in enumerate(zip(images, pages, strict=True), 1):
        if number not in masked and sha256(image.read_bytes()) != page:
            raise Refused(f"page {number} is not the page promotion wrote: pass --masked {number}")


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
    key, entry = entry_of(ledger, folder.name)
    if folder.parent == checked.drafts:
        files = checked_draft(folder)
        same_pages(files, entry.pages, masked)
        target = checked.approved / folder.name
        if target.exists():
            raise Refused(f"{target} exists already")
        write_private(folder / MANIFEST, manifest_of(files))
        check(folder)
        ledger[key].manifest = check_receipt(folder)
        write_ledger(checked.captures, ledger)
        folder = folder.rename(private_dir(checked.approved) / folder.name)
    elif folder.parent == checked.approved:
        if check_receipt(folder) != entry.manifest:
            raise Refused(f"{folder.name}/{MANIFEST} is not the manifest approval recorded")
    else:
        raise Refused(f"{folder} is no draft in {checked.drafts}, nor in {checked.approved}")
    upload(bucket, training, folder)
    return folder


def upload(bucket: Bucket, training: str, folder: Path) -> None:
    """Copy the approved `folder` to the training bucket, the manifest last, and verify it."""
    if bucket.etags(training, "receipts/"):
        raise Refused(f"s3://{training} holds receipts/, so it is the receipts bucket")
    files = sorted(folder.iterdir(), key=lambda path: path.name == MANIFEST)
    want = {f"{folder.name}/{path.name}": path for path in files}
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
