import csv
import gzip
import subprocess
import sys
from pathlib import Path

from scripts.learn_products import review, shortened
from scripts.product_sources import Listing
from speis.barcodes.off import OffProduct


def test_shortening_keeps_the_till_width_and_word_boundaries() -> None:
    assert shortened("K-Classic Haferflocken") == "K-CLASS. HAFER."
    assert shortened("GUT UND FEIN BIO BUTTER") == "GUT UND FEIN BIO B"


def test_replay_flags_collisions_and_keeps_stores_separate(tmp_path: Path) -> None:
    barcodes = tmp_path / "products.csv.gz"
    with gzip.open(barcodes, "wt") as stream:
        csv.writer(stream).writerow(
            ["4006381333931", "Haferflocken", "", "", "", "", '["en:milks"]']
        )
    first, second = tmp_path / "kaufland.json", tmp_path / "rewe.json"
    first.write_text('{"TEST": ["GUT UND FEIN BIO APFEL", "GUT UND FEIN BIO BUTTER"]}')
    second.write_text('{"TEST": ["GUT UND FEIN BIO MILCH"]}')
    output = tmp_path / "reports"
    lines = tmp_path / "labels.tsv"
    lines.write_text("store\tprinted\nkaufland\tTEST GUT\n")
    command = [
        sys.executable,
        "-m",
        "scripts.learn_products",
        "--output",
        str(output),
        "--barcodes",
        str(barcodes),
        "--titles",
        f"kaufland={first}",
        "--titles",
        f"rewe={second}",
        "--lines",
        str(lines),
    ]
    subprocess.run(command, check=True)
    with (output / "shortened.tsv").open() as stream:
        rows = list(csv.DictReader(stream, delimiter="\t"))
    barcode, collision, single = rows
    assert barcode["full_matches"] == "oats"
    assert collision["store"] == "kaufland"
    assert collision["result"] == "collision"
    assert collision["full_matches"] == "apples|butter"
    assert single["store"] == "rewe"
    assert single["full_matches"] == "milk"
    assert single["result"] == "lost"
    assert "TEST GUT" in (output / "receipt_candidates.tsv").read_text()
    assert (output / "unmapped_tags.tsv").is_file()

    saved = {path.name: path.read_bytes() for path in output.iterdir()}
    lines.write_text("store\tprinted\texpected\nkaufland\tTEST GUT\tbad_key\n")
    second.write_text('{"TEST": ["GUT UND FEIN BIO APFEL"]}')
    invalid = subprocess.run(command, capture_output=True, text=True)
    assert invalid.returncode != 0
    assert "Unknown food label" in invalid.stderr
    assert {path.name: path.read_bytes() for path in output.iterdir()} == saved


def test_brand_rebuild_with_fresh_titles_reports_gaps(tmp_path: Path) -> None:
    snapshot = tmp_path / "products.csv.gz"
    with gzip.open(snapshot, "wt") as stream:
        csv.writer(stream).writerow(["4006381333931", "Zimt", "", "", "", "", "[]"])
    titles = tmp_path / "kaufland.json"
    titles.write_text('{"K-Classic": ["Chicken Nuggets", "Haferflocken"]}')
    reports = tmp_path / "reports"
    subprocess.run(
        [
            sys.executable,
            "scripts/build_retail_brands.py",
            "--titles",
            str(titles),
            "--output",
            str(tmp_path / "brands.tsv"),
            "--report-dir",
            str(reports),
            "--barcodes",
            str(snapshot),
        ],
        check=True,
    )
    with (reports / "summary.tsv").open() as stream:
        rows = {r["source"]: r for r in csv.DictReader(stream, delimiter="\t")}
    assert rows["kaufland"]["rule"] == "2"
    assert rows["barcodes"]["food"] == "1"


def test_one_pass_feeds_all_reports(tmp_path: Path) -> None:
    lines = tmp_path / "lines.tsv"
    lines.write_text("store\tprinted\texpected\nkaufland\tKLC CHICK. NUGG.\tchicken_nuggets\n")
    item = Listing("kaufland", "", OffProduct(product_name="K-Classic Chicken Nuggets"))
    review(iter([item]), tmp_path, lines)
    assert "K-Classic Chicken Nuggets" in (tmp_path / "products.tsv").read_text()
    assert "K-Classic Chicken Nuggets" in (tmp_path / "shortened.tsv").read_text()
    assert "K-Classic Chicken Nuggets" in (tmp_path / "receipt_candidates.tsv").read_text()
