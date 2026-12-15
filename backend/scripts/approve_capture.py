"""From backend run `uv run python -m scripts.approve_capture <draft folder>`.

Approves a draft that `scripts.promote_capture` wrote, once every row, label and image was
checked, and uploads it to the training bucket, which keeps it for good. It refuses a draft with
a `?` label, without `expected.json`, or with a file a receipt does not have. It writes
`manifest.json` with each file's sha256 and md5, moves the folder from `drafts/` to `approved/`,
and copies those files alone to `s3://<training bucket>/<folder>/`. It refuses when that prefix
holds anything else, and then compares each object's ETag, which R2 sets to the md5 of a
single-part upload, with the manifest. Run it again on the approved folder after an upload cut
short.

The bucket is $R2_TRAINING_BUCKET, else `speis-belege-training`. The aws CLI reaches it with the
R2_* values from .env through tools/r2.sh.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Protocol

from scripts.add_receipt import images_of
from scripts.captures import Refused, captures_root, eval_root, separate

R2 = Path(__file__).resolve().parents[2] / "tools" / "r2.sh"
MANIFEST = "manifest.json"
TEXTS = ("expected.json", "labels.tsv")


class Bucket(Protocol):
    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        """Each key under `prefix` and its ETag, without quotes."""
        ...

    def put(self, bucket: str, key: str, path: Path) -> None: ...

    def remove(self, bucket: str, prefix: str) -> None: ...


class AwsCli:
    def _run(self, *args: str) -> str:
        done = subprocess.run(["bash", str(R2), *args], capture_output=True, text=True)
        if done.returncode:
            sys.exit(done.stderr.strip())
        return done.stdout

    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        listed = self._run(
            "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix,
            "--query", "Contents[].[Key, ETag]", "--output", "json",
        )  # fmt: skip
        return {key: etag.strip('"') for key, etag in json.loads(listed) or []}

    def put(self, bucket: str, key: str, path: Path) -> None:
        self._run("s3", "cp", "--only-show-errors", str(path), f"s3://{bucket}/{key}")

    def remove(self, bucket: str, prefix: str) -> None:
        self._run("s3", "rm", "--only-show-errors", "--recursive", f"s3://{bucket}/{prefix}")


def receipt_files(folder: Path) -> list[Path]:
    """The images `1.jpg` on, `expected.json` and `labels.tsv`. Refuses a folder with a gap in
    the images, without one of the files, or with any other file but the manifest."""
    images = [path.name for path in images_of(folder)]
    if not images or images != [f"{number}.jpg" for number in range(1, len(images) + 1)]:
        raise Refused(f"{folder} has the images {images}, not 1.jpg on")
    names = [*images, *TEXTS]
    present = {path.name: path for path in folder.iterdir()}
    if others := sorted(present.keys() - {*names, MANIFEST}):
        raise Refused(f"{folder} holds {others}, which a receipt does not have")
    if missing := [name for name in names if name not in present]:
        raise Refused(f"{folder} lacks {missing}")
    if links := sorted(name for name, path in present.items() if path.is_symlink()):
        raise Refused(f"{folder} holds links {links}")
    return [folder / name for name in names]


def checked(folder: Path) -> list[Path]:
    """The draft's files, refused while a label is `?` or `expected.json` is not JSON."""
    files = receipt_files(folder)
    try:
        json.loads((folder / "expected.json").read_text())
    except ValueError as error:
        raise Refused(f"{folder}/expected.json is not JSON: {error}") from None
    for line in (folder / "labels.tsv").read_text().splitlines():
        name, tab, label = line.partition("\t")
        if not tab or label in ("", "?"):
            raise Refused(f"{folder}/labels.tsv has no label for {name}")
    return files


def md5(path: Path) -> str:
    return hashlib.md5(path.read_bytes()).hexdigest()


def write_manifest(folder: Path, files: list[Path]) -> None:
    entries = [
        {
            "name": path.name,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "md5": md5(path),
        }
        for path in files
    ]
    (folder / MANIFEST).write_text(json.dumps({"files": entries}, indent=2) + "\n")


def wanted(folder: Path) -> dict[str, str]:
    """Every key the receipt's prefix must hold and the md5 its ETag must be: the files the
    manifest names, then the manifest."""
    manifest = json.loads((folder / MANIFEST).read_text())
    keys = {f"{folder.name}/{entry['name']}": entry["md5"] for entry in manifest["files"]}
    return keys | {f"{folder.name}/{MANIFEST}": md5(folder / MANIFEST)}


def mismatches(bucket: Bucket, training: str, folder: Path) -> list[str]:
    """How the training bucket's copy of the approved `folder` differs from its manifest."""
    want = wanted(folder)
    have = bucket.etags(training, f"{folder.name}/")
    return [
        *(f"lacks {key}" for key in want if key not in have),
        *(f"{key} has other content" for key in want if key in have and have[key] != want[key]),
        *(f"holds {key}, which the manifest does not name" for key in have if key not in want),
    ]


def upload(bucket: Bucket, training: str, folder: Path) -> None:
    """Copy the approved `folder` to the training bucket and verify every object."""
    want = wanted(folder)
    for key, digest in want.items():
        if md5(folder / key.split("/", 1)[1]) != digest:
            raise Refused(f"{key} changed after approval")
    have = bucket.etags(training, f"{folder.name}/")
    if other := sorted(key for key in have if want.get(key) != have[key]):
        raise Refused(f"s3://{training}/{folder.name}/ already holds other content: {other}")
    for key in want.keys() - have.keys():
        bucket.put(training, key, folder / key.split("/", 1)[1])
    if problems := mismatches(bucket, training, folder):
        raise Refused(f"s3://{training}/{folder.name}/ " + ", ".join(problems))


def approve(folder: Path, bucket: Bucket, *, training: str, captures: Path, eval_set: Path) -> Path:
    """Approve the draft `folder`, or take an approved one, upload it and return it."""
    separate(eval_set, captures)
    folder = folder.resolve()
    drafts, approved = (eval_set / "drafts").resolve(), (eval_set / "approved").resolve()
    if folder.parent == drafts:
        files = checked(folder)
        target = approved / folder.name
        if target.exists():
            raise Refused(f"{target} exists already")
        write_manifest(folder, files)
        approved.mkdir(parents=True, exist_ok=True)
        folder = folder.rename(target)
    elif folder.parent == approved and (folder / MANIFEST).exists():
        receipt_files(folder)
    else:
        raise Refused(f"{folder} is no draft in {drafts} and no approved receipt in {approved}")
    upload(bucket, training, folder)
    return folder


def main() -> None:
    args = argparse.ArgumentParser(description="Approve a checked draft and upload it")
    args.add_argument("folder", type=Path, help="the draft's folder, or an approved folder")
    options = args.parse_args()
    training = os.environ.get("R2_TRAINING_BUCKET", "speis-belege-training")
    try:
        folder = approve(
            options.folder,
            AwsCli(),
            training=training,
            captures=captures_root(),
            eval_set=eval_root(),
        )
    except Refused as refused:
        sys.exit(f"Not approved: {refused}")
    print(f"s3://{training}/{folder.name}/ matches {folder / MANIFEST}")


if __name__ == "__main__":
    main()
