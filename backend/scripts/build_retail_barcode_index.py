# /// script
# requires-python = ">=3.13"
# dependencies = ["duckdb>=1.3", "msgspec>=0.23.0", "pyyaml>=6.0.4"]
# ///
"""Build a PostgreSQL import file from the German retail snapshots.

Run with uv run --script. An optional filename uses a local copy of the pinned
Open Food Facts food.parquet to recover category tags and localized product names.
"""

import argparse
import csv
import gzip
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb  # pyright: ignore[reportMissingImports]  # Inline script dependency.
from index_german_store_barcodes import DATA, EXPORT

from speis.barcodes.rules import is_valid_barcode
from speis.foods.product_names import is_non_food_product

OUTPUT = DATA / "retail_barcodes.csv.gz"
NONFOOD_OFF_CATS = frozenset(
    {
        "en:cleaning-products",
        "en:household-products",
        "en:cosmetics",
        "en:personal-care",
        "en:hygiene",
        "en:beauty",
        "en:detergents",
        "en:soaps",
        "en:shampoos",
        "en:toothpastes",
        "en:skin-care",
        "en:hair-care",
        "en:paper-products",
        "en:candles",
    }
)


def rows(filename):
    path = DATA / filename
    if not path.exists():
        return
    with gzip.open(path, "rt", encoding="utf-8") as file:
        yield from map(json.loads, file)


def retail_products():
    products = {}
    # Use the most recently observed regional title when a code has multiple observations.
    for item in sorted(rows("rewe_barcodes.jsonl.gz"), key=lambda r: r["source"]):
        products[item["barcode"]] = item
    for item in rows("open_food_facts.jsonl.gz"):
        products[item["barcode"]] = item
    for item in rows("retailer_listings.jsonl.gz"):
        for code in item.get("barcodes", []):
            products.setdefault(code, item)
    reviewed = DATA / "reviewed_listings.json"
    if reviewed.exists():
        for item in json.loads(reviewed.read_text()):
            for code in item.get("barcodes", []):
                products.setdefault(code, item)
    for code, item in products.items():
        if not is_valid_barcode(code) or not item["name"].strip():
            raise ValueError(f"Invalid barcode or missing product title: {code}")
    return products


def build(parquet, output):
    products = retail_products()
    if not products:
        raise ValueError(f"No retail listings found in {DATA}")
    with duckdb.connect() as source:
        cursor = source.execute(
            """SELECT code, product_name, brands, quantity, categories_tags FROM read_parquet(?)
               WHERE code IN (SELECT unnest(?))""",
            [parquet, list(products)],
        )
        while batch := cursor.fetchmany(2048):
            for code, names, brand, quantity, tags in batch:
                local = products[code]
                translations = {
                    n["lang"]: n["text"].strip()
                    for n in names or []
                    if n["text"] and n["text"].strip()
                }
                default_name = translations.get("main") or local["name"]
                german_name = translations.get("de") or local["name"]
                products[code] = {
                    "name": default_name,
                    "de": german_name if german_name != default_name else None,
                    "en": translations.get("en"),
                    "brand": brand or local.get("brand"),
                    "quantity": quantity or local.get("quantity"),
                    "tags": tags or [],
                }
    with TemporaryDirectory(dir=output.parent) as temp:
        path = Path(temp) / output.name
        with (
            path.open("wb") as file,
            gzip.GzipFile(filename="", fileobj=file, mode="wb", mtime=0) as compressed,
            io.TextIOWrapper(compressed, encoding="utf-8", newline="") as stream,
        ):
            writer = csv.writer(stream, quoting=csv.QUOTE_NOTNULL)
            kept = 0
            for code, item in sorted(products.items()):
                tags = item.get("tags", [])
                full_name = item.get("de") or item["name"]
                is_pet = any("pet" in c or "cat-" in c or "dog-" in c for c in tags)
                if (bool(set(tags) & NONFOOD_OFF_CATS) and not is_pet) or is_non_food_product(
                    full_name, item.get("brand")
                ):
                    continue
                kept += 1
                writer.writerow(
                    (
                        code,
                        item["name"],
                        item.get("de"),
                        item.get("en"),
                        item.get("brand"),
                        item.get("quantity"),
                        json.dumps(tags, separators=(",", ":")),
                    )
                )
        path.replace(output)
    print(f"Indexed {kept:,} food barcodes in {output.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("parquet", default=EXPORT, nargs="?")
    build(parser.parse_args().parquet, OUTPUT)
