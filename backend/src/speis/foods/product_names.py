"""Catalog and brand evidence for printed product names, before fuzzy receipt search."""

from __future__ import annotations

import csv
import re
import unicodedata
from functools import cache
from itertools import pairwise
from pathlib import Path
from typing import Literal
from uuid import UUID

import msgspec

from speis.domain import Category, normalize_variant
from speis.foods.catalog import built_in_food_id, load_catalog

_UMLAUTS = str.maketrans(
    {
        "ä": "ae",
        "ö": "oe",
        "ü": "ue",
        "é": "e",
        "è": "e",
        "ê": "e",
        "á": "a",
        "à": "a",
        "â": "a",
        "í": "i",
        "ó": "o",
        "ô": "o",
        "ú": "u",
        "ñ": "n",
    }
)

BrandKind = Literal[
    "non_food",
    "single_food",
    "store_brand",
    "multi_food",
    "single_category",
    "brand_as_food",
]


def _fold(name: str) -> str:
    # The receipt printer may spell the same umlaut as either Ü or UE, and OFF data can use NFD.
    return unicodedata.normalize("NFC", name).casefold().translate(_UMLAUTS)


def words(name: str) -> tuple[str, ...]:
    return tuple(re.findall(r"[^\W_]+", _fold(name)))


def _clean_words(name: str) -> tuple[str, ...]:
    return words(_NOISE.sub(" ", name))


@cache
def _names() -> dict[tuple[str, ...], UUID | None]:
    index: dict[tuple[str, ...], UUID | None] = {}
    for food in load_catalog().foods:
        for name in (food.name.de, food.name.en, *food.aliases):
            key = words(name)
            if key:
                index[key] = food.id if index.get(key, food.id) == food.id else None
    return index


@cache
def _food_categories() -> dict[UUID, Category]:
    return {food.id: food.category for food in load_catalog().foods}


class Brand(msgspec.Struct, frozen=True, forbid_unknown_fields=True):
    aliases: list[str] = msgspec.field(default_factory=list)
    products: dict[str, list[str]] = msgspec.field(default_factory=dict)
    default: str | None = None
    category: Category | None = None
    brand_as_food: bool = False
    allow_fallback: bool = True


class BrandRule(msgspec.Struct, frozen=True):
    display_name: str
    products: dict[UUID, list[tuple[str, ...]]]
    default: UUID | None
    category: Category | None
    brand_as_food: bool
    allow_fallback: bool


class RetailBrand(msgspec.Struct, frozen=True):
    kind: BrandKind
    food_id: UUID | None = None
    category: Category | None = None
    display_name: str = ""


@cache
def _curated_brands() -> dict[tuple[str, ...], BrandRule]:
    data = msgspec.yaml.decode(
        Path(__file__).with_name("brands.yaml").read_bytes(), type=dict[str, Brand]
    )
    catalog = load_catalog()
    keys = {food.key for food in catalog.foods}
    category_keys = {category.key for category in catalog.categories}
    index: dict[tuple[str, ...], BrandRule] = {}
    for name, brand in data.items():
        targets = set(brand.products)
        if brand.default:
            targets.add(brand.default)
        if targets - keys:
            raise ValueError(f"Unknown food for {name}: {targets - keys}")
        if brand.category is not None and brand.category not in category_keys:
            raise ValueError(f"Unknown category for {name}: {brand.category}")
        if not targets and brand.category is None:
            raise ValueError(f"Brand {name} must specify products, default, or category")
        if brand.brand_as_food and brand.category is None:
            raise ValueError(f"brand_as_food brand {name} must specify category")
        rule = BrandRule(
            display_name=name,
            products={
                built_in_food_id(key): [words(label) for label in labels]
                for key, labels in brand.products.items()
            },
            default=built_in_food_id(brand.default) if brand.default else None,
            category=brand.category,
            brand_as_food=brand.brand_as_food,
            allow_fallback=brand.allow_fallback,
        )
        for alias in (name, *brand.aliases):
            tokens = words(alias)
            if not tokens or tokens in index:
                raise ValueError(f"Empty or duplicate brand name: {alias}")
            index[tokens] = rule
    return index


