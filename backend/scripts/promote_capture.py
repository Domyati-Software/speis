"""From backend run `uv run python -m scripts.promote_capture <capture folder> <store>`.

Turns a pulled capture into a receipt of the extended test set: a folder `<store>-<random>` in
$SPEIS_EVAL, else ~/.local/share/speis/eval, laid out like tests/receipts/corpus. Unless
collection redacted the capture already, each image is redacted as collection does it
(`redacted_photo`), and a photo that redaction cannot cut is refused. `expected.json` holds
today's read of the redacted images, else the reference model's, and `labels.tsv` the catalog
food the member added for each row, `?` where there is none. Both are drafts: check every row and
label against the photo and correct them before `mise run captures:push-eval`.

Nothing in the folder names the household or the capture. Which capture became which folder goes
into `promoted.tsv` beside the captures, which stays on this machine, so `scripts.forget_capture`
can delete the capture once its folder is in the training bucket.
"""

import argparse
import os
import secrets
import sys
from pathlib import Path
from uuid import UUID

import msgspec

from scripts.add_receipt import expected, images_of
from scripts.triage_captures import CHAINS, reference
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, Review
from speis.receipts.lines import NotAReceipt, ParsedReceipt
from speis.receipts.photo import photo_text
from speis.receipts.redact import redacted_photo
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt

EVAL = Path(os.environ.get("SPEIS_EVAL", Path.home() / ".local" / "share" / "speis" / "eval"))
PROMOTED = "promoted.tsv"


class Refused(Exception):
    """The capture cannot go into the extended set as it is."""


def capture_key(folder: Path) -> str:
    """`<household>/<capture>`, as in the bucket. Refuses a folder that is not a capture's, so
    no other path becomes a prefix to delete."""
    try:
        return f"{UUID(folder.parent.name)}/{UUID(folder.name)}"
    except ValueError:
        sys.exit(f"{folder} is not a capture folder <captures>/<household>/<capture>")


def promoted(captures: Path) -> dict[str, str]:
    """Each promoted capture's key and the folder it became."""
    path = captures / PROMOTED
    if not path.exists():
        return {}
    return dict(line.split("\t") for line in path.read_text().splitlines())


def write_promoted(captures: Path, folders: dict[str, str]) -> None:
    (captures / PROMOTED).write_text("".join(f"{key}\t{name}\n" for key, name in folders.items()))


def redacted(capture: Capture, folder: Path) -> list[bytes]:
    """The images up to the first with a total, each cut below it as collection cuts it."""
    images = [path.read_bytes() for path in images_of(folder)]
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


def promote(folder: Path, store: str, eval_set: Path) -> Path:
    """Write the capture's draft folder in `eval_set` and return it."""
    if store not in PHOTO_PARSERS and store not in CHAINS:
        raise Refused(f"{store} is no photo parser's store and no chain in CHAINS")
    captures = folder.parents[1]
    folders = promoted(captures)
    if name := folders.get(capture_key(folder)):
        raise Refused(f"already promoted to {name}")
    capture = msgspec.json.decode((folder / "record.json").read_bytes(), type=Capture)
    review = None
    if (folder / "review.json").exists():
        review = msgspec.json.decode((folder / "review.json").read_bytes(), type=Review)
    images = redacted(capture, folder)
    parsed = draft_rows(capture, images)
    target = eval_set / f"{store}-{secrets.token_hex(3)}"
    target.mkdir(parents=True)
    for number, image in enumerate(images, 1):
        (target / f"{number}.jpg").write_bytes(image)
    (target / "expected.json").write_text(expected(parsed))
    (target / "labels.tsv").write_text(draft_labels(parsed, review))
    write_promoted(captures, folders | {capture_key(folder): target.name})
    return target


def main() -> None:
    args = argparse.ArgumentParser(description="Draft a capture's folder in the extended set")
    args.add_argument("folder", type=Path, help="the capture's folder")
    args.add_argument("store", help="a photo parser's store or a chain from CHAINS")
    options = args.parse_args()
    try:
        target = promote(options.folder.resolve(), options.store, EVAL)
    except Refused as refused:
        sys.exit(f"Not promoted: {refused}")
    print(f"{target}\n")
    print((target / "expected.json").read_text())
    print((target / "labels.tsv").read_text())
    print("Check every row and label against the photo, then run mise run captures:push-eval.")


if __name__ == "__main__":
    main()
