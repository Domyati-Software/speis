"""Show what a brand's products would be suggested as under another kind.

    uv run python scripts/compare_brand_kinds.py --store lidl "Bio Organic" Kania

For each brand it replays up to 60 of its product titles from the retail barcode table as
`<brand> <title>` receipt lines, once with the brand's kind in `retail_brands.tsv` and once
with `--kind` (default `store_brand`), and prints every line whose first suggestion changes.
Read each change: a kind earns its place only when the changes are right.
"""

import argparse
import csv
import gzip
from collections import defaultdict
from pathlib import Path

from msgspec.structs import replace

from speis.foods import product_names
from speis.foods.catalog import load_catalog
from speis.foods.product_names import receipt_match
from speis.foods.product_text import words

BARCODES = Path(__file__).resolve().parents[1] / "migrations/data/retail_barcodes_v1.csv.gz"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("brands", nargs="+")
    parser.add_argument("--store", default="other")
    parser.add_argument("--kind", default="store_brand")
    args = parser.parse_args()

    keys = {food.id: food.key for food in load_catalog().foods}
    wanted = {words(name): name for name in args.brands}
    titles: dict[str, list[str]] = defaultdict(list)
    with gzip.open(BARCODES, "rt", encoding="utf-8") as file:
        for row in csv.reader(file):
            for brand in row[4].split(","):
                if (name := wanted.get(words(brand))) and row[1] and len(titles[name]) < 60:
                    titles[name].append(row[1])

    def suggest(line: str) -> str:
        match = receipt_match(line, args.store)
        if match is None:
            return "non-food"
        return keys.get(match.preferred, "-") if match.preferred else "-"

    before = {name: [suggest(f"{name} {t}") for t in titles[name]] for name in args.brands}
    patched = {
        key: replace(brand, kind=args.kind) if key in wanted else brand
        for key, brand in product_names._retail_brands().items()
    }
    product_names._retail_brands = lambda: patched
    for name in args.brands:
        after = [suggest(f"{name} {t}") for t in titles[name]]
        rows = zip(titles[name], before[name], after, strict=True)
        changed = [(title, old, new) for title, old, new in rows if old != new]
        print(f"## {name}: {len(titles[name])} titles, {len(changed)} changed")
        for title, old, new in changed:
            print(f"   {title[:50]:50} {old:>18} -> {new}")


if __name__ == "__main__":
    main()