@cache
def _retail_brands() -> dict[tuple[str, ...], RetailBrand]:
    catalog = load_catalog()
    keys = {food.key for food in catalog.foods}
    category_keys = {category.key for category in catalog.categories}
    index: dict[tuple[str, ...], RetailBrand] = {}
    path = Path(__file__).with_name("retail_brands.tsv")
    with path.open(encoding="utf-8") as file:
        for row in csv.DictReader(file, delimiter="\t"):
            display_name = row["brand"].strip()
            tokens = words(display_name)
            if not tokens:
                continue
            kind = msgspec.convert(row["kind"], type=BrandKind)
            food_key = row["food"].strip()
            category_key = (row.get("category") or "").strip()
            food_id: UUID | None = None
            category: Category | None = None
            if kind == "single_food":
                if food_key not in keys:
                    raise ValueError(f"Unknown food {food_key!r} for {display_name!r}")
                if category_key:
                    raise ValueError(f"Unexpected category {category_key!r} for {display_name!r}")
                food_id = built_in_food_id(food_key)
            elif kind in ("single_category", "brand_as_food"):
                if food_key:
                    raise ValueError(f"Unexpected food {food_key!r} for {display_name!r}")
                if category_key not in category_keys:
                    raise ValueError(f"Unknown category {category_key!r} for {display_name!r}")
                category = category_key
            elif food_key or category_key:
                raise ValueError(f"Unexpected target for {kind} brand {display_name!r}")
            index[tokens] = RetailBrand(
                kind=kind,
                food_id=food_id,
                category=category,
                display_name=display_name,
            )
    return index


@cache
def _max_brand_tokens() -> int:
    curated = max((len(k) for k in _curated_brands()), default=0)
    retail = max((len(k) for k in _retail_brands()), default=0)
    return max(curated, retail)


def _brand_prefix[B](
    tokens: tuple[str, ...], brands: dict[tuple[str, ...], B]
) -> tuple[B, tuple[str, ...]] | None:
    """The longest brand the name starts with, and the words after it."""
    for length in range(min(len(tokens), _max_brand_tokens()), 0, -1):
        if (brand := brands.get(tokens[:length])) is not None:
            return brand, tokens[length:]
    return None


def _raw_tokens(name: str) -> tuple[str, list[tuple[str, int]]]:
    cleaned = unicodedata.normalize("NFC", _NOISE.sub(" ", name))
    tokens = [(_fold(match.group(0)), match.start()) for match in re.finditer(r"[^\W_]+", cleaned)]
    return cleaned, tokens


def _brand_prefix_raw[B](
    name: str, brands: dict[tuple[str, ...], B]
) -> tuple[B, tuple[str, ...], str | None] | None:
    """Longest brand prefix along with folded remainder tokens and original-case remainder."""
    cleaned, raw = _raw_tokens(name)
    folded = tuple(token for token, _ in raw)
    for length in range(min(len(folded), _max_brand_tokens()), 0, -1):
        if (brand := brands.get(folded[:length])) is not None:
            rest_tokens = folded[length:]
            rest_name = (
                normalize_variant(cleaned[raw[length][1] :].strip(" -\u2013,·|/:."))
                if length < len(raw)
                else None
            )
            return brand, rest_tokens, rest_name
    return None


