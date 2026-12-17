"""Find possible till expansions for review. Only verified labels can seed expansion pairs."""

import csv
import json
from collections import Counter, defaultdict
from collections.abc import Iterator, Sequence
from itertools import pairwise
from pathlib import Path
from typing import NamedTuple

from scripts.product_sources import distinct_titles, full_title, iter_barcodes, write_tsv
from speis.barcodes.off import OffProduct, without_brand
from speis.barcodes.rules import match_categories
from speis.foods.catalog import active_catalog_keys, load_catalog
from speis.foods.product_names import barcode_match, catalog_off_foods, is_non_food_product
from speis.foods.product_text import clean_words

RECEIPTS = Path(__file__).parents[1] / "tests" / "receipts"


class Line(NamedTuple):
    store: str
    printed: str


class Evidence(NamedTuple):
    product: str
    words: set[str]
    tag_key: str
    title_key: str
    screened: bool


def labels(lines: Path | None) -> dict[Line, str]:
    if lines is None:
        verified = dict(
            row.split("\t") for row in (RECEIPTS / "labels.tsv").read_text().splitlines()
        )
        return {
            Line(path.parent.name.split("-", 1)[0], row["name"]): verified[row["name"]]
            for path in sorted((RECEIPTS / "corpus").glob("*/expected.json"))
            for row in json.loads(path.read_text())["rows"]
            if row["text"] is not None
        }

    result: dict[Line, str] = {}
    with lines.open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file, delimiter="\t")
        for row in reader:
            if not (row.get("store") or "").strip() or not (row.get("printed") or "").strip():
                raise ValueError(f"{lines}:{reader.line_num} needs store and printed")
            line = Line(row["store"].strip().lower(), row["printed"].strip())
            expected = row.get("expected") or ""
            if expected not in ("", "none") and set(expected.split("|")) - active_catalog_keys():
                raise ValueError(f"Unknown food label {expected!r}")
            if result.setdefault(line, expected) != expected:
                raise ValueError(f"Conflicting labels for {line}")
    if not result:
        raise ValueError(f"No receipt lines in {lines}")
    return result


def fragments(line: Line) -> set[str]:
    parts = [w for w in clean_words(line.printed) if w.isalpha() and len(w) >= 2]
    if line.store == "kaufland" and parts[:1] == ["klc"]:
        parts[0] = "classic"
    return set(parts)


def products(
    barcodes: Path, titles: Sequence[tuple[str, Path]]
) -> Iterator[tuple[str, str, OffProduct]]:
    for code, product in iter_barcodes(barcodes):
        yield "", code, product
    for store, brand, title in distinct_titles(titles):
        yield store, store, OffProduct(product_name=title, brands=brand)


def retrieve(
    lines: Sequence[Line], barcodes: Path, titles: Sequence[tuple[str, Path]]
) -> dict[Line, list[Evidence]]:
    # Index the longest fragment of each query, so product snapshots can stream through once.
    anchors: dict[str, list[tuple[Line, set[str]]]] = defaultdict(list)
    for line in lines:
        parts = fragments(line)
        if len(parts) < 2:
            continue
        anchor = max(parts, key=lambda x: (len(x), x))
        if len(anchor) >= 4:
            anchors[anchor[:12]].append((line, parts))
    sizes = {len(a) for a in anchors}
    keys = {f.id: f.key for f in load_catalog().foods}
    hits: dict[Line, list[Evidence]] = defaultdict(list)
    for store, source, product in products(barcodes, titles):
        words: set[str] = set()
        compounds: set[str] = set()
        for text in (
            product.brands,
            product.product_name,
            product.product_name_de,
            product.product_name_en,
        ):
            tokens = clean_words(text or "")
            words.update(tokens)
            compounds.update(a + b for a, b in pairwise(tokens))
        terms = words | compounds
        prefixes = {t[:n] for t in terms for n in sizes if len(t) >= n}
        matches = [
            line
            for prefix in prefixes
            for line, parts in anchors.get(prefix, ())
            if (not store or line.store == store)
            and all(any(t.startswith(p) for t in terms) for p in parts)
        ]
        if not matches:
            continue
        name = product.name("de") or product.product_name_en or ""
        brand = product.brands
        categories = product.categories_tags
        votes = match_categories(categories, name, catalog_off_foods()) if categories else []
        hint = barcode_match(
            name, without_brand(name, brand), brand, for_babies="en:baby-foods" in categories
        )
        evidence = Evidence(
            f"{source} {full_title(brand or '', name)}",
            words,
            keys[votes[0]] if votes else "",
            keys[hint.preferred] if hint and hint.preferred else "",
            hint is None,
        )
        for line in matches:
            hits[line].append(evidence)
    return hits


def propose(line: Line, hits: list[Evidence], votes: Counter[str]) -> tuple[str, str]:
    if is_non_food_product(line.printed) or any(h.screened for h in hits):
        return "", "non_food"
    if not hits:
        return "", "no_match"
    if not votes:
        return "", "no_tags"
    titles = {h.title_key for h in hits if h.title_key}
    if len(set(votes) | titles) > 1:
        return "", "conflict"
    if not titles:
        return "", "no_name_support"
    return next(iter(votes)), "review"


def learn(
    barcodes: Path, titles: Sequence[tuple[str, Path]], output: Path, lines: Path | None = None
) -> None:
    expected = labels(lines)
    matches = retrieve(sorted(expected), barcodes, titles)
    pairs: dict[tuple[str, str, str, str], list[str]] = defaultdict(list)
    candidates = []
    counts = Counter()
    for line, label in sorted(expected.items()):
        hits = matches.get(line, [])
        votes = Counter(h.tag_key for h in hits if h.tag_key)
        food, reason = propose(line, hits, votes)
        if not food:
            result = "abstain"
        elif not label:
            result = "unverified"
        else:
            result = "correct" if food in label.split("|") else "wrong"
        counts[result] += 1
        examples = " | ".join(sorted(h.product for h in hits)[:3])
        candidates.append(
            (
                *line,
                label,
                food,
                result,
                reason,
                len(hits),
                json.dumps(votes, sort_keys=True),
                examples,
            )
        )
        if result != "correct":
            continue
        for fragment in fragments(line):
            expansions = {w for h in hits for w in h.words if w.startswith(fragment)}
            if len(expansions) == 1 and fragment not in expansions:
                pairs[line.store, fragment, expansions.pop(), food].append(line.printed)

    output.mkdir(parents=True, exist_ok=True)
    write_tsv(
        output / "receipt_candidates.tsv",
        "store printed expected proposed result reason products tag_votes examples",
        candidates,
    )
    write_tsv(
        output / "abbreviation_pairs.tsv",
        "store fragment expansion food distinct_lines examples",
        ((*pair, len(printed), " | ".join(printed[:3])) for pair, printed in sorted(pairs.items())),
    )
    print(f"{len(expected)} receipt lines, {len(pairs)} expansion pairs for review")
    for result in ("correct", "wrong", "abstain", "unverified"):
        print(f"{result}: {counts[result]}")
