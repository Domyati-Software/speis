"""From backend run `uv run python -m scripts.forget_capture <capture folder>... [--yes]`.

Deletes captures from the receipts bucket and from this machine once nothing more can be learned
from them. Without `--yes` it only prints what it would delete. A capture goes when one of these
holds, and otherwise stays and fails the run:

- It was promoted and approved: its approved folder passes `check_receipt` against the training
  bucket, and its `manifest.json`, here and in the bucket, is the one whose sha256 approval wrote
  into the ledger.
- `--unlearnable "<reason>"`: a person found nothing to learn, such as a blurry photo, not a
  receipt, or a possible duplicate they compared with the capture kept.

Whatever is left here of the capture's receipt, its draft, a promotion or approval cut short,
goes with the capture. An approved receipt never goes.
- `--duplicate-of <kept folder>`: the two captures have byte-identical complete images. The
  script compares them itself, once each capture's images here are the ones the receipts bucket
  has for it.

Each folder must be a capture's folder in $SPEIS_CAPTURES, else ~/.local/share/speis/captures.
The two exceptions need its `record.json` on this machine, naming the same household and capture.
The first deletion needs the capture in the receipts bucket, so a training bucket given as
$R2_BUCKET deletes nothing. The ledger marks a capture before deleting it, so a run cut short can
run again: a capture gone from this machine counts as deleted only when the ledger marked it and
the receipts bucket has nothing under its prefix. The mark goes only once nothing of the capture
is left here. A dry run changes nothing, not even the ledger.

`--distinct <capture> <other>` deletes nothing. It records in the ledger that two captures a
person compared are different purchases, though they read the same rows, so triage no longer
reports them as possible duplicates of each other.

`--local-only` deletes from this machine alone a capture the receipts bucket no longer has, such
as one that triage reports `expired` or `incomplete`. A promoted one still needs its approved
receipt verified, or `--unlearnable`.

It prints each capture's key and what it did, never a row or a label, and drops the forgotten
captures' lines from `triage.tsv`. The buckets are $R2_BUCKET, needed to delete or with
`--local-only`, and $R2_TRAINING_BUCKET, else `speis-belege-training`, which must differ. The
aws CLI reaches them with the R2_* values from .env through tools/r2.sh.
"""

import argparse
import shutil
import sys
from pathlib import Path

from scripts.captures import (
    AwsCli,
    Bucket,
    Entry,
    Ledger,
    Promotion,
    Refused,
    Roots,
    buckets,
    capture_key,
    captures_root,
    distinct,
    eval_root,
    pulled_pages,
    read_capture,
    read_ledger,
    roots,
    write_ledger,
    write_private,
)
from scripts.extended_receipt import check_receipt


def promoted_problem(
    promotion: Promotion, checked: Roots, bucket: Bucket, training: str
) -> str | None:
    """Why the training bucket does not hold the capture's approved receipt, None when it does."""
    if promotion.manifest is None:
        return "promoted but not approved"
    try:
        approved = check_receipt(
            checked.approved / promotion.receipt, (bucket, training), catalog=False
        )
    except (Refused, FileNotFoundError) as refused:
        return str(refused)
    if approved.digest != promotion.manifest:
        return f"{promotion.receipt}/manifest.json is not the one approval recorded"
    return None


def same_images(
    folder: Path, key: str, kept: Path, kept_key: str, bucket: Bucket, receipts: str | None
) -> str | None:
    """Why `folder` is no byte-identical duplicate of `kept`, None when it is. Each capture's
    pages here must first be its own in the receipts bucket."""
    capture, other = read_capture(folder, key), read_capture(kept, kept_key)
    if key == kept_key or capture.household_id != other.household_id:
        return "not another capture of the same household"
    if receipts is None:
        return "comparing the images with the receipts bucket needs R2_BUCKET"
    try:
        pages = pulled_pages(folder, key, capture, bucket, receipts)
        kept_pages = pulled_pages(kept, kept_key, other, bucket, receipts)
    except Refused as refused:
        return str(refused)
    if pages != kept_pages:
        return "other images than the capture kept"
    return None