# Product-title words that reliably indicate a non-food item (cosmetics, cleaning, housewares).
# Matched against the folded title, so umlauts are spelled out.
_NONFOOD_TITLE = re.compile(
    r"(?:^|[\s,./()\-_>])(?:shampoo|duschgel|duschbad|badezusatz|schaumbad|zahnpasta|zahncreme|"
    r"zahncr\.?|zahnbuerste|mundspuelung|waschmittel|weichspueler|spuelmittel|geschirrspuel|"
    r"allzweckreiniger|badreiniger|glasreiniger|toilettenpapier|toipa|kuechentuecher|kuechenrolle|"
    r"taschentuecher|handseife|fluessigseife|kernseife|seife|handcreme|koerperlotion|bodylotion|"
    r"gesichtscreme|feuchtigkeitscreme|sonnencreme|sonnenmilch|lippenpflege|lippenbalsam|"
    r"deodorant|deospray|deoroller|parfuem|rasierer|rasierklingen|binden|tampons|slipeinlagen|"
    r"windeln|feuchttuecher|wattestaebchen|wattepads|katzenstreu|batterien?|knopfzellen?|"
    r"teelicht|duftkerze|stabkerze|stumpenkerze|tafelkerzen?|taschenlampe|streichhoelzer|"
    r"muellbeutel|biomuellbeutel|"
    r"gefrierbeutel|alufolie|backpapier|frischhaltefolie|bekleidung|socken|boxershorts|t-shirt|"
    r"hoodie|beanie|handschuhe|rucksack|teigschaber|kuechenwaage|kuechengeraete|"
    r"blumenerde|duenger|insektenspray|mueckenabwehr|nagellack|mascara|eyeliner|lippenstift|"
    r"haarspray|haargel|haarkur|conditioner|peeling|mizellen|desinfektions|putztuch|wischmopp|"
    r"entkalker|rohrreiniger|fleckentferner|wc-stein|wc-reiniger|wc-gel|wc-frisch|haaracce|"
    r"winter-access|alu\s+grillschal)(?:$|[\s,./()\-_])"
)

# Noise stripped before matching: pack sizes, weights, fat percentages, and pasta/article numbers.
_NOISE = re.compile(
    r"(?:(?:\d+\s*[x\u00d7]\s*)?\d+(?:[.,]\d+)?\s*(?:kg|mg|gr|g|ml|cl|ltr|l)\b"
    r"|\b\d+(?:[.,]\d+)?\s*%"
    r"|\bfett\s*i\.?\s*tr\.?"
    r"|\bmultipack\b"
    r"|\b\d+\s*\+\s*\d+\b"
    r"|\b\d+\s*er(?:\s*pack)?\b"
    r"|\b(?:no|nr)\.?\s*\d+\b)",
    re.IGNORECASE,
)

# Grocery qualifiers that surround a product noun without changing the food identity.
_QUALIFIERS = frozenset(
    words("""
        bio organic demeter bioland naturland frisch frischer frische frisches tk tiefgekuehlt
        tiefgekuehlte tiefgefroren classic klassik original natur naturell mild milde milder fein
        feine feiner zart zarte extra medium still stilles sprudel fettarm fettarme fettarmer light
        leicht leichte zero zuckerfrei vegan vegane veganer veganes vegetarisch vegetarische
        laktosefrei laktosefreie glutenfrei glutenfreie ungesuesst gesaeuert haltbar haltbare braun
        braune rot rote gruen gruene gelb gelbe weiss weisse schwarz schwarze klein gross jung
        mittelalt alt sanft sanfte der die das zum kochen backen braten mix pack beutel glas flasche
        packung stueck stk mini maxi xxl deutsch deutsche dt marken delikatess feinkost edelsuess
        scharf suess herzhaft herzhafte pikant geraeuchert
    """)
)


# Foods that frequently appear as flavours or scents on non-produce brands (chips, soda, cosmetics).
_FLAVOR_KEYS = """
    apples apricots avocado bananas basil bell_pepper black_pepper blackberries blueberries
    cherries chili chili_powder cinnamon cucumber curry_powder garlic garlic_powder ginger grapes
    honey honeydew_melon kiwi lemons limes mandarins mango mint nectarines onions oranges oregano
    paprika_powder parsley peaches pears pineapple plums raspberries salt strawberries tomatoes
    watermelon
"""
_FLAVORS = frozenset(built_in_food_id(key) for key in _FLAVOR_KEYS.split())


# Explicit 3-4 character German food head nouns safe for compound-ending matching.
_SHORT_COMPOUND_HEADS = frozenset(
    words("""
        oel tee brot mehl reis saft bier wein salz senf feta tofu mais eier keks limo cola sekt
    """)
)

_SPICE_MODIFIERS = frozenset(
    words("""
        gemahlen gerebelt ganz geschnitten granuliert getrocknet gewuerz gewuerzmischung
        gewuerzzubereitung ground whole dried seasoning
    """)
)

