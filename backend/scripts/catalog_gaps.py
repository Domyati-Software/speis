"""Find catalog gaps in local products. Run from backend with python -m scripts.catalog_gaps.

Barcodes use the German resolver without household history or live lookups. Store titles
exercise direct receipt rules only. A title without a rule might still match by fuzzy search.
All reports are review queues. No catalog changes are made.
"""

import argparse
import asyncio
from collections import Counter, defaultdict
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import NamedTuple

from scripts.product_sources import (
    DEFAULT_BARCODES,
    distinct_titles,
    iter_barcodes,
    title_source,
    write_tsv,
)
from speis.barcodes.routes import Product, Suggested, resolve_product
from speis.barcodes.rules import OffFood
from speis.foods.catalog import load_catalog
from speis.foods.product_names import catalog_off_foods, receipt_match
from speis.foods.product_text import clean_words, words


class Prediction(NamedTuple):
    store: str
    code: str
    brand: str
    title: str
    state: str
    first: str
    title_hint: str
    tags: tuple[str, ...]

    def name(self) -> str:
        tokens = clean_words(self.title)
        prefix = words(self.brand)
        if tokens[: len(prefix)] == prefix:
            tokens = tokens[len(prefix) :]
        if tokens[:1] == ("bio",):
            tokens = tokens[1:]
        return " ".join(tokens)

    def conflict(self) -> bool:
        return bool(self.first and self.title_hint and self.first != self.title_hint)


async def _predictions(barcodes: Path, titles: Sequence[tuple[str, Path]]) -> list[Prediction]:
    keys = {food.id: food.key for food in load_catalog().foods}

    async def foods() -> tuple[OffFood, ...]:
        return catalog_off_foods()

    rows = []
    for code, product in iter_barcodes(barcodes):
        match, result = await resolve_product(product, "de", foods)
        first = ""
        if isinstance(result, Suggested):
            first = keys[result.food_ids[0]]
            state = "food"
        elif match is None:
            state = "screened"
        elif isinstance(result, Product):
            state = "live_lookup"
        else:
            state = "hint" if result.suggested_category else "unknown"
        rows.append(
            Prediction(
                "",
                code,
                product.brands or "",
                product.name("de") or "",
                state,
                first,
                keys[match.preferred] if match and match.preferred else "",
                tuple(product.categories_tags),
            )
        )

    for store, brand, name in distinct_titles(titles):
        match = receipt_match(name, store)
        first = ""
        if match is None:
            state = "screened"
        elif match.preferred:
            state, first = "rule", keys[match.preferred]
        else:
            state = "hint" if match.suggested_category else "unknown"
        rows.append(Prediction(store, "", brand, name, state, first, "", ()))
    return sorted(rows)


def _examples(rows: list[Prediction]) -> str:
    return " | ".join(list(dict.fromkeys(r.title for r in rows))[:3])


def _names(
    groups: dict[str, list[Prediction]],
) -> Iterator[tuple[str, int, int, int, int, int, str, str]]:
    for name, group in groups.items():
        missing = [r for r in group if not r.first]
        if missing:
            stores = sorted({r.store for r in missing if r.store})
            codes = sum(bool(r.code) for r in missing)
            yield (
                name,
                len(group),
                len(missing),
                codes,
                len(missing) - codes,
                len(stores),
                ",".join(stores),
                _examples(missing),
            )


def _tags(
    groups: dict[str, list[Prediction]],
) -> Iterator[tuple[str, int, int, int, int, str, str]]:
    for tag, group in groups.items():
        results = Counter(r.first or "(none)" for r in group)
        common = " | ".join(f"{key} ({n})" for key, n in results.most_common(4))
        yield (
            tag,
            len(group),
            sum(r.tags[-1] == tag for r in group),
            results["(none)"],
            sum(r.conflict() for r in group),
            common,
            _examples(group),
        )


def audit(barcodes: Path, titles: Sequence[tuple[str, Path]], output: Path) -> list[Prediction]:
    rows = asyncio.run(_predictions(barcodes, titles))
    mapped = {tag for food in catalog_off_foods() for tag in food.categories}
    names: dict[str, list[Prediction]] = defaultdict(list)
    tags: dict[str, list[Prediction]] = defaultdict(list)
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    conflicts: dict[tuple[str, str], list[Prediction]] = defaultdict(list)
    for row in rows:
        counts[row.store or "barcodes"][row.state] += 1
        if row.state == "screened":
            continue
        if name := row.name():
            names[name].append(row)
        for tag in set(row.tags) - mapped:
            tags[tag].append(row)
        if row.conflict():
            conflicts[row.title_hint, row.first].append(row)

    output.mkdir(parents=True, exist_ok=True)
    states = ("food", "rule", "hint", "unknown", "live_lookup", "screened")
    write_tsv(
        output / "summary.tsv",
        "source total " + " ".join(states),
        (
            (source, tally.total(), *(tally[s] for s in states))
            for source, tally in sorted(counts.items())
        ),
    )
    write_tsv(
        output / "products.tsv",
        " ".join(Prediction._fields),
        ((*row[:-1], "|".join(row.tags)) for row in rows),
    )
    names_by_misses = sorted(_names(names), key=lambda r: (-r[2], -r[5], r[0]))
    tags_by_last_position = sorted(_tags(tags), key=lambda r: (-r[2], r[0]))
    write_tsv(
        output / "unresolved_names.tsv",
        "name total missing barcodes_without_food titles_without_rule store_count stores examples",
        names_by_misses,
    )
    write_tsv(
        output / "unmapped_tags.tsv",
        "tag barcodes last_tag missing conflicts common_results examples",
        tags_by_last_position,
    )
    write_tsv(
        output / "conflicts.tsv",
        "title_hint first count example_code examples",
        (
            (hint, first, len(group), group[0].code, _examples(group))
            for (hint, first), group in sorted(conflicts.items(), key=lambda p: (-len(p[1]), p[0]))
        ),
    )
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--barcodes", type=Path, default=DEFAULT_BARCODES)
    parser.add_argument(
        "--titles", type=title_source, action="append", default=[], metavar="STORE=PATH"
    )
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    products = audit(args.barcodes, args.titles, args.output)
    print(f"Reviewed {len(products)} products. Catalog reports in {args.output}")
