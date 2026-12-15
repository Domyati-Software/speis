"""From backend run `uv run python -m scripts.promote_capture <capture folder> <store>`.

Turns a pulled capture into a draft receipt of the extended test set: a folder
`drafts/<store>-<random>` in $SPEIS_EVAL, else ~/.local/share/speis/eval, laid out like
tests/receipts/corpus. The capture must have every image its `record.json` counts, each as the
receipts bucket $R2_BUCKET has it, so a page replaced on this machine is refused. Unless
collection redacted the capture already, each image is redacted as collection does it
(`redacted_photo`), and a photo that redaction cannot cut is refused. `expected.json` holds
today's read of the redacted images, else the reference model's, and `labels.tsv` the catalog
food the member added for each row, `?` where there is none. Both are drafts: check every row and
label against the photo, and every image for personal data, then approve the folder with
`scripts.approve_capture`, which uploads it.

Nothing in the folder names the household or the capture. Which capture became which folder, the
md5 of each image promotion read and the sha256 of each image it wrote go into `ledger.json`
beside the captures, which stays on this machine, so approval can refuse a draft that lost a page
and `scripts.forget_capture` can delete the capture once its folder is in the training bucket.
The entry is written before the folder, so a promotion cut short resumes under the same name.
Every folder and file it writes is readable only by this user.
"""

import argparse
import secrets
import shutil
import sys
from pathlib import Path

import msgspec

from scripts.add_receipt import expected
from scripts.captures import (
    CHAINS,
    STAGES,
    AwsCli,
    Bucket,
    Entry,
    Refused,
    buckets,
    capture_key,
    captures_root,
    eval_root,
    private_dir,
    pulled_pages,
    read_capture,
    read_ledger,
    reference,
    roots,
    write_ledger,
    write_private,
)
from scripts.extended_receipt import md5, sha256
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, Review
from speis.receipts.lines import NotAReceipt, ParsedReceipt
from speis.receipts.photo import photo_text
from speis.receipts.redact import redacted_photo
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt


def redacted(capture: Capture, images: list[bytes]) -> list[bytes]:
    """The images up to the first with a total, each cut below it as collection cuts it."""
    if capture.redacted:
        return images
    kept = []
    for content in images:
        image = redacted_photo(content)
        if image.left_below:
            raise Refused(f"redaction left {len(image.left_below)} boxes of text below the total")
        kept.append(image.image)
        if image.cut:
            return kept
    raise Refused("no image has a total to cut below")


def draft_rows(capture: Capture, images: list[bytes]) -> ParsedReceipt:
    try:
        return parse_receipt(photo_text(images), PHOTO_PARSERS)
    except NotAReceipt:
        model = reference(capture)
        if model is None or model.receipt is None:
            raise Refused("nothing reads it: forget it as unlearnable") from None
        print(f"Today's code reads no receipt: the rows are {model.model}'s.", file=sys.stderr)
        return model.receipt


def draft_labels(parsed: ParsedReceipt, review: Review | None) -> str:
    """`labels.tsv` with the food the member kept for each row name, `?` for the rest."""
    keys = {food.id: food.key for food in load_catalog().foods}
    kept = {}
    for line in review.lines if review else []:
        if line.outcome == "added" and line.food_id and line.food_id in keys:
            kept[line.name] = keys[line.food_id]
        elif line.outcome == "not_food":
            kept[line.name] = "none"
    names = dict.fromkeys(line.name for line in parsed.lines)
    return "".join(f"{name}\t{kept.get(name, '?')}\n" for name in names)


def new_name(store: str, eval_set: Path) -> str:
    """`<store>-` and 48 random bits, used by no folder of the extended set."""
    while True:
        name = f"{store}-{secrets.token_hex(6)}"
        if not any((eval_set / stage / name).exists() for stage in STAGES):
            return name


def promote(
    folder: Path, store: str, bucket: Bucket, *, receipts: str, captures: Path, eval_set: Path
) -> Path:
    """Write the capture's draft folder in `eval_set/drafts` and return it."""
    if store not in PHOTO_PARSERS and store not in CHAINS:
        raise Refused(f"{store} is no photo parser's store and no chain in CHAINS")
    checked = roots(captures, eval_set)
    key = capture_key(folder, checked.captures)
    capture = read_capture(folder, key)
    ledger = read_ledger(checked.captures)
    entry = ledger.get(key, Entry())
    if entry.eval_set is not None and Path(entry.eval_set) != checked.eval_set:
        raise Refused(f"promoted to {entry.eval_set} before, so set SPEIS_EVAL to it")
    name = entry.receipt
    if name and any((checked.eval_set / stage / name).exists() for stage in STAGES):
        raise Refused(f"already promoted to {name}")
    review = None
    if (folder / "review.json").exists():
        review = msgspec.json.decode((folder / "review.json").read_bytes(), type=Review)
    sources = pulled_pages(folder, key, capture, bucket, receipts)
    images = redacted(capture, sources)
    parsed = draft_rows(capture, images)
    if name is not None and not name.startswith(f"{store}-"):
        # A promotion cut short under another store leaves its partial folder behind.
        shutil.rmtree(checked.drafts / f".{name}.partial", ignore_errors=True)
        name = None
    if name is None:
        name = new_name(store, checked.eval_set)
    ledger[key] = msgspec.structs.replace(
        ledger.get(key, Entry()),
        receipt=name,
        eval_set=str(checked.eval_set),
        sources=[md5(source) for source in sources],
        pages=[sha256(image) for image in images],
    )
    write_ledger(checked.captures, ledger)
    drafts = private_dir(checked.drafts)
    partial = drafts / f".{name}.partial"
    shutil.rmtree(partial, ignore_errors=True)
    private_dir(partial)
    for number, image in enumerate(images, 1):
        write_private(partial / f"{number}.jpg", image)
    write_private(partial / "expected.json", expected(parsed))
    write_private(partial / "labels.tsv", draft_labels(parsed, review))
    partial.rename(drafts / name)
    return drafts / name


def main() -> None:
    args = argparse.ArgumentParser(description="Draft a capture's folder in the extended set")
    args.add_argument("folder", type=Path, help="the capture's folder")
    args.add_argument("store", help="a photo parser's store or a chain from CHAINS")
    options = args.parse_args()
    try:
        receipts, _ = buckets()
        if receipts is None:
            raise Refused("promotion compares the images with the receipts bucket: set R2_BUCKET")
        target = promote(
            options.folder,
            options.store,
            AwsCli(),
            receipts=receipts,
            captures=captures_root(),
            eval_set=eval_root(),
        )
    except Refused as refused:
        sys.exit(f"Not promoted: {refused}")
    print(f"{target}\n")
    print((target / "expected.json").read_text())
    print((target / "labels.tsv").read_text())
    print(
        "Check every row and label against the photos, and every image for personal data, "
        f"then run: uv run python -m scripts.approve_capture {target}"
    )


if __name__ == "__main__":
    main()
