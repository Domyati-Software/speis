"""What the capture scripts share: where captures and the extended set live, the private ledger of
what became of each capture, the two buckets, and which model read counts. It imports no
database, so promotion and forgetting run without one.

From the repository root, `uv --directory backend run python -m scripts.captures pull` copies new
captures from the receipts bucket into the captures folder, and `pull-eval` the approved set from
the training bucket into `approved/`, each made private once the roots and buckets check out."""

import hashlib
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Protocol
from uuid import UUID

import msgspec
from msgspec import Struct

from speis.receipts.collect import Capture, ModelRead, Review

REPO = Path(__file__).resolve().parents[2]
R2 = REPO / "tools" / "r2.sh"
_SHARE = Path.home() / ".local" / "share" / "speis"
LEDGER = "ledger.json"
PDF_FILE = "receipt.pdf"


class Refused(Exception):
    """The step cannot run on this capture or receipt as it is."""


def captures_root() -> Path:
    """Where `mise run captures:pull` copies the captures."""
    return Path(os.environ.get("SPEIS_CAPTURES") or _SHARE / "captures")


def eval_root() -> Path:
    """The extended set: `drafts/` that promotion writes, `approved/` that went to the bucket."""
    return Path(os.environ.get("SPEIS_EVAL") or _SHARE / "eval")


class Receipt(Struct, frozen=True):
    """Where a receipt of the extended set can be: the `partial` folder promotion writes, the
    `draft` it becomes, the `staging` copy approval checks and the `approved` folder."""

    partial: Path
    draft: Path
    staging: Path
    approved: Path

    def taken(self) -> bool:
        """Promotion finished it, so its name is used."""
        return self.draft.exists() or self.approved.exists()

    def leftovers(self) -> list[Path]:
        """All of it but the approved folder, which never goes."""
        return [self.draft, self.partial, self.staging]


class Roots(Struct, frozen=True):
    """The captures and the extended set. Every script that writes takes them from `roots`,
    which checks them."""

    captures: Path
    eval_set: Path

    @property
    def drafts(self) -> Path:
        return self.eval_set / "drafts"

    @property
    def approved(self) -> Path:
        return self.eval_set / "approved"

    @property
    def staging(self) -> Path:
        """Where approval checks a private copy of a draft before it moves it to `approved`."""
        return self.eval_set / "staging"

    def receipt(self, name: str) -> Receipt:
        return Receipt(
            self.drafts / f".{name}.partial",
            self.drafts / name,
            self.staging / name,
            self.approved / name,
        )


def roots(captures: Path, eval_set: Path) -> Roots:
    """Refuses roots that lie in this checkout or hold it, that overlap, or a stage folder that a
    link takes elsewhere: git would see the receipts, or an upload would take raw captures
    along."""
    captures, eval_set = captures.resolve(), eval_set.resolve()
    for root in (captures, eval_set):
        if root.is_relative_to(REPO) or REPO.is_relative_to(root):
            raise Refused(f"{root} overlaps the checkout {REPO}")
    if eval_set.is_relative_to(captures) or captures.is_relative_to(eval_set):
        raise Refused(f"the extended set {eval_set} overlaps the captures {captures}")
    checked = Roots(captures, eval_set)
    for stage in (checked.drafts, checked.approved, checked.staging):
        if stage.resolve() != stage:
            raise Refused(f"{stage} is a link to {stage.resolve()}")
    return checked


def private_dir(path: Path) -> Path:
    """`path`, readable only by this user, and every missing parent the same."""
    for folder in [*reversed(path.parents), path]:
        if not folder.exists():
            folder.mkdir(mode=0o700)
    path.chmod(0o700)
    return path


def write_private(path: Path, content: str | bytes) -> None:
    """Replace `path` whole with a file only this user reads. A crash leaves the old or the new."""
    data = content.encode() if isinstance(content, str) else content
    temp = path.with_name(f".{path.name}.{secrets.token_hex(4)}")
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temp, path)


