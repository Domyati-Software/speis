# /// script
# requires-python = ">=3.13"
# dependencies = ["duckdb>=1.3"]
# ///
"""Build the German-store barcode catalogue from the pinned Open Food Facts export.

Run with uv run --script. An optional positional filename uses a local copy of food.parquet.
"""

import argparse
import gzip
import json
import re
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

import duckdb  # pyright: ignore[reportMissingImports]  # Installed by the inline script metadata.

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from speis.barcodes.rules import is_valid_barcode  # noqa: E402

DATA = ROOT / "data/german-retail"
REVISION = "c5354e98ec73b534b355d750728d0cdb5988c339"
EXPORT = f"https://huggingface.co/datasets/openfoodfacts/product-database/resolve/{REVISION}/food.parquet"
AMBIGUOUS = {
    "aldi": "ALDI (unspecified)",
    "netto": "Netto (unspecified)",
    "famila": "famila (unspecified)",
}


def record(row, aliases):
    code, names, brand, size, tags = row
    if not (code and code.strip("0") and is_valid_barcode(code)):
        return None
    normalized = {re.sub(r"[\s_]+", "-", tag.strip().casefold()) for tag in tags if tag}
    retailers = sorted({aliases[tag] for tag in normalized if tag in aliases})
    if not retailers:
        return None
    translations = {
        n["lang"]: n["text"].strip() for n in names or [] if n["text"] and n["text"].strip()
    }
    title = translations.get("de") or translations.get("main") or translations.get("en")
    if not title:
        return None
    item = {"barcode": code, "name": title, "stores": retailers}
    if brand:
        item["brand"] = brand
    if size:
        item["quantity"] = size
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("parquet", nargs="?", default=EXPORT)
    args = parser.parse_args()
    stores = json.loads((DATA / "stores.json").read_text())
    aliases = {tag: store["chain"] for store in stores for tag in store["off_store_tags"]}
    aliases.update(AMBIGUOUS)
    with duckdb.connect() as db:
        db.execute("SET threads=4")
        db.execute("SET memory_limit='1GB'")
        cursor = db.execute(
            """SELECT code, product_name, brands, quantity, stores_tags FROM read_parquet(?)
               WHERE list_contains(countries_tags, 'en:germany')
                 AND len(stores_tags) > 0 ORDER BY code""",
            [args.parquet],
        )
        with NamedTemporaryFile(dir=DATA, delete=False) as tmp:
            count = 0
            with gzip.GzipFile(filename="", fileobj=tmp, mode="wb", mtime=0) as compressed:
                while rows := cursor.fetchmany(2048):
                    for row in rows:
                        if item := record(row, aliases):
                            line = json.dumps(item, ensure_ascii=False, separators=(",", ":"))
                            compressed.write((line + "\n").encode())
                            count += 1
        if not count:
            Path(tmp.name).unlink()
            raise ValueError("No matching store-tagged barcodes")
        output = Path(tmp.name)
        output.chmod(0o644)
        output.replace(DATA / "open_food_facts.jsonl.gz")
        print(count, "named products with barcodes")


if __name__ == "__main__":
    main()
