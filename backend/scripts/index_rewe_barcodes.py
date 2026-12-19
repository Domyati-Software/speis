"""Read the EAN fields of the regional exports referenced by the REWE product index."""

import argparse
import csv
import gzip
import io
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

import httpx

from speis.barcodes.rules import is_valid_barcode

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-dir", type=Path)
    args = parser.parse_args()
    sources = json.loads((ROOT / "src/speis/foods/rewe_products.json").read_text())[
        "regional_exports"
    ]
    products = {}
    with httpx.Client(timeout=60, follow_redirects=True) as client:
        for url in sources:
            if args.archive_dir:
                source = (args.archive_dir / url.rsplit("/", 1)[1]).read_text(encoding="utf-8-sig")
            else:
                source = client.get(url).raise_for_status().content.decode("utf-8-sig")
            for row in csv.DictReader(io.StringIO(source)):
                code = row["ean"].strip()
                title = " ".join(row["name"].split())
                if not title or not code.strip("0") or not is_valid_barcode(code):
                    continue
                brand = row["brand"].strip()
                if brand in {"None", "NA"}:
                    brand = ""
                # Preserve multiple observed names for the same GTIN and one dated source per name.
                products[code, title, brand] = url
    path = ROOT / "data/german-retail/rewe_barcodes.jsonl.gz"
    with (
        NamedTemporaryFile(dir=path.parent, delete=False) as tmp,
        gzip.GzipFile(filename="", fileobj=tmp, mode="wb", mtime=0) as compressed,
    ):
        for (code, title, brand), url in sorted(products.items()):
            data = {"barcode": code, "name": title, "brand": brand, "source": url}
            compressed.write((json.dumps(data, ensure_ascii=False) + "\n").encode())
    temp = Path(tmp.name)
    temp.chmod(0o644)
    temp.replace(path)
    print(len(products), "observations")


if __name__ == "__main__":
    main()