def capture_key(folder: Path, captures: Path) -> str:
    """`<household>/<capture>`, as in the bucket. Refuses a folder that is not a capture's in
    `captures`, so no other path becomes a prefix to delete, and a household or capture folder
    that is a link, so the key named is the key deleted."""
    named = Path(os.path.normpath(folder.absolute()))
    if linked := [path for path in (named.parent, named) if path.is_symlink()]:
        raise Refused(f"{linked[0]} is a link")
    folder = named.resolve()
    key = f"{folder.parent.name}/{folder.name}"
    try:
        canonical = key == f"{UUID(folder.parent.name)}/{UUID(folder.name)}"
    except ValueError:
        canonical = False
    named_key = f"{named.parent.name}/{named.name}"
    if not canonical or named_key != key or folder.parents[1] != captures.resolve():
        raise Refused(f"{folder} is not a capture folder {captures}/<household>/<capture>")
    return key


def page_names(count: int) -> list[str]:
    """The names of a capture's or a receipt's `count` images, `1.jpg` on."""
    return [f"{number}.jpg" for number in range(1, count + 1)]


def read_capture(folder: Path, key: str) -> Capture:
    """The capture's `record.json`, refused when it is missing or names another capture."""
    if not (folder / "record.json").is_file():
        raise Refused(f"{key} has no record.json on this machine")
    capture = msgspec.json.decode((folder / "record.json").read_bytes(), type=Capture)
    if f"{capture.household_id}/{capture.id}" != key:
        raise Refused(f"{key}: its record.json is the record of another capture")
    return capture


def read_review(folder: Path) -> Review | None:
    """The capture's `review.json`, None when the member did not review it."""
    path = folder / "review.json"
    return msgspec.json.decode(path.read_bytes(), type=Review) if path.exists() else None


class Promotion(Struct, forbid_unknown_fields=True):
    """What promotion made of a capture: `receipt`, the extended set's folder it wrote,
    `eval_set`, the extended set it wrote to, so forget finds the draft there whatever SPEIS_EVAL
    says later, `pages`, the sha256 of each image it kept, and `manifest`, the sha256 of the
    `manifest.json` that approval wrote."""

    receipt: str
    eval_set: str
    pages: list[str]
    manifest: str | None = None


class Entry(Struct, omit_defaults=True, forbid_unknown_fields=True):
    """What became of one capture. `forgetting` says forget began to delete it. `checked` holds
    the food a person found right for a row name, a catalog key or `none`."""

    promotion: Promotion | None = None
    forgetting: bool = False
    checked: dict[str, str] = {}


class Ledger(Struct, omit_defaults=True, forbid_unknown_fields=True):
    """Each capture's entry by its key, and the pairs of captures a person found to be other
    purchases, though they read the same rows."""

    captures: dict[str, Entry] = {}
    apart: list[tuple[str, str]] = []


def read_ledger(captures: Path) -> Ledger:
    """The ledger stays beside the captures on this machine."""
    path = captures / LEDGER
    if not path.exists():
        return Ledger()
    return msgspec.json.decode(path.read_bytes(), type=Ledger)


def write_ledger(captures: Path, ledger: Ledger) -> None:
    write_private(captures / LEDGER, msgspec.json.format(msgspec.json.encode(ledger)) + b"\n")


def promotion_of(ledger: Ledger, receipt: str) -> Promotion:
    """The promotion of the capture that became `receipt`."""
    for entry in ledger.captures.values():
        if entry.promotion is not None and entry.promotion.receipt == receipt:
            return entry.promotion
    raise Refused(f"no capture in the ledger became {receipt}")


class Bucket(Protocol):
    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        """Each key under `prefix` and its ETag, without quotes."""
        ...

    def get(self, bucket: str, key: str) -> bytes: ...

    def put(self, bucket: str, key: str, path: Path) -> None: ...

    def remove(self, bucket: str, prefix: str) -> None: ...


def md5(content: bytes) -> str:
    """What R2 gives as the ETag of an object uploaded in one part."""
    return hashlib.md5(content).hexdigest()


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


class AwsCli:
    def _run(self, *args: str) -> bytes:
        done = subprocess.run(["bash", str(R2), *args], capture_output=True)
        if done.returncode:
            raise Refused(done.stderr.decode(errors="replace").strip())
        return done.stdout

    def etags(self, bucket: str, prefix: str) -> dict[str, str]:
        listed = self._run(
            "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix,
            "--query", "Contents[].[Key, ETag]", "--output", "json",
        )  # fmt: skip
        return {key: etag.strip('"') for key, etag in json.loads(listed) or []}

    def get(self, bucket: str, key: str) -> bytes:
        return self._run("s3", "cp", "--only-show-errors", f"s3://{bucket}/{key}", "-")

    def put(self, bucket: str, key: str, path: Path) -> None:
        self._run("s3", "cp", "--only-show-errors", str(path), f"s3://{bucket}/{key}")

    def remove(self, bucket: str, prefix: str) -> None:
        self._run("s3", "rm", "--only-show-errors", "--recursive", f"s3://{bucket}/{prefix}")

    def sync(self, source: str, folder: Path) -> None:
        """Copy what `folder` lacks of `s3://<source>`."""
        self._run("s3", "sync", "--only-show-errors", f"s3://{source}", str(folder))