_SPICE_COMPOUND_SUFFIXES = ("gewuerz", "gewuerzmischung", "gewuerzzubereitung")

_SPICE_DISAMBIGUATION_KEYS: dict[tuple[str, ...], str] = {
    ("zwiebel",): "onion_powder",
    ("zwiebeln",): "onion_powder",
    ("knoblauch",): "garlic_powder",
    ("chili",): "chili_powder",
    ("paprika",): "paprika_powder",
    ("koriander",): "coriander_spice",
    ("pfeffer",): "black_pepper",
    ("zimt",): "cinnamon",
    ("nelken",): "cloves",
    ("safran",): "saffron",
    ("kurkuma",): "turmeric",
    ("muskat",): "nutmeg",
    ("kardamom",): "cardamom",
    ("kuemmel",): "caraway",
    ("kreuzkuemmel",): "cumin",
    ("piment",): "allspice",
    ("majoran",): "marjoram",
    ("thymian",): "thyme",
    ("rosmarin",): "rosemary",
    ("lorbeer",): "bay_leaves",
    ("salbei",): "sage",
    ("oregano",): "oregano",
    ("estragon",): "tarragon",
    ("anis",): "star_anise",
    ("sternanis",): "star_anise",
    ("vanille",): "vanilla_pod",
    ("garam", "masala"): "garam_masala",
    ("ras", "el", "hanout"): "ras_el_hanout",
    ("bohnenkraut",): "savory",
    ("wacholder",): "juniper_berries",
    ("curry",): "curry_powder",
    ("cayenne",): "cayenne_pepper",
    ("kraeutersalz",): "herb_salt",
}

# German adjectives inflect before a noun. Receipt printers often put the bare
# adjective after it: "Tomaten stueckig" for "stückige Tomaten".
_PREPARATIONS = {
    base + ending: base
    for base in ("stueckig", "geschaelt", "gehackt", "gerieben", "passiert")
    for ending in ("", "e", "en", "er", "es", "em")
}


def _phrase(first: str, second: str) -> tuple[str, str]:
    if first in _PREPARATIONS:
        return second, _PREPARATIONS[first]
    return first, _PREPARATIONS.get(second, second)


@cache
def _phrases() -> dict[tuple[str, ...], UUID | None]:
    phrases: dict[tuple[str, ...], UUID | None] = {}
    for tokens, food in _names().items():
        if len(tokens) == 2:
            key = _phrase(tokens[0], tokens[1])
            phrases[key] = food if phrases.get(key, food) == food else None
    return phrases


def _contains_subseq(haystack: tuple[str, ...], needle: tuple[str, ...]) -> bool:
    n = len(needle)
    return any(haystack[i : i + n] == needle for i in range(len(haystack) - n + 1))


def _compound_food(word: str, *, allow_flavors: bool) -> UUID | None:
    names = _names()
    # Try the longest catalog ending first (German compound head noun).
    for offset in range(3, len(word) - 2):
        tail = word[offset:]
        if len(tail) < 5 and tail not in _SHORT_COMPOUND_HEADS:
            continue
        food = names.get((tail,))
        if food is not None and (allow_flavors or food not in _FLAVORS):
            return food
    # Handle "<cheese>scheiben" compounds such as "GOUDASCHEIBEN".
    if word.endswith("scheiben") and len(word) > 10:
        stem = word[: -len("scheiben")]
        if (food := names.get((stem,))) is not None and (allow_flavors or food not in _FLAVORS):
            return food
    return None


def _resolve_spice_core(core: tuple[str, ...]) -> UUID | None:
    if not core:
        return None
    names = _names()
    food_cats = _food_categories()
    for candidate in (core, tuple(word for word in core if word not in _QUALIFIERS)):
        if not candidate:
            continue
        if (food := names.get(candidate)) is not None and food_cats.get(food) == "spices":
            return food
        if (key := _SPICE_DISAMBIGUATION_KEYS.get(candidate)) is not None:
            return built_in_food_id(key)
    return None