def forget(
    folders: list[Path],
    bucket: Bucket,
    *,
    captures: Path,
    receipts: str | None,
    training: str,
    eval_set: Path,
    unlearnable: str | None = None,
    duplicate_of: Path | None = None,
    local_only: bool = False,
    yes: bool = False,
) -> bool:
    """Delete each capture that may go, or say what would go. False when one may not. Refuses
    the whole run, before deleting anything, for a folder that is not a capture's."""
    if unlearnable is not None and not unlearnable.strip():
        raise Refused("--unlearnable needs a reason")
    if unlearnable is not None and duplicate_of is not None:
        raise Refused("give --unlearnable or --duplicate-of, not both")
    if (yes or local_only) and receipts is None:
        raise Refused("deleting, and --local-only, need R2_BUCKET")
    distinct(receipts, training)
    checked = roots(captures, eval_set)
    keys = {capture_key(folder, checked.captures): folder.resolve() for folder in folders}
    exception = unlearnable is not None or duplicate_of is not None
    for key, folder in keys.items():
        if folder.exists() and (exception or (folder / "record.json").exists()):
            read_capture(folder, key)
    kept = None
    if duplicate_of is not None:
        kept = (duplicate_of.resolve(), capture_key(duplicate_of, checked.captures))
        if kept[1] in keys:
            raise Refused(f"{kept[1]} is the capture kept, so it is not forgotten")
    ok = True
    forgotten = []
    for key, folder in keys.items():
        ledger = read_ledger(checked.captures)
        entry = ledger.captures.get(key, Entry())
        prefix = f"receipts/{key}/"
        if entry.promotion and Path(entry.promotion.eval_set) != checked.eval_set:
            print(f"{key}: kept: promoted to {entry.promotion.eval_set}, so set SPEIS_EVAL to it")
            ok = False
            continue
        if not folder.exists():
            if not (entry.forgetting and receipts and not bucket.etags(receipts, prefix)):
                print(f"{key}: kept: not on this machine")
                ok = False
            elif not yes:
                print(f"{key}: deleted already, would delete what is left of it here")
            elif removed(key, leftovers(checked, entry)):
                del ledger.captures[key]
                write_ledger(checked.captures, ledger)
                print(f"{key}: deleted already, and what was left of it here")
                forgotten.append(key)
            else:
                ok = False
            continue
        if kept is not None:
            # Once forgetting began, the images were found the same and may be partly deleted.
            same = None if entry.forgetting else same_images(folder, key, *kept, bucket, receipts)
            why, problem = "duplicate", same
        elif unlearnable is not None:
            why, problem = "unlearnable", None
        elif entry.promotion is not None:
            why, problem = "promoted", promoted_problem(entry.promotion, checked, bucket, training)
        elif local_only:
            why, problem = "gone from the receipts bucket", None
        else:
            why, problem = "", "not promoted, so promote it or pass --unlearnable"
        if problem is None and receipts is not None:
            problem = bucket_problem(bucket.etags(receipts, prefix), entry, receipts, local_only)
        if problem is not None:
            print(f"{key}: kept: {problem}")
            ok = False
            continue
        where = "this machine" if local_only else f"s3://{receipts or '$R2_BUCKET'} and here"
        if not yes:
            print(f"{key}: would delete from {where} ({why})")
            continue
        assert receipts
        if remove(key, folder, ledger, checked, bucket, receipts, local_only):
            print(f"{key}: deleted from {where} ({why})")
            forgotten.append(key)
        else:
            ok = False
    drop_details(checked.captures, set(forgotten))
    return ok


def bucket_problem(
    listed: dict[str, str], entry: Entry, receipts: str, local_only: bool
) -> str | None:
    """Why the receipts bucket's listing of the capture forbids this deletion."""
    if local_only and listed:
        return f"still in s3://{receipts}: forget it without --local-only"
    if not local_only and not listed and not entry.forgetting:
        return f"s3://{receipts} has nothing of it: is R2_BUCKET the receipts bucket?"
    return None


