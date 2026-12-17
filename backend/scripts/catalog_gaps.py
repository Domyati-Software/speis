"""Find catalog gaps in local products. Run from backend with python -m scripts.catalog_gaps.

Barcodes use the German resolver without household history or live lookups. Store titles
exercise direct receipt rules only. A title without a rule might still match by fuzzy search.
All reports are review queues. No catalog changes are made.
"""

from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import NamedTuple

from scripts.product_sources import (
    Listing,
    food_keys,
    listings,
    review_parser,
    staged_reports,
    write_tsv,
)
from speis.barcodes.resolution import Product, Suggested, predict_product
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


def predict(listing: Listing) -> Prediction:
    store, code, product = listing
    keys = food_keys()
    name = product.name("de") or ""
    first = hint = ""
    if store:
        match = receipt_match(name, store)
        if match is None:
            state = "screened"
        elif match.preferred:
            state, first = "rule", keys[match.preferred]
        else:
            state = "hint" if match.suggested_category else "unknown"
    else:
        prediction = predict_product(product, "de")
        match = prediction.match
        result = prediction.resolve(catalog_off_foods())
        hint = keys[match.preferred] if match and match.preferred else ""
        if isinstance(result, Suggested):
            first = keys[result.food_ids[0]]
            state = "food"
        elif match is None:
            state = "screened"
        elif isinstance(result, Product):
            state = "live_lookup"
        else:
            state = "hint" if result.suggested_category else "unknown"
    return Prediction(
        store, code, product.brands or "", name, state, first, hint, tuple(product.categories_tags)
    )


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


def write_gaps(predictions: Iterable[Prediction], output: Path) -> list[Prediction]:
    rows = sorted(predictions)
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
    args = review_parser(__doc__).parse_args()
    with staged_reports(args.output) as staging:
        products = write_gaps(map(predict, listings(args.barcodes, args.titles)), staging)
    print(f"Reviewed {len(products)} products. Catalog reports in {args.output}")
