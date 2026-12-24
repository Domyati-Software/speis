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

Nothing in the folder names the household or the capture. Which capture became which folder and
the sha256 of each image promotion wrote go into `ledger.json` beside the captures, which stays
on this machine, so approval can refuse a draft that lost a page and `scripts.forget_capture` can
delete the capture once its folder is in the training bucket.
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
    AwsCli,
    Bucket,
    Entry,
    Promotion,
    Refused,
    Roots,
    buckets,
    capture_key,
    captures_root,
    eval_root,
    private_dir,
    pulled_pages,
    pulled_pdf,
    read_capture,
    read_ledger,
    read_review,
    reference,
    roots,
    sha256,
    write_ledger,
    write_private,
)
from scripts.chains import CHAINS
from scripts.extended_receipt import EXPECTED, LABELS, receipt_files, text_receipt_files
from speis.foods.catalog import load_catalog
from speis.receipts.collect import Capture, Review
from speis.receipts.lines import NotAReceipt, NotGrocery, ParsedReceipt
from speis.receipts.pdf import NotAPdf, pdf_texts
from speis.receipts.photo import photo_text
from speis.receipts.redact import redacted_photo, redacted_text
from speis.receipts.stores import (
    OTHER,
    PARSERS,
    PHOTO_PARSERS,
    UPLOAD_PARSERS,
    Parsers,
    parse_receipt,
)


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


def draft_rows(capture: Capture, text: str, parsers: Parsers) -> ParsedReceipt:
    try:
        return parse_receipt(text, parsers)
    except NotAReceipt:
        model = reference(capture)
        if model is None or model.receipt is None:
            raise Refused("nothing reads it: forget it as unlearnable") from None
        print(f"Today's code reads no receipt: the rows are {model.model}'s.", file=sys.stderr)
        return model.receipt


def redacted_pdf_text(content: bytes) -> str:
    """Extract text from `receipt.pdf` and cut below the total."""
    try:
        candidates = list(pdf_texts(content))
    except NotAPdf as error:
        raise Refused("receipt.pdf is not a valid PDF") from error
    if not candidates[0].strip():
        raise Refused("receipt.pdf has no text layer (scanned receipt): cannot promote to text")
    first_cut: str | None = None
    for candidate in candidates:
        cut = redacted_text(candidate)
        if cut is None:
            continue
        if first_cut is None:
            first_cut = cut
        try:
            parse_receipt(cut, UPLOAD_PARSERS)
            return cut
        except NotGrocery:
            return cut
        except NotAReceipt:
            continue
    if first_cut is None:
        raise Refused("no total line found to cut below")
    return first_cut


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


def new_name(store: str, checked: Roots) -> str:
    """`<store>-` and 48 random bits, used by no folder of the extended set."""
    while True:
        name = f"{store}-{secrets.token_hex(6)}"
        if not checked.receipt(name).taken():
            return name


def promote(
    folder: Path, store: str, bucket: Bucket, *, receipts: str, captures: Path, eval_set: Path
) -> Path:
    """Write the capture's draft folder in `eval_set/drafts` and return it."""
    checked = roots(captures, eval_set)
    key = capture_key(folder, checked.captures)
    capture = read_capture(folder, key)
    allowed = (
        PHOTO_PARSERS.keys() | CHAINS.keys()
        if capture.kind == "photo"
        else PARSERS.keys() | PHOTO_PARSERS.keys() | CHAINS.keys() | {OTHER}
    )
    if store not in allowed:
        raise Refused(f"{store} is no known store and no chain in CHAINS")
    ledger = read_ledger(checked.captures)
    entry = ledger.captures.get(key, Entry())
    if entry.promotion and Path(entry.promotion.eval_set) != checked.eval_set:
        raise Refused(f"promoted to {entry.promotion.eval_set} before, so set SPEIS_EVAL to it")
    name = entry.promotion.receipt if entry.promotion else None
    if name and checked.receipt(name).taken():
        raise Refused(f"already promoted to {name}")
    review = read_review(folder)
    if capture.kind == "photo":
        content: list[bytes] | bytes = redacted(
            capture, pulled_pages(folder, key, capture, bucket, receipts)
        )
        parsed = draft_rows(capture, photo_text(content), PHOTO_PARSERS)
        pages = [sha256(image) for image in content]
    else:
        cut = redacted_pdf_text(pulled_pdf(folder, key, capture, bucket, receipts))
        parsed = draft_rows(capture, cut, UPLOAD_PARSERS)
        content = cut.encode()
        pages = [sha256(content)]
    if name is not None and not name.startswith(f"{store}-"):
        # A promotion cut short under another store leaves its partial folder behind.
        shutil.rmtree(checked.receipt(name).partial, ignore_errors=True)
        name = None
    if name is None:
        name = new_name(store, checked)
    promotion = Promotion(name, str(checked.eval_set), pages)
    ledger.captures[key] = msgspec.structs.replace(entry, promotion=promotion)
    write_ledger(checked.captures, ledger)
    receipt = checked.receipt(name)
    private_dir(checked.drafts)
    shutil.rmtree(receipt.partial, ignore_errors=True)
    private_dir(receipt.partial)
    expected_bytes = expected(parsed).encode()
    labels_bytes = draft_labels(parsed, review).encode()
    files = (
        receipt_files(content, expected_bytes, labels_bytes)
        if isinstance(content, list)
        else text_receipt_files(content, expected_bytes, labels_bytes)
    )
    for file, data in files.items():
        write_private(receipt.partial / file, data)
    return receipt.partial.rename(receipt.draft)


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
    print((target / EXPECTED).read_text())
    print((target / LABELS).read_text())
    print(
        "Check every row and label against the photos, and every image for personal data, "
        f"then run: uv run python -m scripts.approve_capture {target}"
    )


if __name__ == "__main__":
    main()