def _spice_from_tokens(tokens: tuple[str, ...]) -> tuple[UUID | None, bool]:
    """Match a spice phrase to an active spice food, or report an unmatched spice hint."""
    if any(word in _SPICE_MODIFIERS for word in tokens):
        core = tuple(word for word in tokens if word not in _SPICE_MODIFIERS)
        return _resolve_spice_core(core), True
    if len(tokens) == 1 and tokens[0].endswith(_SPICE_COMPOUND_SUFFIXES):
        return None, True
    return None, False


def _food_from_tokens(
    tokens: tuple[str, ...],
    *,
    allow_flavors: bool,
    category: Category | None = None,
) -> UUID | None:
    if not tokens:
        return None
    names = _names()
    food_cats = _food_categories()

    def acceptable(food: UUID | None) -> UUID | None:
        if food is None:
            return None
        if not allow_flavors and food in _FLAVORS:
            return None
        if category is not None and food_cats.get(food) != category:
            return None
        return food

    if (food := acceptable(names.get(tokens))) is not None:
        return food

    if category == "spices" and (spice := _resolve_spice_core(tokens)) is not None:
        return spice

    if allow_flavors:
        spice_food, is_spice = _spice_from_tokens(tokens)
        if is_spice:
            return acceptable(spice_food)

    # Preparation phrases ("TOMATEN STUECKIG", "BIO TOMATEN GESCHAELT", "KAESE GERIEBEN").
    phrase_matches = {
        food
        for first, second in pairwise(tokens)
        if (food := acceptable(_phrases().get(_phrase(first, second)))) is not None
    }
    if phrase_matches:
        return phrase_matches.pop() if len(phrase_matches) == 1 else None

    # Strip leading/trailing grocery qualifiers ("Bio", "Classic", "Medium", "Frischer", ...).
    stripped = tuple(word for word in tokens if word not in _QUALIFIERS)
    if stripped and stripped != tokens:
        if (food := acceptable(names.get(stripped))) is not None:
            return food
        if category == "spices" and (spice := _resolve_spice_core(stripped)) is not None:
            return spice
        if allow_flavors:
            spice_food, is_spice = _spice_from_tokens(stripped)
            if is_spice:
                return acceptable(spice_food)

    core = stripped or tokens
    if len(core) == 1:
        return acceptable(_compound_food(core[0], allow_flavors=allow_flavors))

    # Multi-word product title: check unambiguous 2-word catalog phrases first.
    bigram_matches = {
        food for a, b in pairwise(core) if (food := acceptable(names.get((a, b)))) is not None
    }
    if len(bigram_matches) == 1:
        return bigram_matches.pop()

    # Single-token / compound hits across the remaining words.
    hits = {
        food
        for word in core
        if (food := names.get((word,)) or _compound_food(word, allow_flavors=True))
    }
    # In a drinks range, the mango in "Smoothie Mango" is a flavour.
    if category is not None:
        hits = {food for food in hits if food_cats[food] == category}
    if len(hits) == 1:
        return acceptable(hits.pop())

    # In "Paprika-Salami" the final noun wins when all other hits are flavours.
    if hits:
        last = names.get((core[-1],)) or _compound_food(core[-1], allow_flavors=False)
        if last and last not in _FLAVORS and hits - _FLAVORS <= {last}:
            return acceptable(last)
    return None


def _leading_nonfood_brand(tokens: tuple[str, ...]) -> bool:
    retail = _brand_prefix(tokens, _retail_brands())
    if retail is None or retail[0].kind != "non_food":
        return False
    # A curated brand at least as long as the retail one wins.
    curated = _brand_prefix(tokens, _curated_brands())
    return curated is None or len(retail[1]) < len(curated[1])


def is_non_food_title(name: str) -> bool:
    """Title evidence independent of the brand table, also used to build that table."""
    return bool(_NONFOOD_TITLE.search(_fold(name)))


