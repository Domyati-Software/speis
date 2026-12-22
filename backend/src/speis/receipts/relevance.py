"""Layer 2 grocery relevance gate. Pure: no I/O, never re-reads amounts."""

import re
from collections import Counter
from functools import lru_cache
from typing import Literal

from msgspec import Struct

from speis.foods.product_names import receipt_match
from speis.receipts.lines import (
    NotGrocery,
    ParsedDocument,
    ParsedReceipt,
    ReceiptLine,
    receipt_text,
)

type Channel = Literal["pdf", "photo", "email"]


class Relevance(Struct, frozen=True):
    keep: bool
    reason: str


# A place that serves food. Its dishes are food words, so only the venue header tells. Product
# lines can carry such words too (frozen pizza or baguette), so these count only above the first
# bought line.
_VENUE = re.compile(
    r"(?i)\b(?:restaurant|ristorante|trattoria|pizzeria|osteria|taverne|gasthaus|gasthof"
    r"|wirtshaus|imbiss|bistro|brasserie|steakhaus|steakhouse|kantine|mensa)\b"
)
# What only table service prints. These count on any line that is not a bought line.
_SERVICE = re.compile(
    r"(?i)\b(?:tisch\s*(?:nr\.?\s*)?\d+|trinkgeld|kellner(?:in)?|gedeck|bewirtung\w*|bedienung\s*:)"
)
# A tariff or a fee is no food, though the catalog may find a food inside the compound.
_TARIFF = re.compile(r"(?i)(?:preis|gebühr|pauschale|tarif|abschlag|entgelt)\b")
_ARTICLE_NUMBER = re.compile(r"^\d{4,}\s+")
_ITEM_LEAD = re.compile(r"^(?:\d{1,14}\s*(?:x\s+)?)+")


@lru_cache(maxsize=4096)
def _catalog(name: str) -> Literal["food", "household", "unknown"]:
    name = _ARTICLE_NUMBER.sub("", name)
    if _TARIFF.search(name):
        return "unknown"
    match = receipt_match(name, "other")
    if match is None:
        return "household"
    if match.preferred is not None or match.suggested_category is not None:
        return "food"
    return "unknown"


def _served(raw_text: str, names: list[str]) -> bool:
    keys = [receipt_text(name) for name in names]
    first_item: int | None = None
    other: list[str] = []
    lines = raw_text.splitlines()
    for i, line in enumerate(lines):
        key = receipt_text(line)
        cands = (key, _ITEM_LEAD.sub("", key))
        is_item = any(
            name and any(cand == name or cand.startswith(name + " ") for cand in cands)
            for name in keys
        ) or (
            not _VENUE.search(line)
            and any(
                len(cand) >= 4 and any(name.startswith(cand + " ") for name in keys)
                for cand in cands
            )
        )
        if is_item:
            first_item = i if first_item is None else first_item
        else:
            other.append(line)
    head = lines[: first_item if first_item is not None else len(lines)]
    return any(_VENUE.search(line) for line in head) or any(_SERVICE.search(line) for line in other)


def _classify_line(line: ReceiptLine) -> Literal["food", "household", "unknown"]:
    kind = _catalog(line.name)
    if kind == "unknown" and isinstance(line.search_name, str) and line.search_name:
        return _catalog(line.search_name)
    return kind


def grocery_relevance(parsed: ParsedDocument, raw_text: str, *, channel: Channel) -> Relevance:
    """Decide whether a Layer 1 `ParsedDocument` belongs in a household's grocery inbox."""
    lines = parsed.receipt.lines
    names = [line.name for line in lines]
    if not names:
        return Relevance(False, "no_lines")
    kinds = Counter(_classify_line(line) for line in lines)
    food, household, total = kinds["food"], kinds["household"], len(names)
    known = food + household

    # PDF text is exact, so unverified amounts mean an unrecognized layout, not OCR noise.
    if parsed.tier == "structural" and channel != "photo":
        return Relevance(False, "unverified_text")
    if _served(raw_text, names):
        return Relevance(False, "served_food")
    if channel == "email":
        if known == 0:
            return Relevance(False, "mail_without_catalog_evidence")
        if known < 2:
            return Relevance(False, f"mail_thin_evidence:{known}/{total}")
        if 2 * known < total:
            return Relevance(False, f"mail_minority_known:{known}/{total}")
        return Relevance(True, f"food:{food}/{total}" if food else f"household:{household}/{total}")
    if food:
        return Relevance(True, f"food:{food}/{total}")
    if household:
        return Relevance(True, f"household:{household}/{total}")
    return Relevance(False, f"no_catalog_evidence:{total}")


def admit[R: ParsedReceipt](
    receipt: R,
    raw_text: str,
    *,
    channel: Channel,
    structural: bool = False,
) -> R:
    """Return `receipt` when it passes Layer 2 grocery admission, else raise `NotGrocery`."""
    rel = grocery_relevance(
        ParsedDocument(receipt, "structural" if structural else "exact"),
        raw_text,
        channel=channel,
    )
    if not rel.keep:
        raise NotGrocery(rel.reason)
    return receipt
