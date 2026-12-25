"""Derive the retail brand catalog (`retail_brands.tsv`) from store and OFF snapshots.

Run from the backend directory:
    uv run python scripts/build_retail_brands.py

Produces `src/speis/foods/retail_brands.tsv` with columns `brand`, `kind`, `food`, `category`:
- `non_food`: brands whose retail evidence is purely non-food (cosmetics, cleaning, household)
- `single_food`: brands whose products map with high purity to one Speis catalog food
- `store_brand`: supermarket/organic/dairy private labels spanning food aisles (including produce)
- `multi_food`: food manufacturer brands spanning multiple foods (product-noun matching only)
- `single_category`: brands whose products fall with high purity in one food category
- `brand_as_food`: distinct drink/sweets/snack brands that preserve their own brand identity
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from msgspec import structs

from speis.barcodes.rules import OffFood, match_categories
from speis.foods.catalog import CatalogCategory, load_catalog, match_category_tags
from speis.foods.product_names import is_non_food_title
from speis.foods.product_text import words

BACKEND = Path(__file__).resolve().parents[1]
FOODS = BACKEND / "src/speis/foods"
DEFAULT_BARCODES = BACKEND / "migrations/data/retail_barcodes_v1.csv.gz"
# Supplemental classifications from the original store snapshots, which are not distributed.
# Keep these separate from the generated table so a clean build needs no prior output.
STORE_SNAPSHOT = Path(__file__).with_name("store_brands.tsv")
DEFAULT_OUTPUT = FOODS / "retail_brands.tsv"

NONFOOD_AISLES = frozenset(
    {
        "Drogerie & Kosmetik",
        "Küche & Haushalt",
        "Haus & Freizeit",
        "Babybedarf",
    }
)
FOOD_AISLES = frozenset(
    {
        "Getränke & Genussmittel",
        "Süßes & Salziges",
        "Brot, Cerealien & Aufstriche",
        "Käse, Eier & Molkerei",
        "Fertiggerichte & Konserven",
        "Öle, Soßen & Gewürze",
        "Fleisch & Fisch",
        "Kochen & Backen",
        "Tiefkühlkost",
        "Kaffee, Tee & Kakao",
        "Obst & Gemüse",
    }
)
NONFOOD_OFF_CATS = frozenset(
    {
        "en:non-food-products",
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

# Common German/English generic words that must never be auto-learned as single-word brands.
GENERIC_STOP = frozenset(
    words("""
        bio organic fresh frisch classic klassik original gold silber premium select selection
        kinder baby mini maxi mega super extra plus pro fit light leicht zero free pure pur real
        true top best beste good gut fine fein feine natur natural nature land hof bauer bauern
        heimat regional echt echte prima stark wild blau rot gruen weiss schwarz hell dunkel suess
        sauer kalt warm klein gross jung alt king queen star sun moon ice hot mix box pack set duo
        trio solo one two three der die das ein eine mein meine unser unsere vom von mit ohne fuer
        aus und genuss deluxe gourmet tradition spezial special edition limited meister haus kueche
        markt welt leben kraft aktiv vital balance joy happy love life day today every all new neu
        alte neue sake andreas fries burger grill bbq asia italia bella la le el san st dr mr ms no
        nr de it fr en eu protein vegan veggie plant green smart simply just eat food snack snacks
        drink drinks sweet sweets candy choco schoko alpen berg see tal wald wiese garten feld sonne
        nord sued ost west deutsch deutsche deutscher deutsches bayerisch allgaeuer tiroler
        schweizer franzoesisch italienisch griechisch tuerkisch back baeckerei backstube metzgerei
        molkerei kaeserei brauerei kelterei roesterei manufaktur muehle gutshof landgut kloster
        schloss max afrika europa asien amerika hausmarke marke eigenmarke speise kochen backen
        danke disney playmobil tonies dc marvel peppa reine delikatess thueringer negroni
    """)
)

LEGAL_RE = re.compile(
    r"\b(?:gmbh|b\.?v\.?|kg|ag|co\.|ohg|ug|ltd|inc|s\.?a\.?r?\.?l?\.?|s\.?p\.?a\.?)\b",
    re.IGNORECASE,
)

# Supermarket, organic, and dairy labels spanning food aisles (including produce).
STORE_BRANDS = (
    # REWE Group (REWE, Penny, Nahkauf)
    "REWE",
    "REWE Bio",
    "REWE Beste Wahl",
    "REWE Feine Welt",
    "REWE Regional",
    "REWE to go",
    "ja!",
    "Wilhelm Brandenburg",
    "Penny",
    "Naturgut",
    "San Fabio",
    "Food for Future",
    "Butcher's",
    # BILLA Austria (https://www.billa.at/sortiment-und-eigenmarken/eigenmarken)
    "BILLA",
    "BILLA Bio",
    "BILLA Free",
    "BILLA Genusswelt",
    "BILLA immer gut",
    "BILLA Simply Good",
    "clever",
    "Da komm ich her!",
    "Ja! Natürlich",
    "Omis Schmankerl",
    "Omis Schmankerl von BILLA",
    "Simply Good",
    "Vegavita",
    "Wunderlinge",
    # SPAR Austria (https://www.spar.at/eigenmarken). The meat labels Tann and maxi.Fleisch and
    # BILLA's Hofstädter are multi_food in store_brands.tsv: as store_brand, a flavour became the
    # food ("Chili Käsekrainer" was chili).
    "SPAR",
    "SPAR Natur*pur",
    "SPAR Premium",
    "S-Budget",
    # Schwarz Group (Lidl, Kaufland). Lidl's labels carry its GS1 prefix 4056489; most of them
    # sell one theme (Kania spices, Lord Nelson tea), so only those spanning aisles go here.
    "Lidl",
    "Bio Organic",
    "BioOrganic",
    "Metzgerfrisch",
    "Milbona",
    "Chef select",
    "Freshona",
    "Crownfield",
    "Solevita",
    "Dulano",
    "Pikok",
    "Landjunker",
    "Ocean Sea",
    "Vemondo",
    "Combino",
    "Italiamo",
    "Deluxe",
    "Kaufland",
    "K-Classic",
    "K-Bio",
    "K-Bio Organic",
    "K-Favourites",
    "K-Take it Veggie",
    "K-Purland",
    "K-to go",
    # ALDI Nord & Süd
    "Aldi",
    "ALDI Nord",
    "ALDI Süd",
    "Gut Bio",
    "Milsani",
    "Gut Drei Eichen",
    "Mühlenhof",
    "Goldähren",
    "Golden Seafood",
    "King's Crown",
    "Cucina",
    "Cucina Nobile",
    "My Vay",
    "Gourmet Finest Cuisine",
    "Nur Nur Natur",
    # EDEKA Group (EDEKA, Netto Marken-Discount, Marktkauf)
    "Edeka",
    "Edeka Bio",
    "Edeka Herzstücke",
    "Edeka Genussmomente",
    "Gut & Günstig",
    "G&G",
    "Netto",
    "Netto MD",
    "BioBio",
    "Gutes Land",
    "Kornmühle",
    # Netto's fruit and vegetables, also on its GS1 prefix 4316268:
    # https://www.lebensmittelzeitung.net/handel/nachrichten/Neue-Eigenmarke-Netto-launcht-Markttag-131298
    "Markttag",
    "Markt Tag",
    # Organic, regional & drugstore food labels
    "Alnatura",
    "dmBio",
    "Dennree",
    "Demeter",
    "Bioland",
    "Naturland",
    "Tegut",
    "Jeden Tag",
    "Küstengold",
    "Globus",
    # Major German dairy & produce brands
    "Berchtesgadener Land",
    "Weihenstephan",
    "Landliebe",
    "Bärenmarke",
    "Arla",
    "Kerrygold",
    "Andechser Natur",
    "Schwarzwaldmilch",
    "Söbbeke",
    "Bergader",
    "Chiquita",
    "SanLucar",
    "Dole",
    "Fyffes",
    "Zespri",
)

# Major German drugstore/discounter non-food private labels.
EXTRA_NONFOOD_BRANDS = (
    "Vivess",
    "Balea",
    "Denkmit",
    "Profissimo",
    "Sundance",
    "ebelin",
    "Dentalux",
    "W5",
    "Formil",
    "Floralys",
    "Lacura",
    "Ombia",
    "Tandil",
    "Kokett",
    "Domol",
    "Rival de Loop",
    "Alterra",
    "Elkos",
    "Todaydent",
    "CD",
    "Fa",
    "L'Oréal",
    "L'Oreal",
    "Sebamed",
    "Penaten",
    "Bübchen",
    "LEGO",
    "Raid",
)


CATEGORY_BRAND_KINDS: dict[str, str] = {
    "drinks": "brand_as_food",
    "sweets": "brand_as_food",
    "snacks": "brand_as_food",
    "spices": "single_category",
    "coffee_tea": "single_category",
    "plant_protein": "single_category",
    "nuts_dried_fruit": "single_category",
    "fresh_herbs": "single_category",
    "alcohol": "single_category",
    "canned": "single_category",
    "spreads": "single_category",
    "sauces": "single_category",
    "cold_cuts": "single_category",
}

# The tags of the `sweets` category that say crisps and crackers, which are a kind of their own.
SNACK_TAGS = frozenset({"en:salty-snacks", "en:snacks", "en:crackers"})

type BrandRow = tuple[str, str, str, str]


@dataclass
class Evidence:
    name: str
    barcodes: int = 0
    categorized: int = 0
    non_food: int = 0
    foods: Counter[str] = field(default_factory=Counter)
    categories: Counter[str] = field(default_factory=Counter)
    aisles: set[str] = field(default_factory=set)
    titles: list[str] = field(default_factory=list)

    def classify(self) -> BrandRow | None:
        matched = self.foods.total()
        cat_matched = self.categories.total()
        food_aisle = bool(self.aisles & FOOD_AISLES)
        non_food_aisle = bool(self.aisles & NONFOOD_AISLES)

        if not food_aisle and "Tierbedarf" not in self.aisles and cat_matched <= 1:
            # General merchandise alone could just be a licensed character.
            strong = self.aisles & {"Drogerie & Kosmetik", "Küche & Haushalt"}
            titles = sum(map(is_non_food_title, self.titles))
            if non_food_aisle and (strong or titles):
                return self.name, "non_food", "", ""
            mostly_titles = len(self.titles) >= 2 and titles / len(self.titles) >= 0.7
            mostly_barcodes = self.barcodes >= 2 and self.non_food / self.barcodes >= 0.6
            if not matched and (mostly_titles or mostly_barcodes):
                return self.name, "non_food", "", ""

        if not food_aisle and (non_food_aisle or cat_matched < 3):
            return None
        if matched >= 3 and (not non_food_aisle or matched >= 10):
            # Untagged regional products do not count against category coverage.
            food, count = self.foods.most_common(1)[0]
            minimum = 3 if matched == 3 and self.categorized <= 4 else 4
            if food in {"veggie_spread", "ready_meal"}:
                minimum = 8
            if count >= minimum and count / matched >= 0.88 and matched / self.categorized >= 0.45:
                return self.name, "single_food", food, ""
        if cat_matched >= 3 and (not non_food_aisle or cat_matched >= 10):
            category, count = self.categories.most_common(1)[0]
            minimum = 3 if cat_matched == 3 and self.categorized <= 4 else 4
            if (
                category in CATEGORY_BRAND_KINDS
                and count >= minimum
                and count / cat_matched >= 0.88
                and cat_matched / self.categorized >= 0.45
            ):
                return self.name, CATEGORY_BRAND_KINDS[category], "", category
        return self.name, "multi_food", "", ""


def brand_key(name: str) -> tuple[str, ...]:
    if "(" in name or ")" in name or LEGAL_RE.search(name):
        return ()
    key = words(name)
    return key if len(key) <= 4 else ()


def by_kind(category: CatalogCategory) -> list[CatalogCategory]:
    """The category once for each kind that its tags tell apart."""
    snacks = [tag for tag in category.off_categories if tag in SNACK_TAGS]
    if not snacks:
        return [category]
    others = [tag for tag in category.off_categories if tag not in SNACK_TAGS]
    return [
        structs.replace(category, off_categories=others),
        structs.replace(category, key="snacks", off_categories=snacks),
    ]


def build_brand_table(
    barcodes_path: Path,
    rewe_path: Path | None,
    title_paths: list[Path],
) -> list[BrandRow]:
    catalog = load_catalog()
    foods = catalog.foods
    by_id = {food.id: food.key for food in foods}
    kind_by_id = {food.id: food.kind for food in foods}
    # Evidence counts by kind, so that a maker of crisps and sweets stays a maker of several foods.
    category_of: dict[str, str] = {}
    for food in foods:
        if food.kind in CATEGORY_BRAND_KINDS and (
            category_of.setdefault(food.kind, food.category) != food.category
        ):
            raise ValueError(f"kind {food.kind!r} of a category brand is in several categories")
    tagged = [kind for category in catalog.categories for kind in by_kind(category)]
    off_foods = [OffFood(f.id, f.off_categories, f.off_name_words) for f in foods]
    food_names = {words(n) for f in foods for n in (f.name.de, f.name.en, *f.aliases)}
    brands: dict[tuple[str, ...], Evidence] = {}

    with gzip.open(barcodes_path, "rt", encoding="utf-8") as file:
        for code, name, de, en, brand, _qty, cats_json in csv.reader(file):
            if not code or not brand:
                continue
            tags = json.loads(cats_json)
            title = " ".join(filter(None, (name, de, en)))
            non_food = not NONFOOD_OFF_CATS.isdisjoint(tags) or is_non_food_title(title)
            matches = [] if non_food else match_categories(tags, de or name, off_foods)
            cat = (
                None
                if non_food
                else (kind_by_id[matches[0]] if matches else match_category_tags(tags, tagged))
            )
            for raw in brand.split(","):
                label = raw.strip()
                if not (key := brand_key(label)):
                    continue
                evidence = brands.setdefault(key, Evidence(label))
                evidence.barcodes += 1
                if tags:
                    evidence.categorized += 1
                if non_food:
                    evidence.non_food += 1
                else:
                    if matches:
                        evidence.foods[by_id[matches[0]]] += 1
                    if cat is not None:
                        evidence.categories[cat] += 1

    observed = set()
    if rewe_path:
        for name, info in json.loads(rewe_path.read_text(encoding="utf-8"))["brands"].items():
            if not (key := brand_key(name)):
                continue
            observed.add(key)
            evidence = brands.setdefault(key, Evidence(name))
            evidence.name = name
            evidence.aisles.update(info.get("regional_aisles", []))
            for source in ("regional", "shop", "flyer"):
                evidence.titles.extend(info.get(source, []))

    for path in title_paths:
        for name, titles in json.loads(path.read_text(encoding="utf-8")).items():
            if key := brand_key(name):
                observed.add(key)
                brands.setdefault(key, Evidence(name)).titles.extend(titles)

    entries: dict[tuple[str, ...], BrandRow] = {
        words(name): (name, "store_brand", "", "") for name in STORE_BRANDS
    }
    for name in EXTRA_NONFOOD_BRANDS:
        entries.setdefault(words(name), (name, "non_food", "", ""))

    store_roots = {"aldi", "billa", "lidl", "rewe", "edeka", "penny", "netto", "kaufland", "globus"}
    for key, evidence in brands.items():
        if key in entries or key in food_names or not store_roots.isdisjoint(key):
            continue
        if len(key) == 1 and (len(key[0]) < 3 or key[0] in GENERIC_STOP):
            continue
        if row := evidence.classify():
            name, brand_kind, food, kind = row
            entries[key] = (name, brand_kind, food, category_of.get(kind, kind))

    # Fresh store observations take precedence over the archived classifications.
    with STORE_SNAPSHOT.open(encoding="utf-8") as file:
        for archived in csv.DictReader(file, delimiter="\t"):
            key = words(archived["brand"])
            if key not in observed and key not in food_names:
                entries[key] = (
                    archived["brand"],
                    archived["kind"],
                    archived["food"],
                    archived.get("category", ""),
                )

    return sorted(entries.values(), key=lambda r: (r[1], r[0].casefold(), r[0]))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--barcodes", type=Path, default=DEFAULT_BARCODES)
    parser.add_argument("--rewe", type=Path, default=None)
    # A store's product titles by brand, `{"Milbona": ["Joghurt mild", ...]}`, such as a
    # Kaufland or Lidl snapshot. Repeat for several stores.
    parser.add_argument("--titles", type=Path, action="append", default=[])
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--report-dir", type=Path, default=BACKEND / "data/product-review/brands")
    args = parser.parse_args()

    rows = build_brand_table(args.barcodes, args.rewe, args.titles)
    with args.output.open("w", encoding="utf-8", newline="") as file:
        writer = csv.writer(file, delimiter="\t", lineterminator="\n")
        writer.writerow(("brand", "kind", "food", "category"))
        writer.writerows(rows)

    counts = Counter(kind for _, kind, _, _ in rows)
    print(f"Wrote {len(rows)} brands to {args.output}: {dict(sorted(counts.items()))}")

    if args.titles or args.rewe:
        print(f"Auditing with the active brand table at {DEFAULT_OUTPUT}", flush=True)
        sources = [(path.stem.lower(), path) for path in args.titles]
        if args.rewe:
            sources.append(("rewe", args.rewe))
        command = [
            sys.executable,
            "-m",
            "scripts.catalog_gaps",
            "--barcodes",
            str(args.barcodes.resolve()),
            "--output",
            str(args.report_dir.resolve()),
        ]
        for store, path in sources:
            command.extend(["--titles", f"{store}={path.resolve()}"])
        subprocess.run(command, cwd=BACKEND, check=True)


if __name__ == "__main__":
    main()