def is_non_food_product(name: str, brands: str | None = None) -> bool:
    """True when the title or brand identifies a non-food item (cosmetics, cleaning, housewares)."""
    if is_non_food_title(name):
        return True
    tokens = words(name)
    if tokens == ("kuechenhelfer",) or _leading_nonfood_brand(tokens):
        return True
    # Every brand we recognize must be a non-food brand.
    kinds: set[str] = set()
    for raw in (brands or "").split(","):
        brand = words(raw)
        if brand in _curated_brands():
            kinds.add("food")
        elif (retail := _retail_brands().get(brand)) is not None:
            kinds.add(retail.kind)
    return kinds == {"non_food"}


class ProductMatch(msgspec.Struct, frozen=True):
    preferred: UUID | None
    excluded: frozenset[UUID] = frozenset()
    suggested_category: Category | None = None
    suggested_name: str | None = None
    suggested_variant: str | None = None


def _match_single_category(
    category: Category,
    rest_tokens: tuple[str, ...],
    rest_name: str | None,
    display_name: str,
) -> ProductMatch:
    food = _food_from_tokens(rest_tokens, allow_flavors=True, category=category)
    if food is not None:
        return ProductMatch(food)
    return ProductMatch(
        None,
        _FLAVORS,
        suggested_category=category,
        suggested_name=rest_name or display_name,
    )


def _match_curated_brand(
    brand: BrandRule, rest_tokens: tuple[str, ...], rest_name: str | None
) -> tuple[ProductMatch, str]:
    exact = _names().get(rest_tokens)
    matches = {
        food
        for food, labels in brand.products.items()
        if food == exact or any(_contains_subseq(rest_tokens, label) for label in labels)
    }
    if len(matches) == 1:
        return ProductMatch(matches.pop()), "curated"
    if len(matches) > 1:
        return ProductMatch(None, _FLAVORS), "curated"
    if brand.brand_as_food:
        assert brand.category is not None
        return (
            ProductMatch(
                None,
                _FLAVORS,
                suggested_category=brand.category,
                suggested_name=brand.display_name,
                suggested_variant=rest_name,
            ),
            "brand_as_food",
        )
    if brand.default:
        return ProductMatch(brand.default), "curated"
    if not brand.allow_fallback:
        return ProductMatch(None, _FLAVORS), "curated"
    if brand.category is not None:
        return (
            _match_single_category(brand.category, rest_tokens, rest_name, brand.display_name),
            "single_category",
        )
    food = _food_from_tokens(rest_tokens, allow_flavors=False)
    return (ProductMatch(food) if food else ProductMatch(None, _FLAVORS)), "curated"


def _token_match(
    tokens: tuple[str, ...], raw_name: str | None, *, allow_flavors: bool
) -> ProductMatch:
    food = _food_from_tokens(tokens, allow_flavors=allow_flavors)
    if food is not None:
        return ProductMatch(food)
    if allow_flavors:
        spice_food, is_spice = _spice_from_tokens(tokens)
        if spice_food is not None:
            return ProductMatch(spice_food)
        if is_spice:
            return ProductMatch(
                None,
                _FLAVORS,
                suggested_category="spices",
                suggested_name=raw_name,
            )
    return ProductMatch(None)


def _brand_match_with_kind(name: str) -> tuple[ProductMatch, str] | None:
    """An unknown brand allows ordinary search. A known but ambiguous one excludes flavours."""
    if curated := _brand_prefix_raw(name, _curated_brands()):
        brand, rest_tokens, rest_name = curated
        return _match_curated_brand(brand, rest_tokens, rest_name)
    if retail := _brand_prefix_raw(name, _retail_brands()):
        brand, rest_tokens, rest_name = retail
        if brand.kind == "single_food":
            return ProductMatch(brand.food_id), "single_food"
        if brand.kind == "brand_as_food":
            assert brand.category is not None
            return (
                ProductMatch(
                    None,
                    _FLAVORS,
                    suggested_category=brand.category,
                    suggested_name=brand.display_name,
                    suggested_variant=rest_name,
                ),
                "brand_as_food",
            )
        if brand.kind == "single_category":
            assert brand.category is not None
            return (
                _match_single_category(brand.category, rest_tokens, rest_name, brand.display_name),
                "single_category",
            )
        if brand.kind == "store_brand":
            matched = _token_match(rest_tokens, rest_name, allow_flavors=True)
            if matched.preferred is not None or matched.suggested_category is not None:
                return matched, brand.kind
            return ProductMatch(None, _FLAVORS), brand.kind
        food = _food_from_tokens(rest_tokens, allow_flavors=False)
        return (ProductMatch(food) if food else ProductMatch(None, _FLAVORS)), brand.kind
    return None


