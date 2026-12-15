"""From backend run `uv run python -m scripts.promote_capture <capture folder> <store>`.

Turns a pulled capture into a draft receipt of the extended test set: a folder
`drafts/<store>-<random>` in $SPEIS_EVAL, else ~/.local/share/speis/eval, laid out like
tests/receipts/corpus. The capture must have every image its `record.json` counts. Unless
collection redacted the capture already, each image is redacted as collection does it
(`redacted_photo`), and a photo that redaction cannot cut is refused. `expected.json` holds
today's read of the redacted images, else the reference model's, and `labels.tsv` the catalog
food the member added for each row, `?` where there is none. Both are drafts: check every row and
label against the photo, and every image for personal data, then approve the folder with
`scripts.approve_capture`, which uploads it.

Nothing in the folder names the household or the capture. Which capture became which folder goes
into `promoted.tsv` beside the captures, which stays on this machine, so `scripts.forget_capture`
can delete the capture once its folder is in the training bucket. The name goes there before the
folder is written, so a promotion cut short resumes under the same name.
"""

import argparse
import secrets
import shutil
import sys
from pathlib import Path
from uuid import UUID

import msgspec

from scripts.add_receipt import expected, images_of
from scripts.captures import (
    CHAINS,
    Refused,
    captures_root,
    eval_root,
    reference,
    separate,
    write_private,
)
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, Review
from speis.receipts.lines import NotAReceipt, ParsedReceipt
from speis.receipts.photo import photo_text
from speis.receipts.redact import redacted_photo
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

PROMOTED = "promoted.tsv"
STAGES = ("drafts", "approved")


def capture_key(folder: Path, captures: Path) -> str:
    """`<household>/<capture>`, as in the bucket. Refuses a folder that is not a capture's in
    `captures`, so no other path becomes a prefix to delete."""
    folder = folder.resolve()
    try:
        key = f"{UUID(folder.parent.name)}/{UUID(folder.name)}"
    except ValueError:
        key = None
    if key is None or folder.parents[1] != captures.resolve():
        raise Refused(f"{folder} is not a capture folder {captures}/<household>/<capture>")
    return key


def read_capture(folder: Path, key: str) -> Capture:
    """The capture's `record.json`, refused when it names another household or capture."""
    capture = msgspec.json.decode((folder / "record.json").read_bytes(), type=Capture)
    if f"{capture.household_id}/{capture.id}" != key:
        raise Refused(f"{folder}/record.json is the record of another capture")
    return capture


def promoted(captures: Path) -> dict[str, str]:
    """Each promoted capture's key and the folder it became."""
    path = captures / PROMOTED
    if not path.exists():
        return {}
    return dict(line.split("\t") for line in path.read_text().splitlines())


def write_promoted(captures: Path, folders: dict[str, str]) -> None:
    write_private(captures / PROMOTED, "".join(f"{key}\t{name}\n" for key, name in folders.items()))


def source_images(capture: Capture, folder: Path) -> list[bytes]:
    """`1.jpg` to `<images>.jpg`, refused when a pull left any out."""
    names = [path.name for path in images_of(folder)]
    if not names or names != [f"{number}.jpg" for number in range(1, capture.images + 1)]:
        raise Refused(f"record.json counts {capture.images} images, the folder has {names}")
    return [(folder / name).read_bytes() for name in names]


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


def promote(folder: Path, store: str, *, captures: Path, eval_set: Path) -> Path:
    """Write the capture's draft folder in `eval_set/drafts` and return it."""
    if store not in PHOTO_PARSERS and store not in CHAINS:
        raise Refused(f"{store} is no photo parser's store and no chain in CHAINS")
    separate(eval_set, captures)
    key = capture_key(folder, captures)
    capture = read_capture(folder, key)
    folders = promoted(captures)
    name = folders.get(key)
    if name and any((eval_set / stage / name).exists() for stage in STAGES):
        raise Refused(f"already promoted to {name}")
    review = None
    if (folder / "review.json").exists():
        review = msgspec.json.decode((folder / "review.json").read_bytes(), type=Review)
    images = redacted(capture, source_images(capture, folder))
    parsed = draft_rows(capture, images)
    if name is None or not name.startswith(f"{store}-"):
        name = new_name(store, eval_set)
        write_promoted(captures, folders | {key: name})
    drafts = eval_set / "drafts"
    partial = drafts / f".{name}.partial"
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(parents=True)
    for number, image in enumerate(images, 1):
        (partial / f"{number}.jpg").write_bytes(image)
    (partial / "expected.json").write_text(expected(parsed))
    (partial / "labels.tsv").write_text(draft_labels(parsed, review))
    partial.rename(drafts / name)
    return drafts / name


def main() -> None:
    args = argparse.ArgumentParser(description="Draft a capture's folder in the extended set")
    args.add_argument("folder", type=Path, help="the capture's folder")
    args.add_argument("store", help="a photo parser's store or a chain from CHAINS")
    options = args.parse_args()
    try:
        target = promote(
            options.folder, options.store, captures=captures_root(), eval_set=eval_root()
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
