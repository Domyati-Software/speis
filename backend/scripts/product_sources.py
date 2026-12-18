"""Read the same retail snapshots for catalog review and receipt matching experiments."""

import argparse
import csv
import gzip
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import NamedTuple
from uuid import UUID

import msgspec

from speis.barcodes.off import OffProduct
from speis.barcodes.rules import is_valid_barcode
from speis.foods.catalog import load_catalog
from speis.foods.product_text import words

DEFAULT_BARCODES = Path(__file__).parents[1] / "migrations/data/retail_barcodes_v1.csv.gz"


def iter_barcodes(path: Path) -> Iterator[tuple[str, OffProduct]]:
    seen: set[str] = set()
    with gzip.open(path, "rt", encoding="utf-8", newline="") as stream:
        for code, name, de, en, brand, quantity, tags in csv.reader(stream):
            if code in seen or not is_valid_barcode(code):
                raise ValueError(f"{path}: invalid or repeated barcode {code!r}")
            seen.add(code)
            yield (
                code,
                OffProduct(
                    name or None,
                    de or None,
                    en or None,
                    brand or None,
                    quantity or None,
                    msgspec.json.decode(tags, type=list[str]),
                ),
            )
    if not seen:
        raise ValueError(f"{path}: empty barcode snapshot")


def title_source(value: str) -> tuple[str, Path]:
    store, _, path = value.partition("=")
    if not store.strip() or not path:
        raise argparse.ArgumentTypeError("expected STORE=PATH")
    return store.strip().lower(), Path(path)


class _TitleRow(msgspec.Struct):
    title: str
    brand: str | None = None


class _ReweTitles(msgspec.Struct):
    regional: tuple[str, ...] = ()
    shop: tuple[str, ...] = ()
    flyer: tuple[str, ...] = ()


def _title_rows(store: str, path: Path) -> Iterator[tuple[str, str]]:
    if path.suffix == ".jsonl":
        with path.open("rb") as stream:
            for line in stream:
                row = msgspec.json.decode(line, type=_TitleRow)
                yield row.brand or "", row.title
        return

    data = msgspec.json.decode(path.read_bytes(), type=dict)
    if store == "rewe" and isinstance(data.get("brands"), dict):
        for brand, info in msgspec.convert(data["brands"], dict[str, _ReweTitles]).items():
            for title in (*info.regional, *info.shop, *info.flyer):
                yield brand, title
        return

    for brand, titles in msgspec.convert(data, dict[str, list[str]]).items():
        for title in titles:
            # Wolt groups its unbranded snapshot by aisle.
            yield "" if store == "wolt" else brand, title


def iter_titles(store: str, path: Path) -> Iterator[tuple[str, str]]:
    """German snapshots group titles by brand, Austrian sources have one listing per line."""
    found = False
    for brand, title in _title_rows(store, path):
        if title.strip():
            found = True
            yield brand, title
    if not found:
        raise ValueError(f"{path}: empty title snapshot")


def full_title(brand: str, title: str) -> str:
    prefix = words(brand)
    if words(title)[: len(prefix)] != prefix:
        title = f"{brand} {title}"
    return " ".join(title.split())


def distinct_titles(titles: Sequence[tuple[str, Path]]) -> Iterator[tuple[str, str, str]]:
    seen = set()
    for store, path in sorted(titles):
        for brand, title in iter_titles(store, path):
            name = full_title(brand, title)
            key = store, name.casefold()
            if key in seen:
                continue
            seen.add(key)
            yield store, brand, name


@cache
def food_keys() -> dict[UUID, str]:
    return {food.id: food.key for food in load_catalog().foods}


class Listing(NamedTuple):
    store: str
    code: str
    product: OffProduct


def listings(barcodes: Path, titles: Sequence[tuple[str, Path]]) -> Iterator[Listing]:
    for code, product in iter_barcodes(barcodes):
        yield Listing("", code, product)
    for store, brand, title in distinct_titles(titles):
        yield Listing(store, "", OffProduct(product_name=title, brands=brand))


def review_parser(description: str | None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--barcodes", type=Path, default=DEFAULT_BARCODES)
    parser.add_argument(
        "--titles", type=title_source, action="append", default=[], metavar="STORE=PATH"
    )
    parser.add_argument(
        "--output", type=Path, required=True, help="directory for local TSV reports"
    )
    return parser


@contextmanager
def staged_reports(output: Path) -> Iterator[Path]:
    """Leave previous reports intact if generating any report fails."""
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as directory:
        staging = Path(directory)
        yield staging
        for path in staging.iterdir():
            path.replace(output / path.name)


def write_tsv(path: Path, header: str, rows: Iterable[Sequence[object]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(header.split())
        writer.writerows(rows)