def buckets() -> tuple[str | None, str]:
    """The receipts bucket, $R2_BUCKET or None, and the training bucket, $R2_TRAINING_BUCKET
    else `speis-belege-training`. Refuses one bucket in both roles."""
    receipts = os.environ.get("R2_BUCKET") or None
    training = os.environ.get("R2_TRAINING_BUCKET") or "speis-belege-training"
    if receipts == training:
        raise Refused(f"R2_BUCKET and R2_TRAINING_BUCKET both name {training}")
    return receipts, training


def pulled_pages(
    folder: Path, key: str, capture: Capture, bucket: Bucket, receipts: str
) -> list[bytes]:
    """The capture's images `1.jpg` to `<images>.jpg`. Refused unless this machine and the
    receipts bucket hold exactly those, each with the bucket's md5 as its ETag, so a page
    copied over another here never passes for the capture's own."""
    want = page_names(capture.images)
    here = sorted(path.name for path in folder.iterdir() if path.stem.isdigit())
    if here != sorted(want):
        raise Refused(f"record.json counts {capture.images} images, this machine has {here}")
    prefix = f"receipts/{key}/"
    listed = bucket.etags(receipts, prefix)
    there = {name.removeprefix(prefix): etag for name, etag in listed.items()}
    if (remote := sorted(there.keys() - {"record.json", "review.json"})) != sorted(want):
        raise Refused(f"record.json counts {capture.images} images, s3://{receipts} has {remote}")
    pages = [(folder / name).read_bytes() for name in want]
    md5s = [md5(page) for page in pages]
    if changed := [name for name, md5 in zip(want, md5s, strict=True) if there[name] != md5]:
        raise Refused(f"{changed} on this machine differ from s3://{receipts}")
    return pages


def pulled_pdf(folder: Path, key: str, capture: Capture, bucket: Bucket, receipts: str) -> bytes:
    """The capture's `receipt.pdf`. Refused unless this machine and the receipts bucket hold
    exactly that file beside `record.json` and any `review.json`, with the bucket's md5 as
    its ETag."""
    here = sorted(
        path.name for path in folder.iterdir() if path.name not in ("record.json", "review.json")
    )
    if here != [PDF_FILE]:
        raise Refused(f"record.json is a {capture.kind} capture, this machine has {here}")
    prefix = f"receipts/{key}/"
    listed = bucket.etags(receipts, prefix)
    there = {name.removeprefix(prefix): etag for name, etag in listed.items()}
    if (remote := sorted(there.keys() - {"record.json", "review.json"})) != [PDF_FILE]:
        raise Refused(f"record.json is a {capture.kind} capture, s3://{receipts} has {remote}")
    content = (folder / PDF_FILE).read_bytes()
    if there[PDF_FILE] != md5(content):
        raise Refused(f"{PDF_FILE} on this machine differs from s3://{receipts}")
    return content


def reference(capture: Capture) -> ModelRead | None:
    """The model read the member got, else the first model read with lines."""
    reads = [read for read in capture.models if read.receipt and read.receipt.lines]
    answered = [read for read in reads if read.model == capture.answered_by]
    return next(iter(answered or reads), None)


def main() -> None:
    """Pull the captures, or the approved set, into their private folder."""
    where = sys.argv[1] if len(sys.argv) > 1 else ""
    if where not in ("pull", "pull-eval"):
        sys.exit("give pull or pull-eval")
    try:
        checked = roots(captures_root(), eval_root())
        receipts, training = buckets()
        if where == "pull-eval":
            AwsCli().sync(training, private_dir(checked.approved))
        elif receipts is None:
            raise Refused("R2_BUCKET is not set: add it to .env")
        else:
            AwsCli().sync(f"{receipts}/receipts", private_dir(checked.captures))
    except Refused as refused:
        sys.exit(f"Not pulled: {refused}")


if __name__ == "__main__":
    main()
