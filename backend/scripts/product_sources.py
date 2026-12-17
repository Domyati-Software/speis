"""Read the same retail snapshots for catalog review and receipt matching experiments."""

import argparse
import csv
import gzip
from collections.abc import Iterable, Iterator, Sequence
from pathlib import Path

import msgspec

from speis.barcodes.off import OffProduct
from speis.barcodes.rules import is_valid_barcode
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


class _Listing(msgspec.Struct):
    title: str
    brand: str | None = None


class _ReweTitles(msgspec.Struct):
    regional: tuple[str, ...] = ()
    shop: tuple[str, ...] = ()
    flyer: tuple[str, ...] = ()


def _listings(store: str, path: Path) -> Iterator[tuple[str, str]]:
    if path.suffix == ".jsonl":
        with path.open("rb") as stream:
            for line in stream:
                row = msgspec.json.decode(line, type=_Listing)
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
    for brand, title in _listings(store, path):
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
    # Weekly offers and overlapping snapshots can repeat a product within one store.
    seen = set()
    for store, path in sorted(titles):
        for brand, title in iter_titles(store, path):
            name = full_title(brand, title)
            key = store, name.casefold()
            if key in seen:
                continue
            seen.add(key)
            yield store, brand, name


def write_tsv(path: Path, header: str, rows: Iterable[Sequence[object]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(header.split())
        writer.writerows(rows)
