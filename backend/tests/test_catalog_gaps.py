import csv
import gzip
from pathlib import Path

import pytest

from scripts.catalog_gaps import predict, write_gaps
from scripts.product_sources import distinct_titles, iter_barcodes, listings, title_source


def report(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream, delimiter="\t"))


def test_local_conflicts_unmapped_tags_and_direct_receipt_misses(tmp_path: Path) -> None:
    snapshot = tmp_path / "products.csv.gz"
    with gzip.open(snapshot, "wt", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(("4006381333931", "Zimt", "", "", "", "", '["en:milks","de:sample"]'))
        writer.writerow(("96385074", "Zimt", "", "", "", "", "[]"))
        writer.writerow(("0012345000065", "Zimt", "Bio Zyxwürfel 200g", "", "", "", "[]"))
        writer.writerow(("036000291452", "Toilettenpapier", "", "", "", "", '["en:skip"]'))
    offers = tmp_path / "kaufland.json"
    offers.write_text('{"ACME":["Acme Zyxwuerfel 1kg", "Zimt", "Toilettenpapier"]}')
    listing = tmp_path / "spar.jsonl"
    listing.write_text('{"brand":null,"title":"ZYXWÜRFEL"}\n')
    sources = [("kaufland", offers), ("spar", listing), ("kaufland", offers)]
    output = tmp_path / "review"
    output.mkdir()

    write_gaps([predict(item) for item in listings(snapshot, sources)], output)

    assert report(output / "conflicts.tsv") == [
        dict(
            title_hint="cinnamon",
            first="milk",
            count="1",
            example_code="4006381333931",
            examples="Zimt",
        )
    ]
    assert report(output / "unmapped_tags.tsv") == [
        dict(
            tag="de:sample",
            barcodes="1",
            last_tag="1",
            missing="0",
            conflicts="1",
            common_results="milk (1)",
            examples="Zimt",
        )
    ]
    assert report(output / "unresolved_names.tsv") == [
        dict(
            name="zyxwuerfel",
            total="3",
            missing="3",
            barcodes_without_food="1",
            titles_without_rule="2",
            store_count="2",
            stores="kaufland,spar",
            examples="Bio Zyxwürfel 200g | Acme Zyxwuerfel 1kg | ZYXWÜRFEL",
        )
    ]
    summary = {row["source"]: row for row in report(output / "summary.tsv")}
    assert summary["kaufland"]["rule"] == "1"
    assert summary["kaufland"]["screened"] == "1"
    assert summary["barcodes"]["live_lookup"] == "1"
    products = report(output / "products.tsv")
    assert len(products) == 8
    assert products[0]["code"] == "0012345000065"

    before = {p.name: p.read_bytes() for p in output.iterdir()}
    write_gaps([predict(item) for item in listings(snapshot, sources[::-1])], output)
    assert {p.name: p.read_bytes() for p in output.iterdir()} == before


def test_retailer_exports_keep_brands_and_ignore_aisles(tmp_path: Path) -> None:
    rewe = tmp_path / "rewe.json"
    rewe.write_text(
        '{"brands":{"Müller":{"regional":["MÜLLER Milch"],"shop":["Milch"],'
        '"flyer":["Joghurt"],"regional_aisles":["Kühlung"]}}}'
    )
    wolt = tmp_path / "wolt_titles_unbranded.json"
    wolt.write_text('{"Desserts / Schokolade":["Zimt"]}')
    assert list(distinct_titles([title_source(f"REWE={rewe}"), ("wolt", wolt)])) == [
        ("rewe", "Müller", "MÜLLER Milch"),
        ("rewe", "Müller", "Müller Joghurt"),
        ("wolt", "", "Zimt"),
    ]


@pytest.mark.parametrize("codes", [[], ["123"], ["96385074", "96385074"]])
def test_bad_barcodes_never_report_success(tmp_path: Path, codes: list[str]) -> None:
    snapshot = tmp_path / "products.csv.gz"
    with gzip.open(snapshot, "wt") as stream:
        for code in codes:
            csv.writer(stream).writerow((code, "name", "", "", "", "", "[]"))
    with pytest.raises(ValueError):
        list(iter_barcodes(snapshot))
