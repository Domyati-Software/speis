"""Find catalog gaps, test shortened names and propose store-specific expansions for review."""

import argparse
import re
from collections import Counter, defaultdict
from collections.abc import Iterator
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.catalog_gaps import Prediction, audit
from scripts.learn_abbreviations import learn
from scripts.product_sources import DEFAULT_BARCODES, full_title, title_source, write_tsv
from speis.foods.catalog import load_catalog
from speis.foods.product_names import receipt_match


def shortened(title: str) -> str:
    """Simulate a till that shortens long words and prints at most 18 characters."""
    return re.sub(r"[^\W\d_]{7,}", lambda m: m[0][:5] + ".", title.upper())[:18].strip()


def shortened_labels(products: list[Prediction]) -> Iterator[tuple[str, ...]]:
    """Compare direct receipt rules on the same product before and after shortening."""
    keys = {food.id: food.key for food in load_catalog().foods}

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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--barcodes", type=Path, default=DEFAULT_BARCODES)
    parser.add_argument(
        "--titles", type=title_source, action="append", default=[], metavar="STORE=PATH"
    )
    parser.add_argument(
        "--output", type=Path, required=True, help="directory for local TSV reports"
    )
    parser.add_argument(
        "--lines",
        type=Path,
        help="TSV with store, printed and optional expected columns instead of the public corpus",
    )
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output) as directory:
        staging = Path(directory)
        learn(args.barcodes, args.titles, staging, args.lines)
        products = audit(args.barcodes, args.titles, staging)
        write_tsv(
            staging / "shortened.tsv",
            "store printed full_matches short_match result examples",
            shortened_labels(products),
        )
        for path in staging.iterdir():
            path.replace(args.output / path.name)
    print(f"Reviewed {len(products)} products. Reports in {args.output}")


if __name__ == "__main__":
    main()
