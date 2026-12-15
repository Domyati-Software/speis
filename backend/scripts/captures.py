"""What the capture scripts share: where captures and the extended set live, the private ledger of
what became of each capture, the two buckets, which chain a receipt's header names, and which
model read counts. It imports no database, so promotion and forgetting run without one.

From the repository root, `uv --directory backend run python -m scripts.captures captures` (or
`approved`) checks the roots, makes the folder private and prints its real path, for the pull
tasks in mise.toml."""

import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Protocol
from uuid import UUID

import msgspec
from msgspec import Struct

from speis.receipts.collect import Capture, ModelRead
from speis.receipts.lines import AMOUNT

REPO = Path(__file__).resolve().parents[2]
R2 = REPO / "tools" / "r2.sh"
_SHARE = Path.home() / ".local" / "share" / "speis"
LEDGER = "ledger.json"
STAGES = ("drafts", "approved")


class Refused(Exception):
    """The step cannot run on this capture or receipt as it is."""


def captures_root() -> Path:
    """Where `mise run captures:pull` copies the captures."""
    return Path(os.environ.get("SPEIS_CAPTURES") or _SHARE / "captures")


def eval_root() -> Path:
    """The extended set: `drafts/` that promotion writes, `approved/` that went to the bucket."""
    return Path(os.environ.get("SPEIS_EVAL") or _SHARE / "eval")


class Roots(Struct, frozen=True):
    """The real paths of the captures and the extended set, checked by `roots`."""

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
    for stage in (*STAGES, "staging"):
        if (eval_set / stage).resolve() != eval_set / stage:
            raise Refused(f"{eval_set / stage} is a link to {(eval_set / stage).resolve()}")
    return Roots(captures, eval_set)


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


def read_capture(folder: Path, key: str) -> Capture:
    """The capture's `record.json`, refused when it is missing or names another capture."""
    if not (folder / "record.json").is_file():
        raise Refused(f"{key} has no record.json on this machine")
    capture = msgspec.json.decode((folder / "record.json").read_bytes(), type=Capture)
    if f"{capture.household_id}/{capture.id}" != key:
        raise Refused(f"{key}: its record.json is the record of another capture")
    return capture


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
    """What became of one capture. `forgetting` says forget began to delete it."""

    promotion: Promotion | None = None
    forgetting: bool = False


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


def buckets() -> tuple[str | None, str]:
    """The receipts bucket, $R2_BUCKET or None, and the training bucket, $R2_TRAINING_BUCKET
    else `speis-belege-training`. Refuses one bucket in both roles."""
    receipts = os.environ.get("R2_BUCKET") or None
    training = os.environ.get("R2_TRAINING_BUCKET") or "speis-belege-training"
    distinct(receipts, training)
    return receipts, training


def distinct(receipts: str | None, training: str) -> None:
    if receipts == training:
        raise Refused(f"R2_BUCKET and R2_TRAINING_BUCKET both name {training}")


def pulled_pages(
    folder: Path, key: str, capture: Capture, bucket: Bucket, receipts: str
) -> list[bytes]:
    """The capture's images `1.jpg` to `<images>.jpg`. Refused unless this machine and the
    receipts bucket hold exactly those, each with the bucket's md5 as its ETag, so a page
    copied over another here never passes for the capture's own."""
    want = [f"{number}.jpg" for number in range(1, capture.images + 1)]
    here = sorted(path.name for path in folder.iterdir() if path.stem.isdigit())
    if here != sorted(want):
        raise Refused(f"record.json counts {capture.images} images, this machine has {here}")
    prefix = f"receipts/{key}/"
    listed = bucket.etags(receipts, prefix)
    there = {name.removeprefix(prefix): etag for name, etag in listed.items()}
    if (remote := sorted(there.keys() - {"record.json", "review.json"})) != sorted(want):
        raise Refused(f"record.json counts {capture.images} images, s3://{receipts} has {remote}")
    pages = [(folder / name).read_bytes() for name in want]
    md5s = [hashlib.md5(page).hexdigest() for page in pages]
    if changed := [name for name, md5 in zip(want, md5s, strict=True) if there[name] != md5]:
        raise Refused(f"{changed} on this machine differ from s3://{receipts}")
    return pages