def brand_food(name: str) -> UUID | None:
    """Only boost recognized brands in typed search, leaving ordinary prefix matches alone."""
    if is_non_food_product(name):
        return None
    result = _brand_match_with_kind(name)
    return result[0].preferred if result else None


def _resolve_barcode_probes(
    full_name: str, name: str, brands: str | None
) -> tuple[ProductMatch, str | None] | None:
    if is_non_food_product(full_name, brands):
        return None
    name_tokens = _clean_words(name)
    probes = [name]
    for raw_brand in (brands or "").split(","):
        brand = raw_brand.strip()
        if brand and words(brand) != name_tokens:
            probes.append(f"{brand} {name}".strip())
    matches = [hit for probe in probes if (hit := _brand_match_with_kind(probe)) is not None]
    if not matches:
        clean_name = normalize_variant(_NOISE.sub(" ", name).strip(" -\u2013,·|/:."))
        return _token_match(name_tokens, clean_name or name or None, allow_flavors=True), None
    preferred_hits = [(match, kind) for match, kind in matches if match.preferred is not None]
    foods = {match.preferred for match, _ in preferred_hits}
    if len(foods) == 1:
        food_id = foods.pop()
        kinds = {kind for _, kind in preferred_hits}
        kind = next(iter(kinds)) if len(kinds) == 1 else "curated"
        return ProductMatch(food_id), kind
    if len(foods) > 1:
        return ProductMatch(None), None
    category_hits = [
        (match, kind) for match, kind in matches if match.suggested_category is not None
    ]
    agreed = {(m.suggested_category, m.suggested_name) for m, _ in category_hits}
    if len(agreed) == 1:
        match, kind = category_hits[0]
        if any(k == "brand_as_food" for _, k in category_hits):
            kind = "brand_as_food"
        return match, kind
    return ProductMatch(None), None


def barcode_match(full_name: str, name: str, brands: str | None) -> ProductMatch | None:
    """Check the printed title for non-food evidence before matching the brand-free variety."""
    resolved = _resolve_barcode_probes(full_name, name, brands)
    return resolved[0] if resolved is not None else None


def barcode_brand_kind(full_name: str, name: str, brands: str | None) -> str | None:
    """Kind of brand match for a barcode, used to prioritize brand identity over generic tags."""
    resolved = _resolve_barcode_probes(full_name, name, brands)
    return resolved[1] if resolved is not None else None


# Till abbreviations seen on Kaufland receipts. The following words identify the food.
_KAUFLAND_PREFIX = re.compile(r"^(?:KLC|KBIO|KFAV|KGOLD|KPUR)[ .-]+", re.IGNORECASE)
_EDEKA_PREFIX = re.compile(r"^HERZ[. ]+", re.IGNORECASE)

# Expand till terms for matching only. The printed name and household key stay intact.
_TILL_WORDS = {
    "bratw": "Bratwurst",
    "broet": "Brötchen",
    "bruzz1kracher": "Bruzzlkracher",
    "edelsal": "Edelsalami",
    "flammkuchenb": "Flammkuchenboden",
    "gnocc": "Gnocchi",
    "granapad": "Grana Padano",
    "gutsleberw": "Gutsleberwurst",
    "hackfl": "Hackfleisch",
    "jogh": "Joghurt",
    "kaiserg": "Kaisergemüse",
    "leberw": "Leberwurst",
    "markenbut": "Butter",
    "miniromato": "Miniromatomaten",
    "mortad": "Mortadella",
    "porr": "Porridge",
    "raeucher1": "Räucherlachs",
    "raeucherl": "Räucherlachs",
    "sandw": "Sandwichbrot",
    "schweinebratw": "Schweinebratwurst",
    "stufu": "Studentenfutter",
    "traub": "Trauben",
}

