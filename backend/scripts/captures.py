"""What the capture scripts share: where captures and the extended set live, which chain a
receipt's header names, and which model read counts. It imports no database, so promotion and
forgetting run without one."""

import os
import re
import secrets
from pathlib import Path

from speis.receipts.collect import Capture, ModelRead
from speis.receipts.lines import AMOUNT

REPO = Path(__file__).resolve().parents[2]
_SHARE = Path.home() / ".local" / "share" / "speis"


class Refused(Exception):
    """The step cannot run on this capture or receipt as it is."""


def captures_root() -> Path:
    """Where `mise run captures:pull` copies the captures."""
    return Path(os.environ.get("SPEIS_CAPTURES") or _SHARE / "captures")


def eval_root() -> Path:
    """The extended set: `drafts/` that promotion writes, `approved/` that went to the bucket."""
    return Path(os.environ.get("SPEIS_EVAL") or _SHARE / "eval")


def separate(eval_set: Path, captures: Path) -> None:
    """Refuses an extended set that overlaps the captures or lies in the repository, where an
    upload would take raw captures along or git would see the receipts."""
    eval_set, captures = eval_set.resolve(), captures.resolve()
    if eval_set.is_relative_to(captures) or captures.is_relative_to(eval_set):
        raise Refused(f"the extended set {eval_set} overlaps the captures {captures}")
    if eval_set.is_relative_to(REPO):
        raise Refused(f"the extended set {eval_set} is inside the repository")


def write_private(path: Path, text: str) -> None:
    """Replace `path` whole with a file only this user reads. A crash leaves the old or the new."""
    temp = path.with_name(f".{path.name}.{secrets.token_hex(4)}")
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temp, path)


# The name of each major German and Austrian grocery or drugstore chain, as OCR reads it in the
# header. A chain that no photo parser reads gets a parser of its own (add-store), a local shop
# only improves the generic parser. The models cannot say which: they name only the stores Speis
# reads. Names come before generic words, and spar and mpreis must start the line, so `Spar-Preis`
# or `1 m Preis` among the items never names a chain.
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
_PRICED = re.compile(rf"{AMOUNT}(?!\d)")
# Three or more single letters with a space between, as a till spaces a logo: `P E N N Y`.
_SPACED = re.compile(r"(?<!\S)(?:\w ){2,}\w(?!\S)")


def header(text: str) -> list[str]:
    """The lines before the first priced row, each with spaced letters joined."""
    lines = []
    for line in text.splitlines():
        if _PRICED.search(line):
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