# The name of each major German and Austrian grocery or drugstore chain, as OCR reads it in the
# header. A chain that no photo parser reads gets a parser of its own (add-store), a local shop
# only improves the generic parser. Its keys include every store in STORE_NAMES, which the models
# name, so a chain reads the same whether the header or a model named it. Names come before generic
# words, and spar and mpreis must start the line, so `Spar-Preis` or `1 m Preis` among the items
# never names a chain.
CHAINS: dict[str, re.Pattern[str]] = {
    slug: re.compile(pattern, re.I)
    for slug, pattern in {
        "aldi": r"\baldi",
        "hofer": r"\bhofer\b",
        "lidl": r"\bl[i1l]dl\b",
        "nahkauf": r"\bnah\s*kauf",
        "edeka": r"\bedeka|\bmarktkauf|\bnah\s*(?:&|und)\s*gut\b|\be\s*center\b",
        "rewe": r"\brewe\b",
        "penny": r"\bpenny",
        "nettodk": r"\bnetto\b.*\baps\b|\bstavenhagen\b",
        "kaufland": r"\bkaufland",
        "norma": r"\bnorma\b",
        "globus": r"\bglobus\b",
        "tegut": r"\btegut",
        "alnatura": r"\balnatura",
        "denns": r"\bdenn'?s\b",
        "biocompany": r"\bbio\s*company",
        "famila": r"\bfamila",
        "combi": r"\bcombi\b",
        # OCR drops the O of a Rossmann logo; `Mein Drogeriemarkt` is its slogan.
        "rossmann": r"\br[o0]?(?:ss|ß)mann|\bmein\s*drogerie\s*markt",
        "dm": r"\bdm\s*-?\s*drogerie",
        # Müller is also a dairy brand on every other receipt.
        "mueller": r"\bm(?:ü|ue|u)ller\s+(?:drogerie|handels)|drogerie\s+m(?:ü|ue|u)ller",
        "budni": r"\bbudni",
        "metro": r"\bmetro\b",
        "spar": r"^\W*(?:euro|inter)?spar\b",
        "billa": r"\bbilla\b",
        "mpreis": r"^\W*m\s*-?\s*preis\b",
        "flink": r"\bflink\b",
        "wolt": r"\bwolt\b",
        # Netto Marken-Discount and the Danish Netto are different chains, and a till prints
        # `Netto` alone in its tax table.
        "netto": r"marken\s*-?\s*discount",
        "hit": r"\bhit\s+(?:markt|handel|ullrich)",
        "real": r"\breal\s*,\s*-|\breal\s+(?:gmbh|markt)",
    }.items()
}
# A price as a till or OCR prints it, with a decimal comma or point: `1,99`, `1.99`.
_PRICE = AMOUNT.replace(",", "[,.]")
_PRICED = re.compile(rf"(?<![\d.,]){_PRICE}(?![\d.,]*\d)")
# A line that is only a price, maybe with a tax letter or `EUR`: the price of the line above.
_PRICE_ONLY = re.compile(rf"\W*(?:EUR\s*)?{_PRICE}\s*(?:EUR|€)?\s*\*?\s*[A-Z]?\W*", re.I)
# Three or more single letters with a space between, as a till spaces a logo: `P E N N Y`.
_SPACED = re.compile(r"(?<!\S)(?:\w ){2,}\w(?!\S)")


def header(text: str) -> list[str]:
    """The lines before the first priced row, each with spaced letters joined. A price alone on
    its line belongs to the line above it that is not blank, which is then a row too."""
    lines = []
    for line in text.splitlines():
        if _PRICED.search(line):
            if _PRICE_ONLY.fullmatch(line):
                while lines and not lines[-1].strip():
                    lines.pop()
                if lines:
                    lines.pop()
            break
        lines.append(_SPACED.sub(lambda spaced: spaced[0].replace(" ", ""), line))
    return lines


def chain_of(text: str) -> str | None:
    """The chain the header names first. A brand among the items names no chain."""
    for line in header(text):
        for slug, name in CHAINS.items():
            if name.search(line):
                return slug
    return None


def reference(capture: Capture) -> ModelRead | None:
    """The model read the member got, else the first model read with lines."""
    reads = [read for read in capture.models if read.receipt and read.receipt.lines]
    answered = [read for read in reads if read.model == capture.answered_by]
    return next(iter(answered or reads), None)


def main() -> None:
    """Print the real path of the captures or the approved set, made private, for a pull."""
    where = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        checked = roots(captures_root(), eval_root())
    except Refused as refused:
        sys.exit(f"Not pulled: {refused}")
    folders = {"captures": checked.captures, "approved": checked.approved}
    if where not in folders:
        sys.exit("give captures or approved")
    print(private_dir(folders[where]))


if __name__ == "__main__":
    main()
