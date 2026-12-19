"""Find catalog gaps, test shortened names and propose store-specific expansions for review."""

import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path

from scripts.catalog_gaps import Prediction, predict, write_gaps
from scripts.learn_abbreviations import ReceiptIndex, write_candidates
from scripts.product_sources import (
    Listing,
    food_keys,
    full_title,
    listings,
    review_parser,
    staged_reports,
    write_tsv,
)
from speis.foods.product_names import receipt_match


def shortened(title: str) -> str:
    """Simulate a till that shortens long words and prints at most 18 characters."""
    return re.sub(r"[^\W\d_]{7,}", lambda m: m[0][:5] + ".", title.upper())[:18].strip()


def shortened_labels(products: list[Prediction]) -> Iterator[tuple[str, ...]]:
    """Compare direct receipt rules on the same product before and after shortening."""
    keys = food_keys()

    def direct(name: str, store: str) -> str:
        match = receipt_match(name, store or "other")
        return keys[match.preferred] if match and match.preferred else ""

    groups: dict[tuple[str, str], dict[str, str]] = defaultdict(dict)
    for row in products:
        title = row.title if row.store else full_title(row.brand.split(",")[0], row.title)
        printed = shortened(title)
        if printed:
            examples = groups[row.store, printed]
            key = (row.first if row.store else direct(title, row.store)) or "?"
            if key not in examples or title.upper() != printed:
                examples[key] = title

    counts = Counter()
    for (store, printed), examples in sorted(groups.items()):
        if all(title.upper() == printed for title in examples.values()):
            continue
        short = direct(printed, store)
        if len(examples.keys() - {"?"}) > 1:
            result = "collision"
        elif "?" in examples:
            result = "unverified"
        elif not short:
            result = "lost"
        elif short in examples:
            result = "same"
        else:
            result = "changed"
        counts[result] += 1
        foods = sorted(examples)
        yield store, printed, "|".join(foods), short, result, " | ".join(examples[k] for k in foods)
    print(f"Distinct simulated labels by store or barcode source: {dict(sorted(counts.items()))}")


def review(sources: Iterable[Listing], output: Path, lines: Path | None = None) -> None:
    index = ReceiptIndex(lines)

    def predictions() -> Iterator[Prediction]:
        for item in sources:
            index.record(item)
            yield predict(item)

    with staged_reports(output) as staging:
        products = write_gaps(predictions(), staging)
        write_candidates(index, staging)
        write_tsv(
            staging / "shortened.tsv",
            "store printed full_matches short_match result examples",
            shortened_labels(products),
        )
    print(f"Reviewed {len(products)} products. Reports in {output}")


if __name__ == "__main__":
    parser = review_parser(__doc__)
    parser.add_argument(
        "--lines",
        type=Path,
        help="TSV with store, printed and optional expected columns instead of the public corpus",
    )
    args = parser.parse_args()
    review(listings(args.barcodes, args.titles), args.output, args.lines)