_TILL_PHRASES = {
    r"fol[. ]+ep1": "Fol Epi",
    r"galbani[. ]+ger": "Galbani Reibekäse",
    r"maxi[. ]+mix[. ]+kalender": "Kinder Maxi Mix",
    r"prot[. ]+pulver": "Proteinpulver",
    r"schmelzk[. ]+scheib": "Schmelzkäsescheiben",
    r"ser[. ]+schink": "Serrano Schinken",
    r"spian[. ]+picc": "Spianata Piccante",
    r"thun[. ]+fil(?=[. ]+(?:saft|sb-öl|in öl))": "Thunfisch",
    r"thun[. ]+fil": "Thunfischfilet",
}


def _expand_till_name(name: str, store: str | None) -> str:
    if store == "kaufland":
        name = re.sub(r"^ma[. ]*gat(?=\w)", "MA.GAT ", name, flags=re.IGNORECASE)
        name = re.sub(r"^ma[. ]+(?=penne|ravioli|fix|helle)", "Maggi ", name, flags=re.IGNORECASE)
        name = re.sub(r"^tala day light\b", "Taschenlampe", name, flags=re.IGNORECASE)
        if _clean_words(name) == ("protein", "scheiben"):
            return "Protein Käsescheiben"
    elif store == "aldi":
        name = re.sub(r"^topa\b", "Toilettenpapier", name, flags=re.IGNORECASE)
    elif store == "edeka" and _clean_words(name) == ("g", "g", "thunfischfilet"):
        return "Thunfischdose"
    elif store == "rewe":
        if _clean_words(name) == ("naturelle",):
            return "Mineralwasser"
        name = re.sub(
            r"^w[. ]+s(?:ue|ü)(?:ss|ß)(?=[. ]+schoko)", "Vitalis", name, flags=re.IGNORECASE
        )
    for pattern, expansion in _TILL_PHRASES.items():
        name = re.sub(rf"\b{pattern}\b", expansion, name, flags=re.IGNORECASE)
    return re.sub(r"\w+", lambda m: _TILL_WORDS.get(_fold(m[0]), m[0]), name)


# Common German supermarket receipt prefixes that strip cleanly on any store receipt.
_GENERIC_STORE_PREFIX = re.compile(r"^(?:JA!?|WS|F&G)[ .-]+", re.IGNORECASE)
_BILLA_BRANDS = {"CV": "CLEVER", "DKIH": "DA KOMM ICH HER!"}


def billa_product_name(name: str) -> str:
    """Drop the Immer Clever Preis flag and expand the brand printed after it."""
    name = re.sub(r"^IC\s+", "", name, flags=re.IGNORECASE)
    code, _, product = name.partition(" ")
    if product and (brand := _BILLA_BRANDS.get(code.upper())):
        return f"{brand} {product}"
    return name


def receipt_match(name: str, store: str | None = None) -> ProductMatch | None:
    """Return search hints for a receipt line, or skip search for a non-food product."""
    if store == "billa":
        name = billa_product_name(name)
    name = _expand_till_name(name, store)
    if is_non_food_product(name):
        return None

    tokens = _clean_words(name)
    if (food := _names().get(tokens)) is not None:
        return ProductMatch(food)

    prefixes = [_GENERIC_STORE_PREFIX]
    if store == "kaufland":
        prefixes.insert(0, _KAUFLAND_PREFIX)
    if store == "edeka":
        prefixes.insert(0, _EDEKA_PREFIX)
    for pattern in prefixes:
        if prefix := pattern.match(name):
            stripped_raw = name[prefix.end() :]
            matched = _token_match(
                _clean_words(stripped_raw),
                normalize_variant(_NOISE.sub(" ", stripped_raw).strip(" -\u2013,·|/:.")),
                allow_flavors=True,
            )
            if matched.preferred is not None or matched.suggested_category is not None:
                return matched

    if result := _brand_match_with_kind(name):
        return result[0]
    clean_name = normalize_variant(_NOISE.sub(" ", name).strip(" -\u2013,·|/:."))
    return _token_match(tokens, clean_name, allow_flavors=True)
