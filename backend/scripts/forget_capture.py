"""From backend run `uv run python -m scripts.forget_capture <capture folder>... [--yes]`.

Deletes captures from the receipts bucket and from this machine once nothing more can be learned
from them. A promoted capture goes once its folder from `promoted.tsv` is in the training bucket
with `expected.json`, `labels.tsv` and every image. With `--unlearnable "<reason>"` a capture
goes without promotion, such as a blurry photo, not a receipt, or a duplicate. Without `--yes`
the script only prints what it would delete. A capture already gone counts as deleted, so a run
cut short can run again.

The buckets are $R2_BUCKET and $R2_TRAINING_BUCKET, else `speis-belege-training`. The aws CLI
reaches them with the R2_* values from .env through tools/r2.sh.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Protocol

from scripts.add_receipt import images_of
from scripts.promote_capture import EVAL, capture_key, promoted, write_promoted

R2 = Path(__file__).resolve().parents[2] / "tools" / "r2.sh"


class Bucket(Protocol):
    def keys(self, bucket: str, prefix: str) -> set[str]: ...

    def remove(self, bucket: str, prefix: str) -> None: ...


class AwsCli:
    def _run(self, *args: str) -> str:
        done = subprocess.run(["bash", str(R2), *args], capture_output=True, text=True)
        if done.returncode:
            sys.exit(done.stderr.strip())
        return done.stdout

    def keys(self, bucket: str, prefix: str) -> set[str]:
        listed = self._run(
            "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix,
            "--query", "Contents[].Key", "--output", "json",
        )  # fmt: skip
        return set(json.loads(listed) or [])

    def remove(self, bucket: str, prefix: str) -> None:
        self._run("s3", "rm", "--recursive", f"s3://{bucket}/{prefix}")


def missing_from_training(name: str, eval_set: Path, have: set[str]) -> list[str]:
    """The files of the capture's eval folder that the training bucket lacks. Without the local
    folder the script cannot tell how many images it has, so it names the folder."""
    local = eval_set / name
    if not local.is_dir():
        return [f"{local} (not on this machine)"]
    images = [path.name for path in images_of(local)]
    return [
        key
        for key in (f"{name}/{file}" for file in ["expected.json", "labels.tsv", *images])
        if key not in have
    ]


def forget(
    folders: list[Path],
    bucket: Bucket,
    *,
    receipts: str,
    training: str,
    eval_set: Path,
    unlearnable: str | None = None,
    yes: bool = False,
) -> bool:
    """Delete each capture that may go, or say what would go. False when one may not."""
    ok = True
    for folder in folders:
        key = capture_key(folder)
        captures = folder.parents[1]
        if unlearnable is None:
            name = promoted(captures).get(key)
            if name is None and not folder.exists():
                # The bucket's copy goes first, so the capture is gone everywhere.
                print(f"{key}: already deleted")
                continue
            if name is None:
                print(f"{key}: not promoted, so kept. Promote it or pass --unlearnable.")
                ok = False
                continue
            have = bucket.keys(training, f"{name}/")
            if missing := missing_from_training(name, eval_set, have):
                print(f"{key}: s3://{training} lacks {', '.join(missing)}, so kept.")
                ok = False
                continue
        why = f"unlearnable: {unlearnable}" if unlearnable else "promoted"
        prefix = f"receipts/{key}/"
        if not yes:
            print(f"{key}: would delete s3://{receipts}/{prefix} and {folder} ({why})")
            continue
        bucket.remove(receipts, prefix)
        shutil.rmtree(folder, ignore_errors=True)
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
    ok = forget(
        [folder.resolve() for folder in options.folders],
        AwsCli(),
        receipts=os.environ["R2_BUCKET"],
        training=os.environ.get("R2_TRAINING_BUCKET", "speis-belege-training"),
        eval_set=EVAL,
        unlearnable=options.unlearnable,
        yes=options.yes,
    )
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