def remove(
    key: str,
    folder: Path,
    ledger: Ledger,
    checked: Roots,
    bucket: Bucket,
    receipts: str,
    local_only: bool,
) -> bool:
    """Mark the capture in the ledger, delete it and what is left of its receipt here, then its
    entry. False, with the mark kept, when this machine keeps a copy."""
    entry = ledger.captures.setdefault(key, Entry())
    entry.forgetting = True
    write_ledger(checked.captures, ledger)
    if not local_only:
        bucket.remove(receipts, f"receipts/{key}/")
    if not removed(key, [folder, *leftovers(checked, entry)]):
        return False
    del ledger.captures[key]
    write_ledger(checked.captures, ledger)
    return True


def leftovers(checked: Roots, entry: Entry) -> list[Path]:
    """The capture's draft, a promotion cut short and approval's copy, never its approved
    receipt."""
    if entry.promotion is None:
        return []
    name = entry.promotion.receipt
    return [checked.drafts / name, checked.drafts / f".{name}.partial", checked.staging / name]


def removed(key: str, paths: list[Path]) -> bool:
    """Delete `paths`, or say which stays."""
    for path in paths:
        try:
            shutil.rmtree(path)
        except FileNotFoundError:
            pass
        except OSError as error:
            print(f"{key}: {path} stays on this machine: {error.strerror}")
            return False
    return True


def drop_details(captures: Path, forgotten: set[str]) -> None:
    """Drop the lines of forgotten captures from `triage.tsv`. Its fields are escaped, so the
    third is always the capture."""
    details = captures / "triage.tsv"
    if not forgotten or not details.exists():
        return
    lines = details.read_text().splitlines(keepends=True)
    write_private(details, "".join(line for line in lines if line.split("\t")[2] not in forgotten))


def tell_apart(pair: list[Path], *, captures: Path, eval_set: Path) -> list[str]:
    """Record in the ledger that the two captures are different purchases, though they read the
    same rows, so triage no longer reports them as possible duplicates. Returns their keys."""
    checked = roots(captures, eval_set)
    keys = [capture_key(folder, checked.captures) for folder in pair]
    for folder, key in zip(pair, keys, strict=True):
        read_capture(folder.resolve(), key)
    if keys[0] == keys[1]:
        raise Refused("--distinct needs two captures")
    ledger = read_ledger(checked.captures)
    low, high = sorted(keys)
    if (low, high) not in ledger.apart:
        ledger.apart.append((low, high))
    write_ledger(checked.captures, ledger)
    return keys


def main() -> None:
    args = argparse.ArgumentParser(description="Delete captures that taught what they can")
    args.add_argument("folders", type=Path, nargs="*", help="capture folders")
    args.add_argument(
        "--distinct",
        type=Path,
        nargs=2,
        metavar=("CAPTURE", "OTHER"),
        help="record that two possible duplicates are different purchases, and delete nothing",
    )
    args.add_argument("--unlearnable", metavar="REASON", help="delete without promotion")
    args.add_argument(
        "--duplicate-of", type=Path, metavar="KEPT", help="delete a byte-identical duplicate"
    )
    args.add_argument(
        "--local-only", action="store_true", help="delete here what the bucket no longer has"
    )
    args.add_argument("--yes", action="store_true", help="delete; without it, only print")
    options = args.parse_args()
    if bool(options.distinct) == bool(options.folders):
        args.error("give capture folders, or --distinct and two captures")
    try:
        if options.distinct:
            keys = tell_apart(options.distinct, captures=captures_root(), eval_set=eval_root())
            print(f"{keys[0]} and {keys[1]}: different purchases")
            return
        receipts, training = buckets()
        ok = forget(
            options.folders,
            AwsCli(),
            captures=captures_root(),
            receipts=receipts,
            training=training,
            eval_set=eval_root(),
            unlearnable=options.unlearnable,
            duplicate_of=options.duplicate_of,
            local_only=options.local_only,
            yes=options.yes,
        )
    except Refused as refused:
        sys.exit(f"Nothing forgotten: {refused}")
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
