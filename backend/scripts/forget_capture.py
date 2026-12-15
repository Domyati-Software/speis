"""From backend run `uv run python -m scripts.forget_capture <capture folder>... [--yes]`.

Deletes captures from the receipts bucket and from this machine once nothing more can be learned
from them. A promoted capture goes once the training bucket holds its approved folder from
`promoted.tsv` exactly as that folder's `manifest.json` says. With `--unlearnable "<reason>"` a
capture goes without promotion, such as a blurry photo, not a receipt, or a duplicate. Without
`--yes` the script only prints what it would delete. A capture whose folder is gone counts as
deleted only when the receipts bucket has nothing under its prefix, so a run cut short can run
again. Any other failure keeps the capture's line in `promoted.tsv` and fails the run.

Every folder must be a capture's folder in $SPEIS_CAPTURES, else ~/.local/share/speis/captures,
and its `record.json` must name the same household and capture. The buckets are $R2_BUCKET,
needed only with `--yes`, and $R2_TRAINING_BUCKET, else `speis-belege-training`. The aws CLI
reaches them with the R2_* values from .env through tools/r2.sh.
"""

import argparse
import os
import shutil
import sys
from pathlib import Path

from scripts.approve_capture import MANIFEST, AwsCli, Bucket, mismatches
from scripts.captures import Refused, captures_root, eval_root
from scripts.promote_capture import capture_key, promoted, read_capture, write_promoted


def forget(
    folders: list[Path],
    bucket: Bucket,
    *,
    captures: Path,
    receipts: str | None,
    training: str,
    eval_set: Path,
    unlearnable: str | None = None,
    yes: bool = False,
) -> bool:
    """Delete each capture that may go, or say what would go. False when one may not. Refuses
    the whole run, before deleting anything, for a folder that is not a capture's."""
    if unlearnable is not None and not unlearnable.strip():
        raise Refused("--unlearnable needs a reason")
    if yes and receipts is None:
        raise Refused("deleting needs R2_BUCKET")
    keys = [(folder, capture_key(folder, captures)) for folder in folders]
    for folder, key in keys:
        if (folder / "record.json").exists():
            read_capture(folder, key)
    ok = True
    for folder, key in keys:
        prefix = f"receipts/{key}/"
        if unlearnable is None:
            name = promoted(captures).get(key)
            if name is None and not folder.exists():
                if receipts is None or bucket.etags(receipts, prefix):
                    print(f"{key}: not on this machine, so kept.")
                    ok = False
                else:
                    print(f"{key}: already deleted")
                continue
            if name is None:
                print(f"{key}: not promoted, so kept. Promote it or pass --unlearnable.")
                ok = False
                continue
            approved = eval_set / "approved" / name
            if not (approved / MANIFEST).exists():
                problems = [f"{approved} is not approved on this machine"]
            else:
                problems = mismatches(bucket, training, approved)
            if problems:
                print(f"{key}: s3://{training}/{name}/ {', '.join(problems)}, so kept.")
                ok = False
                continue
        why = f"unlearnable: {unlearnable}" if unlearnable else "promoted"
        if not yes:
            print(
                f"{key}: would delete s3://{receipts or '$R2_BUCKET'}/{prefix} and {folder} ({why})"
            )
            continue
        assert receipts
        bucket.remove(receipts, prefix)
        try:
            shutil.rmtree(folder)
        except FileNotFoundError:
            pass
        except OSError as error:
            print(f"{key}: deleted from the bucket, but {folder} stays: {error}")
            ok = False
            continue
        folders_left = promoted(captures)
        if folders_left.pop(key, None) is not None:
            write_promoted(captures, folders_left)
        print(f"{key}: deleted ({why})")
    return ok


def main() -> None:
    args = argparse.ArgumentParser(description="Delete captures that taught what they can")
    args.add_argument("folders", type=Path, nargs="+", help="capture folders")
    args.add_argument("--unlearnable", metavar="REASON", help="delete without promotion")
    args.add_argument("--yes", action="store_true", help="delete; without it, only print")
    options = args.parse_args()
    receipts = os.environ.get("R2_BUCKET") or None
    training = os.environ.get("R2_TRAINING_BUCKET", "speis-belege-training")
    if receipts == training:
        sys.exit("R2_BUCKET and R2_TRAINING_BUCKET name the same bucket")
    try:
        ok = forget(
            options.folders,
            AwsCli(),
            captures=captures_root(),
            receipts=receipts,
            training=training,
            eval_set=eval_root(),
            unlearnable=options.unlearnable,
            yes=options.yes,
        )
    except Refused as refused:
        sys.exit(f"Nothing forgotten: {refused}")
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
