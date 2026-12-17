"""Catalog and brand evidence for printed product names, before fuzzy receipt search."""

from __future__ import annotations

import csv
import re
from functools import cache
from itertools import pairwise
from pathlib import Path
from typing import Literal
from uuid import UUID

import msgspec

from speis.barcodes.rules import OffFood, specific_by_name_word
from speis.domain import Category, normalize_variant
from speis.foods.catalog import built_in_food_id, load_catalog
from speis.foods.product_text import clean_name, clean_words, fold, raw_tokens, words
from speis.foods.till import expand_till_name, till_of, without_till_prefix

BrandKind = Literal[
    "non_food",
    "single_food",
    "store_brand",
    "multi_food",
    "single_category",
    "brand_as_food",
]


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
    # The brand makes only plant-based food, so its titles read as vegan: "ZQX SCHNITZEL".
    plant_based: bool = False


class BrandRule(msgspec.Struct, frozen=True):
    display_name: str
    products: dict[UUID, list[tuple[str, ...]]]
    default: UUID | None
    category: Category | None
    brand_as_food: bool
    allow_fallback: bool
    plant_based: bool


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
        if not targets and brand.category is None and not brand.plant_based:
            raise ValueError(
                f"Brand {name} must specify products, default, category, or plant_based"
            )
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
            plant_based=brand.plant_based,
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


def _brand_prefix_raw[B](
    name: str, brands: dict[tuple[str, ...], B]
) -> tuple[B, tuple[str, ...], str | None] | None:
    """Longest brand prefix along with folded remainder tokens and original-case remainder."""
    cleaned, raw = raw_tokens(name)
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
    r"muellbeutel|biomuellbeutel|kuehltasche|tiefkuehltasche|tragetaschen?|einkaufstasche|"
    r"gefrierbeutel|alufolie|backpapier|frischhaltefolie|bekleidung|socken|boxershorts|t-shirt|"
    r"hoodie|beanie|handschuhe|rucksack|teigschaber|kuechenwaage|kuechengeraete|"
    r"blumenerde|duenger|insektenspray|mueckenabwehr|nagellack|mascara|eyeliner|lippenstift|"
    r"haarspray|haargel|haarkur|conditioner|peeling|mizellen|desinfektions|putztuch|wischmopp|"
    r"entkalker|rohrreiniger|fleckentferner|wc-stein|wc-reiniger|wc-gel|wc-frisch|haaracce|"
    r"winter-access|alu\s+grillschal|babysanft|waschgel|waschschaum|pflegecreme|pflegeoel|"
    r"schnapsglas|schnapsglaeser|schnapsglaeschen|"
    r"pflege-balsam|pflegestift|lotion|pants|feuchtetuecher|waschlappen|presse|knoblauchpresse|"
    r"zitronenpresse|kartoffelpresse)(?:$|[\s,./()\-_])"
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
        dose ds scharf suess herzhaft herzhafte pikant geraeuchert geschnitten
    """)
)


# Foods that frequently appear as flavours or scents on non-produce brands (chips, soda, cosmetics),
# or as a shape: a doughnut names pizza bites, ice cream and peanut rings.
_FLAVOR_KEYS = """
    apples apricots avocado bananas basil bell_pepper black_pepper blackberries blueberries
    cherries chili chili_powder cinnamon cucumber curry_powder donuts garlic garlic_powder
    ginger grapes honey honeydew_melon horseradish kiwi lemons limes mandarins mango mint
    nectarines onions oranges oregano paprika_powder parsley peaches pears pineapple plums
    pumpkin pumpkin_seeds raspberries red_currants salt strawberries tomatoes watermelon vanilla_pod
    sesame linseed desiccated_coconut
"""
_FLAVORS = frozenset(built_in_food_id(key) for key in _FLAVOR_KEYS.split())
_MIXES = frozenset(
    built_in_food_id(key)
    for key in ("baking_mix", "salad_dressing_mix", "sauce_mix", "seasoning_mix")
)
_DAIRY_SOURCES = tuple(built_in_food_id(key) for key in ("milk", "cream"))
_SALT = built_in_food_id("salt")
_FILLED_ROLL = built_in_food_id("filled_roll")
_CHICKEN = built_in_food_id("chicken_breast")
_CHICKEN_LEGS = built_in_food_id("chicken_legs")
_ROLLS = built_in_food_id("rolls")
_MINCED_MEAT = built_in_food_id("minced_meat")
_WINES = frozenset(built_in_food_id(key) for key in ("red_wine", "white_wine"))
_WINE_STYLES = tuple(
    built_in_food_id(key) for key in ("grape_juice", "sparkling_wine", "rose_wine")
)
_FLAVOR_MARKERS = frozenset(words("geschmack flavour flavor aroma"))
_FLAVOR_JOINS = frozenset(words("und and mit with"))
_JOINS = frozenset(words("mit with in aus al"))
# Words that name a cut of meat or fish but not the animal it comes from. A compound that the
# catalog only knows by such an ending is a cut too: "Minutensteak", but not "Schweinefilet".
_CUTS = frozenset(
    words("""
        steak steaks schnitzel schnitzerl filet filets filetschnitzel karree schopf keule keulen
        oberkeulen unterkeulen keulenviertel keulenschnitzel keulenschnitzerl oberkeulenschnitzel
    """)
)
_CUT_ENDINGS = tuple(words("steak steaks schnitzel schnitzerl filet filets karree"))
# Endings of a German adjective of origin, which describes the food after it.
_ORIGIN_ENDINGS = ("ische", "ischer", "isches", "ischen")


# Explicit 3-4 character German food head nouns safe for compound-ending matching.
_SHORT_COMPOUND_HEADS = frozenset(
    words("""
        oel tee brot mehl reis saft bier wein salz senf feta tofu mais eier keks limo cola sekt
    """)
)
# Words that end like a food but are none: flüssig is no Essig, fruit chips are no crisps and a
# Granatapfel is no apple.
_NOT_COMPOUNDS = frozenset(
    words("""
        fluessig fluessige fluessiger fluessiges fluessigen fruchtchips apfelchips bananenchips
        granatapfel
    """)
)

# A cut such as "Schnitzel" or "Gulasch" stands for one animal's meat food. The animal a title
# names ("Kalbs-Schnitzel", "Hirschgulasch") decides instead, and an animal without a food of its
# own leaves the title without one.
_ANIMAL_STEMS: dict[str, str | None] = {
    stem: key
    for key, stems in (
        ("chicken_breast", "haehnchen huehnchen huehner huhn hendl chicken"),
        ("turkey_breast", "puten pute truthahn turkey"),
        ("pork", "schweine schweins schwein pork"),
        ("beef", "rinder rinds rind kalbs kalb beef veal"),
        ("lamb", "lamm hammel lamb"),
        ("game", "wildschwein wild hirsch reh gams venison"),
        (None, "ente gaense gans kaninchen duck"),
    )
    for stem in stems.split()
}
# Longest stem first, so "wildschwein" is game rather than pork.
_ANIMAL_PREFIX = re.compile("|".join(sorted(_ANIMAL_STEMS, key=len, reverse=True)))
_ANIMAL_FOODS = frozenset(built_in_food_id(key) for key in _ANIMAL_STEMS.values() if key)


def _named_animal(tokens: tuple[str, ...], food: UUID) -> UUID | None:
    """Replace an animal's meat food with the one animal the title names, if it names another."""
    if food not in _ANIMAL_FOODS:
        return food
    keys = {_ANIMAL_STEMS[match[0]] for word in tokens if (match := _ANIMAL_PREFIX.match(word))}
    named = {built_in_food_id(key) if key else None for key in keys}
    if not named or food in named:
        return food
    return named.pop() if len(named) == 1 else None


def _ids(keys: str) -> frozenset[UUID]:
    return frozenset(built_in_food_id(key) for key in keys.split())


_BEER = built_in_food_id("beer")
_SPIRITS = _ids("gin vodka rum whisky schnapps brandy tequila")
_STILL_WINES = _ids("red_wine white_wine rose_wine")
_ALL_WINES = _STILL_WINES | _ids("sparkling_wine")
# Words that say a label is a wine without naming its colour. Beside one, a colour word names
# it: "ZQX ROUGE AOP", "ZQX CUVEE WEISS DAC".
_WINE_LABELS = frozenset(
    words("""
        chateau domaine tenuta weingut kellerei cantina bodega bodegas castello clos cru classe
        doc docg dac igt igp aoc aop vdp vin vino cuvee riserva reserva crianza
    """)
)
_WINE_COLOURS = {
    word: built_in_food_id(key)
    for key, spelled in (
        ("red_wine", "rot rosso rouge tinto red"),
        ("white_wine", "weiss bianco blanc blanco branco white"),
        ("rose_wine", "rose rosato rosado"),
    )
    for word in words(spelled)
}
# Labels of wines that are red unless a colour word says otherwise: Bordeaux, its classed
# growths and its red villages, Châteauneuf-du-Pape, an Italian estate or IGT, a Spanish
# Crianza. The villages are no catalog names, which search would find for a "Saint ..." cheese.
_RED_LABELS = tuple(
    words(label)
    for label in (
        "Bordeaux",
        "Saint-Émilion",
        "St. Emilion",
        "Saint-Estèphe",
        "St. Estèphe",
        "Saint-Julien",
        "St. Julien",
        "Châteauneuf",
        "Cru Classé",
        "Tenuta",
        "Crianza",
        "IGT",
    )
)
# Estates whose name holds a colour word that is not the wine's: Cheval Blanc is red.
_COLOURED_NAMES = tuple(words(name) for name in ("Cheval Blanc",))
# Graves and Pessac-Léognan make both colours, so only a colour word decides them. Sauternes,
# Barsac, port and sherry are sweet or fortified wines, which have no food.
_BOTH_COLOURS = tuple(words(label) for label in ("Graves", "Pessac-Léognan"))
_SWEET_WINES = frozenset(words("Sauternes Barsac Port Portwein Sherry Madeira Marsala"))
_RED_WINE = built_in_food_id("red_wine")


def _colours_named(tokens: tuple[str, ...]) -> set[UUID]:
    named = {
        i + len(name) - 1
        for name in _COLOURED_NAMES
        for i in range(len(tokens))
        if tokens[i : i + len(name)] == name
    }
    return {
        colour
        for i, word in enumerate(tokens)
        if i not in named and (colour := _WINE_COLOURS.get(word))
    }


def _coloured_wine(food: UUID, name: str) -> UUID:
    """A colour word on a wine label wins over the colour its grape, region or estate would
    give, wherever it stands: "ZQX BLANC DE ZQX PAUILLAC", "ZQX TEMPRANILLO BLANCO",
    "ZQX LAGREIN ROSATO". Sparkling wine and grape juice keep theirs."""
    if food not in _STILL_WINES:
        return food
    colours = _colours_named(words(name))
    return colours.pop() if len(colours) == 1 else food


def _wine_by_label(tokens: tuple[str, ...], hits: set[UUID]) -> UUID | None:
    """The colour a wine label names, when no grape or region decides it: "ZQX ROSSO DOC",
    "ZQX GRAND CRU CLASSE" (red), "ZQX BORDEAUX BLANC" (white). Two grapes of different colour
    leave it to the colour word: "ZQX MERLOT CHARDONNAY BIANCO"."""
    grapes = hits & _STILL_WINES
    if hits - _FLAVORS - grapes or _SWEET_WINES.intersection(tokens):
        return None
    red = any(_contains_subseq(tokens, label) for label in _RED_LABELS)
    both = any(_contains_subseq(tokens, label) for label in _BOTH_COLOURS)
    if not (red or both or grapes or _WINE_LABELS.intersection(tokens)):
        return None
    if colours := _colours_named(tokens):
        return colours.pop() if len(colours) == 1 else None
    return _RED_WINE if red and not both and not grapes else None


_JUICES = _ids("orange_juice apple_juice multivitamin_juice grape_juice cherry_juice lemon_juice")
# A juice word beside one of these fruits names the fruit's juice: "ZQX FRUCHTSAFT APFEL".
_JUICE_OF = {
    built_in_food_id(fruit): built_in_food_id(juice)
    for fruit, juice in (
        ("apples", "apple_juice"),
        ("oranges", "orange_juice"),
        ("grapes", "grape_juice"),
        ("cherries", "cherry_juice"),
        ("lemons", "lemon_juice"),
        ("limes", "lemon_juice"),
    )
}
_JUICE_WORDS = frozenset(words("saft fruchtsaft direktsaft nektar fruchtnektar"))
_JUICE_ENDINGS = ("saft", "nektar")
_PRESSED = frozenset({"fruit", "vegetables", "nuts_dried_fruit", "antipasti"})
_WATER = built_in_food_id("water")
_SPRITZER = built_in_food_id("apple_spritzer")


@cache
def _drinks_made_from() -> tuple[tuple[UUID, frozenset[UUID]], ...]:
    """Each drink that names a title alongside the drinks it is made from or tastes of."""
    drinks = frozenset(food for food, kind in _food_categories().items() if kind == "drinks")
    return (
        (built_in_food_id("syrup"), drinks | _ids("sugar")),
        (built_in_food_id("punch"), _SPIRITS | _JUICES | _ids("cake")),
        (built_in_food_id("liqueur"), _SPIRITS | _ids("coffee cream")),
        (built_in_food_id("cider"), _ids("rose_wine")),
        (built_in_food_id("kombucha"), _ids("turmeric")),
        (built_in_food_id("herbal_tea"), _ids("turmeric")),
        (
            built_in_food_id("schnapps"),
            _ids("juniper_berries honey carrots hazelnuts red_wine white_wine sparkling_wine"),
        ),
        (built_in_food_id("apple_spritzer"), _JUICES),
        (built_in_food_id("radler"), _ids("beer lemon_soda fruit_soda")),
        (built_in_food_id("lemon_soda"), _ids("fruit_soda")),
        (built_in_food_id("orange_soda"), _ids("fruit_soda")),
        (built_in_food_id("espresso"), _ids("coffee")),
        (built_in_food_id("cocoa"), _ids("coffee")),
        (built_in_food_id("energy_drink"), _ids("mate")),
        (built_in_food_id("iced_tea"), _ids("black_tea green_tea fruit_tea herbal_tea mate")),
    )


_HYPHEN = re.compile(r"\s*-\s*")
_WORD_END = re.compile(r"[^\W\d_]+$")
_WORD_START = re.compile(r"[^\W\d_]+")


def _join_hyphenated(name: str) -> str:
    """Two words split by a hyphen that spell one name are that word: "ZQX KAMILLEN-TEE" is
    Kamillentee, "ZQX PUNSCH -KRAPFEN" a Punschkrapfen. A mix names no one food:
    "ZQX BEEREN-MISCHUNG"."""
    joined, *rest = _HYPHEN.split(name)
    for part in rest:
        left, right = _WORD_END.search(joined), _WORD_START.match(part)
        word = fold(left.group() + right.group()) if left and right else ""
        if word and not word.endswith("mischung") and (word,) in _names():
            joined += part
        else:
            joined += "-" + part
    return joined


_PACKED_IN = frozenset(words("in im mit"))
_PACKINGS = _JUICES | _ids("syrup sauce_mix")


def _packing_juice(core: tuple[str, ...], found: list[UUID | None]) -> set[UUID]:
    """Juices, syrups and gravies after `in`, `im` or `mit`, or beside a canned food or fish,
    which the food is packed in or made with."""
    canned = any(food and _food_categories()[food] in ("canned", "fish") for food in found)
    start = 0 if canned else next((i for i, w in enumerate(core) if w in _PACKED_IN), len(core))
    return {food for food in found[start:] if food is not None and food in _PACKINGS}


def _is_juice(core: tuple[str, ...], hits: set[UUID]) -> bool:
    """A juice word beside nothing but fruits, vegetables, a juice or water titles a juice. A
    juice after `in`, `im` or `mit` is what the food is packed in or made with."""
    core = core[: next((i for i, w in enumerate(core) if w in _PACKED_IN), len(core))]
    named = hits & _JUICES
    pressed = {
        food for food in hits - named if food in _FLAVORS or _food_categories()[food] in _PRESSED
    }
    return (
        bool(hits)
        and not hits - named - pressed - {_WATER}
        and len(named) <= 1
        and any(word in _JUICE_WORDS or word.endswith(_JUICE_ENDINGS) for word in core)
    )


def _juice_of(hits: set[UUID]) -> UUID | None:
    """A juice title names the juice of the one fruit that has one: "ZQX FRUCHTSAFT APFEL
    NATURTRUEB", "ZQX APFEL-HOLUNDERSAFT". Juice with water is a spritzer: "ZQX SAFT & WASSER
    APFEL". Any other juice has no food of its own: "ZQX DIREKTSAFT KAROTTE"."""
    if _WATER in hits:
        return _SPRITZER
    juices = {_JUICE_OF[food] for food in hits if food in _JUICE_OF} | (hits & _JUICES)
    return juices.pop() if len(juices) == 1 else None


def _drink_named(hits: set[UUID]) -> UUID | None:
    """The drink a title names when it also names what goes into it: a syrup its flavour
    ("ZQX EISTEE SIRUP", "ZQX SIRUP 0% ZUCKER"), a liqueur or punch its spirit ("ZQX COGNAC
    LIKOER", "ZQX RUM PUNSCH"), a spritzer its juice, a shandy its beer, espresso the
    capsules it comes in. A brewery's `-bräu` is no beer when the title names one
    other drink: "ZQXBRAEU LEMONADE"."""
    for drink, sources in _drinks_made_from():
        if drink in hits and hits - {drink} - _FLAVORS <= sources:
            return drink
    others = hits - {_BEER} - _FLAVORS
    if _BEER in hits and len(others) == 1:
        other = next(iter(others))
        # A beer's own name can hold a spirit: "ZQX FREIGEIST".
        if _food_categories()[other] in ("drinks", "alcohol") and other not in _SPIRITS:
            return other
    return None


_SPICE_MODIFIERS = frozenset(
    words("""
        gemahlen gerebelt ganz granuliert getrocknet gewuerz gewuerzmischung
        gewuerzzubereitung ground whole dried seasoning
    """)
)
_SEASONINGS = frozenset(words("gewuerz gewuerzmischung gewuerzzubereitung seasoning"))
_SEASONED = frozenset({"spices", "sauces", "antipasti", "coffee_tea", "sweets"})
_SEASONING_MIX = built_in_food_id("seasoning_mix")
_UNGROUND = frozenset({"drinks", "alcohol"})
_DRINK_KINDS = _UNGROUND | {"coffee_tea"}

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
    ("bourbon", "vanille"): "vanilla_pod",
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
    if word in _NOT_COMPOUNDS:
        return None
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
        spice = _resolve_spice_core(core)
        # Ground coffee is no spice: "ZQX KAFFEE GEMAHLEN", and nothing dried or ground is a
        # drink. A seasoning for a dish is a seasoning mix: "ZQX PIZZA GEWUERZ", but
        # "ZQX GEWUERZ KETCHUP" is ketchup.
        food = _food_from_tokens(core, allow_flavors=False)
        # Seeds and nuts whole or ground are no spice either: "ZQX LEINSAMEN GANZ".
        if food is None and (seed := _food_from_tokens(core, allow_flavors=True)) is not None:
            food = seed if _food_categories()[seed] in ("nuts_dried_fruit", "canned") else None
            # A seasoning of fruit or vegetables is a seasoning mix: "ZQX GEWUERZMISCHUNG
            # AVOCADO MIX".
            if _SEASONINGS & set(tokens) and spice is None and food is None:
                return _SEASONING_MIX, True
        if spice is None and food is not None:
            kind = _food_categories()[food]
            if _SEASONINGS & set(tokens):
                return (None, False) if kind in _SEASONED else (_SEASONING_MIX, True)
            if kind not in _UNGROUND:
                return None, False
        return spice, True
    # A "-gewürz" compound seasons the dish it names: "ZQX BRATAPFELGEWUERZ".
    if len(tokens) == 1 and tokens[0].endswith(_SPICE_COMPOUND_SUFFIXES):
        return _SEASONING_MIX, True
    return None, False


def _joined(tokens: tuple[str, ...]) -> tuple[str, ...]:
    """Two words side by side that spell one name are that word, split by the till or the shop:
    "ZQX KAMILLEN TEE" is Kamillentee, "ZQX VANILLE KIPFERL" are Vanillekipferl."""
    names = _names()
    joined: list[str] = []
    for word in tokens:
        if joined and (joined[-1] + word,) in names:
            joined[-1] += word
        else:
            joined.append(word)
    return tuple(joined)


def _modified(head: str, modifier: str) -> UUID | None:
    """A word after its head names the compound the two spell, as shops title a range:
    "ZQX PFLANZENDRINK SOJA" is a Sojadrink, "ZQX KRAEUTERTEE KAMILLE" a Kamillentee."""
    names = _names()
    for offset in range(1, len(head) - 2):
        tail = head[offset:]
        if len(tail) < 4 and tail not in _SHORT_COMPOUND_HEADS:
            continue
        for link in ("", "n"):
            if (food := names.get((modifier + link + tail,))) is not None:
                return food
    return None


# Grains, nuts and seeds name what a product is made of when another word names the product:
# "ZQX COOKIES HAFER", "ZQX GETREIDE WEIZEN" (no beer), "ZQX REISWAFFELN SESAM".
_INGREDIENT_WORDS = frozenset(
    words("hafer reis mais weizen buchweizen dinkel roggen soja kokos sesam kakao getreide")
)
# A broad food beside one of its kinds names that kind: "ZQX NUDELN SPAGHETTI",
# "ZQX GETREIDE HIRSE".
_KINDS_OF = {
    built_in_food_id(broad): _ids(kinds)
    for broad, kinds in (
        ("plant_drink", "oat_milk soy_milk almond_milk coconut_drink rice_milk"),
        ("pasta", "spaghetti tortellini ravioli gnocchi spaetzle maultaschen schupfnudeln"),
        ("grains", "millet quinoa bulgur couscous rice oats popcorn polenta semolina"),
        ("bread", "pita toast rolls baguette flatbread wraps burger_buns crispbread pretzels"),
        ("nut_butter", "peanut_butter almond_butter"),
        ("seeds", "sesame sunflower_seeds linseed chia_seeds pumpkin_seeds"),
        ("frying_oil", "olive_oil sunflower_oil rapeseed_oil coconut_oil"),
        (
            "sauce",
            """
            ketchup ajvar sweet_sour_sauce curry_mango_sauce mustard horseradish mayonnaise
            remoulade aioli pesto pasta_sauce soy_sauce hot_sauce teriyaki_sauce bbq_sauce
            salad_dressing
            """,
        ),
    )
}
# A bar holds other sweets and spreads too: "ZQX SCHOKORIEGEL MILCH KEKS", "ZQX NUSSCREME-RIEGEL
# ERDNUSS".
_BARS = _ids("chocolate_bar cereal_bars protein_bar")
# A spread, sauce, tea, sweet, bread or plant drink names the product, and foods of these kinds
# beside it are what it is made of or filled with: "ZQX BROTAUFSTRICH FETA FEIGE", "ZQX
# TOMATENSAUCE RICOTTA", "ZQX KRAEUTERTEE SALBEI", "ZQX SCHOKORIEGEL VOLLMILCH", "ZQX PISTAZIEN
# CASHEWMUS", "ZQX JOGHURTALTERNATIVE MANDEL", "ZQX TEMPEH SOJABOHNE TERIYAKI".
_FILLINGS = frozenset({"dairy", "nuts_dried_fruit", "coffee_tea", "fruit", "vegetables", "spices"})
_CARRIERS: dict[str, frozenset[str]] = {
    "spreads": _FILLINGS
    | {"vegetables", "cheese", "cold_cuts", "fresh_herbs", "sauces", "canned", "antipasti"}
    | {"plant_protein", "grains_pasta"},
    "sauces": _FILLINGS | {"cheese", "vegetables", "fresh_herbs", "grains_pasta"},
    "coffee_tea": _FILLINGS - {"coffee_tea"} | {"fresh_herbs"},
    "sweets": _FILLINGS | {"cereal"},
    "snacks": _FILLINGS | {"cereal"},
    "cake": _FILLINGS,
    "cereal": _FILLINGS,
    "bread": _FILLINGS | {"vegetables", "cheese"},
    "ready_meals": frozenset({"grains_pasta", "vegetables", "meat", "fish", "cheese", "spices"})
    | {"plant_protein"},
    "plant_protein": frozenset({"vegetables", "fresh_herbs", "spices", "nuts_dried_fruit"})
    | {"canned", "sauces"},
    "plant_milk": frozenset({"nuts_dried_fruit", "fruit", "spices", "coffee_tea"}),
}


def _carrier(foods: set[UUID]) -> UUID | None:
    kinds = _food_categories()
    carriers = {
        food
        for food in foods
        if (fillings := _CARRIERS.get(kinds[food])) is not None
        and all(
            kinds[other] in fillings or (food in _BARS and kinds[other] in ("sweets", "spreads"))
            for other in foods - {food}
        )
    }
    return carriers.pop() if len(carriers) == 1 else None


# A plant word makes a sausage or cold cut its plant version: "ZQX VEGANE CURRYWURST",
# "ZQX SEITAN BRATWURST". A vegan meat cut has no food: "ZQX VEGANES GULASCH".
_PLANT_WORDS = frozenset(
    words("""
        vegan vegane veganer veganes veggie vegetarisch vegetarische vegetarischer vegetarisches
        tofu seitan soja weizeneiweiss plant planted pflanzlich pflanzliche pflanzlicher
        pflanzliches
    """)
)
# In a plant title a cut or shape names the plant food, and the meat beside it only its style:
# "ZQX VEGETARISCHES SCHNITZEL", "ZQX FILET HUHN-ART VEGAN", "ZQX VEGANE NUGGETS",
# "ZQX PLANTED KEBAB", "ZQX VEGANE FRIKADELLEN".
_PLANT_SHAPES = {
    word: built_in_food_id(plant)
    for plant, shapes in (
        (
            "veggie_schnitzel",
            """
            schnitzel cordon nuggets nugget tenders wings steak steaks filetsteaks filet filets
            medaillons stangerl
            """,
        ),
        (
            "veggie_pieces",
            """
            stueckchen filetstueckchen filetwuerfel chunks geschnetzeltes geschnetzelts kebab
            gyros doener
            """,
        ),
        ("veggie_burger", "burger patties frikadellen frikadelle frika laibchen cevapcici bifteki"),
        ("veggie_slices", "hauchgenuss"),
    )
    for word in words(shapes)
}
_PLANT_VERSIONS = {
    built_in_food_id(meat): built_in_food_id(plant)
    for plant, meats in (
        ("veggie_sausage", "sausages bratwurst salami fleischwurst"),
        ("veggie_slices", "lyoner ham cured_ham deli_meat chicken_slices turkey_slices mortadella"),
        ("veggie_mince", "minced_meat"),
        ("veggie_pieces", "chicken_breast"),
        ("veggie_schnitzel", "chicken_nuggets"),
        ("veggie_spread", "lard liver_sausage"),
    )
    for meat in meats.split()
}
_PLANT_MATERIALS = _ids("tofu seitan")
_STYLE_WORDS = frozenset((word,) for word in words("style art typ"))
_WRAPPED = frozenset(words("wrap"))
# A protein word makes a dairy dessert, yogurt or bar its protein version:
# "ZQX HIGH PROTEIN GRIESS PUDDING", "ZQX PROTEIN QUARK", "ZQX PROTEIN RIEGEL".
_PROTEIN_WORDS = frozenset(words("protein proteine eiweiss"))
_PROTEIN_VERSIONS = {
    built_in_food_id(food): built_in_food_id(version)
    for version, foods in (
        ("protein_pudding", "pudding semolina_pudding rice_pudding"),
        ("protein_yogurt", "yogurt quark skyr"),
        ("protein_drink", "milk milk_drink"),
        ("protein_bar", "cereal_bars chocolate_bar"),
    )
    for food in foods.split()
}
_DRIED_FRUIT_WORDS = frozenset(words("trockenfruechte trockenfrucht trockenobst"))
_DRIED_WORDS = _DRIED_FRUIT_WORDS | frozenset(
    words("""
        getrocknet getrocknete gefriergetrocknet gefriergetrocknete sonnengetrocknet
        sonnengetrocknete
    """)
)
_DRIED_OF = {
    built_in_food_id(fruit): built_in_food_id(dried)
    for fruit, dried in (
        ("apricots", "dried_apricots"),
        ("grapes", "raisins"),
    )
}
_COATED = frozenset(words("schokoliert schokolierte schokolierter schokolierten"))
_CHOCOLATE = built_in_food_id("chocolate")
_COATABLE = _ids("pretzels pretzel_sticks")
_CREAMS = frozenset(words("creme"))
_MIXED_ANTIPASTI = built_in_food_id("mixed_antipasti")
_DESICCATED_COCONUT = built_in_food_id("desiccated_coconut")
_NUT_BUTTER = built_in_food_id("nut_butter")
# A curry after the foods that fill it, or served with rice or noodles, is the dish: "ZQX MANGO
# CHICKEN CURRY", "ZQX VEGANES NO-CHICKEN CURRY", "ZQX GRUENES CURRY MIT REIS". Before them it
# seasons them, "ZQX CURRY KETCHUP", and alone it is the spice. Rice, noodles, tuna, a soup or a
# spread flavoured with curry stay what they are: "ZQX EXPRESS REIS SPICY CURRY", "ZQX THUNFISCH
# RED CURRY", "ZQX SUPPE GREEN CURRY", "ZQX BROTAUFSTRICH LINSEN CURRY".
_CURRY_WORDS = frozenset(words("curry"))
_CURRY_FILLINGS = frozenset({"meat", "vegetables", "plant_protein", "cheese"})
_LEGUMES = _ids("lentils chickpeas kidney_beans white_beans edamame")
_SIDES = frozenset().union(*(_KINDS_OF[food] | {food} for food in _ids("grains pasta")))
_READY_MEAL = built_in_food_id("ready_meal")


def _curry_dish(core: tuple[str, ...], hits: set[UUID]) -> bool:
    end = next((i for i, word in enumerate(core) if word in _JOINS), len(core))
    if end < 2 or core[end - 1] not in _CURRY_WORDS:
        return False
    kinds = _food_categories()
    others = {food for food in hits - _FLAVORS if kinds[food] != "spices"}
    fillings = {food for food in others if kinds[food] in _CURRY_FILLINGS or food in _LEGUMES}
    return others <= fillings | _SIDES and bool(fillings or (others and end < len(core)))


def _food_from_tokens(
    tokens: tuple[str, ...],
    *,
    allow_flavors: bool,
    category: Category | None = None,
) -> UUID | None:
    if not tokens:
        return None
    tokens = _joined(tokens)
    names = _names()
    food_cats = _food_categories()
    plant = category == "plant_protein" or bool(_PLANT_WORDS.intersection(tokens))
    # Vegetables in oil are antipasti: "ZQX ROTE PAPRIKA IN KRAEUTEROEL".
    in_oil = "in" in tokens and any(
        word.endswith("oel") for word in tokens[tokens.index("in") + 1 :]
    )

    def in_range(food: UUID) -> bool:
        # A butcher's plant-based line: "ZQX PFLANZLICHER SCHINKEN" from a cold cuts brand.
        return (
            category is None
            or food_cats.get(food) == category
            or (plant and category in ("meat", "cold_cuts") and food_cats[food] == "plant_protein")
        )

    def acceptable(food: UUID | None) -> UUID | None:
        if food is None:
            return None
        if in_oil and food_cats[food] == "vegetables":
            food = _MIXED_ANTIPASTI
        if (food := _named_animal(tokens, food)) is None:
            return None
        if not allow_flavors and food in _FLAVORS:
            return None
        if not in_range(food):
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

    # The longest catalog name of three or more words inside the title names it: "ZQX PEANUT
    # BUTTER CUPS" are no peanut butter.
    for size in range(len(tokens) - 1, 2, -1):
        longer = {
            food
            for i in range(len(tokens) - size + 1)
            if (food := acceptable(names.get(tokens[i : i + size]))) is not None
        }
        if len(longer) == 1:
            return longer.pop()

    # Preparation phrases ("TOMATEN STUECKIG", "BIO TOMATEN GESCHAELT", "KAESE GERIEBEN").
    phrase_matches = {
        food
        for first, second in pairwise(tokens)
        if (food := acceptable(_phrases().get(_phrase(first, second)))) is not None
    }
    if phrase_matches:
        if len(phrase_matches) > 1:
            return None
        # The phrase may name what another word's drink is made of: "ZQX ESPRESSO GANZE BOHNE".
        words_named = {food for word in tokens if (food := acceptable(names.get((word,))))}
        return _drink_named(phrase_matches | words_named) or phrase_matches.pop()

    # Strip leading/trailing grocery qualifiers ("Bio", "Classic", "Medium", "Frischer", ...).
    # A plant word stays for the plant rule below: "ZQX VEGANE BRATWURST" is no bratwurst.
    stripped = tuple(word for word in tokens if word not in _QUALIFIERS - _PLANT_WORDS)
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
    # The last shape names it: "ZQX VEGANE FILET STUECKCHEN" are pieces. A shape before a style
    # word is the style, and one in a wrap fills it: "ZQX KEBAB-STYLE WRAP MIT PLANTED".
    shape = next(
        (
            food
            for i, word in reversed(list(enumerate(core)))
            if (food := _PLANT_SHAPES.get(word)) and core[i + 1 : i + 2] not in _STYLE_WORDS
        ),
        None,
    )
    shapes: set[UUID] = {shape} if plant and shape and not _WRAPPED.intersection(core) else set()
    if len(core) == 1:
        return acceptable(
            next(iter(shapes), None) or _compound_food(core[0], allow_flavors=allow_flavors)
        )

    # Multi-word product title: check unambiguous 2-word catalog phrases first.
    bigram_matches = {
        food for a, b in pairwise(core) if (food := acceptable(names.get((a, b)))) is not None
    }
    if len(bigram_matches) == 1:
        return bigram_matches.pop()

    # Single-token / compound hits across the remaining words. The foods just before `Geschmack`
    # or `Flavour` name the flavour, not the product, when the last of them is a flavour food
    # or another word names the product: "Tasty Donut Flavour Kaugummi", `Truthahn-, Salbei- &
    # Zwiebel-Geschmack`, "ZQX RIEGEL HIMBEERE JOGHURT GESCHMACK". Neither "Gouda Geschmack"
    # nor "den natürlichen Geschmack" names one.
    # In a plant title a shape word names only the shape, which the plant rule below adds.
    found = [
        None
        if shapes and word in _PLANT_SHAPES
        else names.get((word,)) or _compound_food(word, allow_flavors=True)
        for word in core
    ]
    for i in range(len(core) - 1):
        food = _modified(core[i], core[i + 1])
        head = found[i]
        if food is not None and (head in (None, food) or food in _KINDS_OF.get(head or food, ())):
            found[i], found[i + 1] = food, None
    flavour: set[int] = set()
    for end, word in enumerate(core):
        if word not in _FLAVOR_MARKERS:
            continue
        start = end
        while start > 0 and (found[start - 1] is not None or core[start - 1] in _FLAVOR_JOINS):
            start -= 1
        others = found[:start] + found[end + 1 :]
        if end and (
            found[end - 1] in _FLAVORS
            or (found[end - 1] is not None and any(food is not None for food in others))
        ):
            flavour.update(range(start, end))
    # What a title says it is without is not in it: "ZQX MUESLI OHNE ROSINEN".
    flavour |= {i for i in range(1, len(core)) if core[i - 1] == "ohne"}
    hits = {food for i, food in enumerate(found) if food is not None and i not in flavour}
    # Fruit, nuts or pretzels coated in chocolate are chocolate: "ZQX SCHOKOLIERTE HIMBEEREN",
    # "ZQX HASELNUESSE IN VOLLMILCHSCHOKOLADE".
    in_chocolate = "in" in core and _CHOCOLATE in found[core.index("in") + 1 :]
    if (_COATED.intersection(core) or in_chocolate) and all(
        food in _FLAVORS or food in _COATABLE or food_cats[food] in ("nuts_dried_fruit", "dairy")
        for food in hits - {_CHOCOLATE}
    ):
        return acceptable(_CHOCOLATE)
    # Nuts in a cream are a nut butter: "ZQX MANDEL TONKA CREME", "ZQX KOKOS-MANDEL CREME".
    # Coconut alone in a cream is cooking coconut cream.
    if (
        _CREAMS.intersection(core)
        and hits - {_DESICCATED_COCONUT}
        and all(food_cats[food] == "nuts_dried_fruit" for food in hits)
    ):
        return acceptable(_NUT_BUTTER)
    # The food before a closing `Art` names a style when another food names the product:
    # "ZQX GEWUERZGURKEN POLNISCHE ART" are not a sausage, "Frankfurter Art" still is one.
    style = {found[-2]} if core[-1] == "art" else set()
    hits = hits - style or hits
    # An adjective of origin describes the food after it: "ZQX POLNISCHE GURKEN" are cucumbers.
    origin = {
        found[i]
        for i, word in enumerate(core)
        if word.endswith(_ORIGIN_ENDINGS) and any(food is not None for food in found[i + 1 :])
    }
    hits = hits - origin or hits
    # A cut names no animal when another word does: "ZQX PUTEN OBERKEULEN", "ZQX LACHS KARREE".
    # Keulen are chicken legs when the animal is a chicken.
    cuts = {
        found[i]
        for i, word in enumerate(core)
        if word in _CUTS or (word.endswith(_CUT_ENDINGS) and (word,) not in names)
    } & hits
    animals = {food for food in hits - cuts if food_cats[food] in ("meat", "fish")}
    if animals and cuts and not (animals == {_CHICKEN} and cuts == {_CHICKEN_LEGS}):
        hits -= cuts
    ingredients = {found[i] for i, word in enumerate(core) if word in _INGREDIENT_WORDS} - {
        found[i] for i, word in enumerate(core) if word not in _INGREDIENT_WORDS
    }
    if (named := hits - ingredients) - _FLAVORS:
        hits = named
    hits -= {food for food in hits if hits & _KINDS_OF.get(food, frozenset())}
    if _curry_dish(core, hits):
        return acceptable(_READY_MEAL)
    if plant and (
        meats := {
            f for f in hits if food_cats[f] in ("meat", "cold_cuts", "fish") or f in _PLANT_VERSIONS
        }
    ):
        # A plant food the title names wins, and the meat beside it is its style:
        # "ZQX VEGANER CHICKEN BURGER".
        named = {f for f in hits if food_cats[f] == "plant_protein"} - _PLANT_MATERIALS
        versions = (
            set()
            if named
            else shapes or {_PLANT_VERSIONS[f] for f in meats if f in _PLANT_VERSIONS}
        )
        if not versions and not named:
            return None
        hits = hits - meats - _PLANT_MATERIALS | versions
    elif shapes and all(
        food_cats[f] in _CARRIERS["plant_protein"] for f in hits - _PLANT_MATERIALS - _FLAVORS
    ):
        # What fills a plant shape is no product of its own: "ZQX VEGANE SPINAT STANGERL".
        hits = shapes
    if _PROTEIN_WORDS.intersection(tokens):
        hits = {_PROTEIN_VERSIONS.get(food, food) for food in hits}
    # Dried fruit is the fruit's dried food, or none: "ZQX TROCKENFRUECHTE APRIKOSEN" are dried
    # apricots, "ZQX TROCKENFRUECHTE FEIGEN" and "ZQX TROCKENFRUECHTE INGWER" only find their
    # shelf.
    if _DRIED_WORDS.intersection(core):
        fruit = {food for food in hits if food_cats[food] == "fruit"}
        dried = {_DRIED_OF.get(food, food) for food in fruit}
        hits = hits - fruit | dried
        if any(food_cats[food] == "fruit" for food in dried) or (
            _DRIED_FRUIT_WORDS.intersection(core)
            and any(food_cats[food] != "nuts_dried_fruit" for food in hits)
        ):
            return None
    # In a drinks range, the mango in "Smoothie Mango" is a flavour.
    if category is not None:
        hits = {food for food in hits if in_range(food)}
    # The juice a food is packed in or made with is no drink: "ZQX ANANAS IN ANANASSAFT",
    # "ZQX THUNFISCH IM EIGENEN SAFT", "ZQX THUN.FIL.SAFT", "ZQX SAUCE MIT YUZUSAFT".
    hits -= _packing_juice(core, found)
    if (drink := _drink_named(hits)) is not None:
        return acceptable(drink)
    if _is_juice(core, hits):
        return acceptable(_juice_of(hits))
    if len(hits) == 1:
        return acceptable(hits.pop())

    # What comes with a product is not the product: "ZQX CABANOSSI MIT KAESE",
    # "ZQX THUNFISCHFILETS IN OLIVENOEL".
    if _JOINS.intersection(core):
        end = next(i for i, word in enumerate(core) if word in _JOINS)
        before = {food for food in found[:end] if food is not None and food in hits}
        if len(before) == 1:
            product = before.pop()
            # A roll with ham or cheese is a filled roll: "ZQX SEMMERL MIT SCHINKEN".
            fillings = {food_cats[food] for food in found[end:] if food is not None}
            if product == _ROLLS and fillings & {"cold_cuts", "cheese", "meat", "fish"}:
                return acceptable(_FILLED_ROLL)
            return acceptable(product)

    # A grape names what a rosé, sparkling wine or juice is made of: "ZQX BLAUFRAENKISCH ROSE",
    # "ZQX GRUENER VELTLINER SEKT". A sparkling rosé is a sparkling wine.
    styles = [style for style in _WINE_STYLES if style in hits]
    if styles and hits - set(styles) <= _WINES:
        return acceptable(styles[0])
    # Hendl names the bird and Keulen its cut: "ZQX MAISHENDL OBERKEULEN".
    if hits == {_CHICKEN, _CHICKEN_LEGS}:
        return acceptable(_CHICKEN_LEGS)
    # A mix names what it makes or seasons: "ZQX BACKMISCHUNG STRIEZEL". A soup names the dish
    # the others fill: "ZQX DEBREZINER WUERSTELSUPPE".
    if len(mixes := hits & _MIXES) == 1:
        return acceptable(mixes.pop())
    if len(soups := {food for food in hits if food_cats[food] == "soups"}) == 1:
        return acceptable(soups.pop())
    # Baby food names the product, the rest what goes into it: "ZQX GETREIDEBREI GRIESS".
    if len(baby := {food for food in hits if food_cats[food] == "baby_food"}) == 1:
        return acceptable(baby.pop())

    # Meat names what a sausage or minced meat is made of: "ZQX HENDL FRANKFURTER",
    # "ZQX KARREE-SPECK", "ZQX PUTEN-FASCHIERTES".
    made_of = {food for food in hits if food_cats[food] == "cold_cuts" or food == _MINCED_MEAT}
    meats = hits - _FLAVORS - made_of
    if len(made_of) == 1 and meats and all(food_cats[food] == "meat" for food in meats):
        return acceptable(made_of.pop())
    # Milk or cream names what a cheese, yogurt, butter or sauce is made of:
    # "ZQX GOUDA AUS HEUMILCH", "ZQX RAHM-TILSITER", "ZQX SAHNE MEERRETTICH". The two words
    # side by side may spell one food, split by the till or by OCR: "ZQX BUTTER MILCH".
    for source in _DAIRY_SOURCES:
        dairy = {
            food
            for food in hits - {source}
            if food_cats[food] in ("cheese", "dairy", "desserts", "sauces")
        }
        if source not in hits or len(dairy) != 1 or not hits - _FLAVORS <= dairy | {source}:
            continue
        product = dairy.pop()
        for a, b in pairwise(core):
            if {names.get((a,)), names.get((b,))} == {product, source}:
                product = names.get((a + b,)) or product
        return acceptable(product)

    # The one food that is not a flavour wins: "ZQX FRUCHTJOGHURT ERDBEERE". Salt after
    # it may be the product: "Kräuter Butter Salz" seasons herb butter.
    if len(products := hits - _FLAVORS) == 1 and found[-1] != _SALT:
        return acceptable(products.pop())
    if len(products) > 1 and (carrier := _carrier(products)) is not None:
        return acceptable(carrier)
    return acceptable(_wine_by_label(tokens, hits))


def _leading_nonfood_brand(tokens: tuple[str, ...]) -> bool:
    retail = _brand_prefix(tokens, _retail_brands())
    if retail is None or retail[0].kind != "non_food":
        return False
    # A curated brand at least as long as the retail one wins.
    curated = _brand_prefix(tokens, _curated_brands())
    return curated is None or len(retail[1]) < len(curated[1])


def is_non_food_title(name: str) -> bool:
    """Title evidence independent of the brand table, also used to build that table."""
    return bool(_NONFOOD_TITLE.search(fold(name)))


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
    # A drink the title names wins over the brand's line it is made from: a brewery's
    # "ZQX NATURRADLER", a juice brand's "ZQX HAPPY DAY ORANGENSAFT". A drink of the default's
    # own kind is more than the brand's guess: "ZQX GRUENTEE" from a coffee roaster. A food
    # named after the brand is the brand: "Coca-Cola Limonade".
    default = brand.default
    lines = matches or ({default} if default else set())
    if lines and (named := _food_from_tokens(rest_tokens, allow_flavors=False)) is not None:
        own_kind = (
            not matches
            and default is not None
            and _food_categories()[named] == _food_categories()[default] in _DRINK_KINDS
            and _names().get(words(brand.display_name)) != default
        )
        plant_version = any(_PLANT_VERSIONS.get(food) == named for food in lines)
        if own_kind or plant_version or _drink_named(lines | {named}) == named:
            return ProductMatch(named), "curated"
    if len(matches) == 1:
        return ProductMatch(matches.pop()), "curated"
    if len(matches) > 1:
        drink = _drink_named(matches)
        return ProductMatch(drink, frozenset() if drink else _FLAVORS), "curated"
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
    # A food of the brand's category that the name spells out wins over the brand's default.
    if brand.category is not None and (
        food := _food_from_tokens(rest_tokens, allow_flavors=True, category=brand.category)
    ):
        return ProductMatch(food), "curated"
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


# A broad word whose food the catalog splits into kinds names a shelf when no kind fits:
# "ZQX DIREKTSAFT KAROTTE", "ZQX TROCKENFRUECHTE FEIGEN", "ZQX FRUCHTESSIG".
_BROAD_SHELVES: tuple[tuple[frozenset[str], tuple[str, ...], Category], ...] = (
    (_JUICE_WORDS, _JUICE_ENDINGS, "drinks"),
    (
        frozenset(words("trockenfruechte trockenobst fruchtchips nuesse nusskerne")),
        (),
        "nuts_dried_fruit",
    ),
    (frozenset(), ("essig",), "oils_vinegar"),
)


def _broad_shelf(tokens: tuple[str, ...]) -> Category | None:
    for broad, endings, shelf in _BROAD_SHELVES:
        if any(word in broad or word.endswith(endings) for word in tokens):
            return shelf
    return None


def _brand_match_with_kind(name: str) -> tuple[ProductMatch, str] | None:
    """An unknown brand allows ordinary search. A known but ambiguous one excludes flavours."""
    if curated := _brand_prefix_raw(name, _curated_brands()):
        brand, rest_tokens, rest_name = curated
        if brand.plant_based:
            rest_tokens = ("vegan", *rest_tokens)
        return _match_curated_brand(brand, rest_tokens, rest_name)
    if retail := _brand_prefix_raw(name, _retail_brands()):
        brand, rest_tokens, rest_name = retail
        # A brand named for what it makes keeps that word: "HIGH PROTEIN GRIESS PUDDING" is a
        # protein pudding, "ZQX VEGGIE SCHNITZEL" a veggie schnitzel.
        named_for = tuple(
            word for word in words(brand.display_name) if word in _PROTEIN_WORDS | _PLANT_WORDS
        )
        rest_tokens = (*named_for, *rest_tokens)
        if brand.kind == "single_food":
            assert brand.food_id is not None
            # A coffee roaster's "ZQX ESPRESSO", a brewery's "ZQX RADLER".
            named = _food_from_tokens(rest_tokens, allow_flavors=False)
            if named is not None and _drink_named({brand.food_id, named}) == named:
                return ProductMatch(named), "single_food"
            return ProductMatch(brand.food_id), "single_food"
        if brand.kind == "brand_as_food":
            assert brand.category is not None
            # A brand of sweets or soft drinks makes no wine: in Germany Château is a chocolate,
            # on a wine label an estate. "ZQX CHATEAU ZQX PAUILLAC".
            wine = _food_from_tokens(rest_tokens, allow_flavors=False)
            if wine in _ALL_WINES and brand.category != "alcohol":
                return ProductMatch(wine), "multi_food"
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


@cache
def catalog_off_foods() -> tuple[OffFood, ...]:
    """In key order, like the barcode tag query, so a tie picks the same food."""
    foods = sorted(load_catalog().foods, key=lambda food: food.key)
    return tuple(OffFood(food.id, food.off_categories, food.off_name_words) for food in foods)


def _specific(match: ProductMatch, name: str) -> ProductMatch:
    if match.preferred is None:
        return match
    preferred = specific_by_name_word(
        _coloured_wine(match.preferred, name), name, catalog_off_foods()
    )
    return msgspec.structs.replace(match, preferred=preferred)


def brand_food(name: str) -> UUID | None:
    """Only boost recognized brands in typed search, leaving ordinary prefix matches alone."""
    if is_non_food_product(name):
        return None
    result = _brand_match_with_kind(name)
    return _specific(result[0], name).preferred if result else None


def _resolve_barcode_probes(
    full_name: str, name: str, brands: str | None
) -> tuple[ProductMatch, str | None] | None:
    if is_non_food_product(full_name, brands):
        return None
    name_tokens = clean_words(name)
    probes = [name]
    for raw_brand in (brands or "").split(","):
        brand = raw_brand.strip()
        if brand and words(brand) != name_tokens:
            probes.append(f"{brand} {name}".strip())
    hits = [(i, hit) for i, probe in enumerate(probes) if (hit := _brand_match_with_kind(probe))]
    matches = [hit for _, hit in hits]
    if not matches:
        return _token_match(name_tokens, clean_name(name) or name or None, allow_flavors=True), None
    preferred_hits = [(match, kind) for match, kind in matches if match.preferred is not None]
    foods = {match.preferred for match, _ in preferred_hits}
    if len(foods) == 1:
        food_id = foods.pop()
        # The listed brand's kind wins over a brand the bare name happens to start with:
        # SPAR's "High Protein Drink" is SPAR's, not the "High Protein" label's.
        listed = {kind for i, (match, kind) in hits if i > 0 and match.preferred is not None}
        kinds = listed or {kind for _, kind in preferred_hits}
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


def barcode_match(
    full_name: str, name: str, brands: str | None, *, for_babies: bool = False
) -> ProductMatch | None:
    """Check the printed title for non-food evidence before matching the brand-free variety.

    A product tagged as baby food counts as one whose title names an age in months.
    """
    resolved = _resolve_barcode_probes(full_name, name, brands)
    if resolved is None:
        return None
    return _specific(_for_babies(full_name, resolved[0], for_babies=for_babies), full_name)


def barcode_brand_kind(full_name: str, name: str, brands: str | None) -> str | None:
    """Kind of brand match for a barcode, used to prioritize brand identity over generic tags."""
    resolved = _resolve_barcode_probes(full_name, name, brands)
    return resolved[1] if resolved is not None else None


def receipt_match(name: str, store: str = "other") -> ProductMatch | None:
    """Return search hints for a receipt line, or skip search for a non-food product."""
    match = _receipt_hints(name, store)
    if match is None:
        return None
    # An online title names the product before its first comma: "dmBio Waffeln, Spekulatius".
    if match.preferred is None and match.suggested_category is None and "," in name:
        head = _receipt_hints(name.split(",", 1)[0], store)
        if head is not None and (head.preferred or head.suggested_category):
            match = head
    if match.preferred is None and match.suggested_category is None:
        tokens = clean_words(name)
        if shelf := _broad_shelf(tokens):
            match = _shelf(name, match, shelf)
        elif "nuggets" in tokens or "nugget" in tokens:
            match = ProductMatch(None, match.excluded | _ids("chicken_nuggets"))
    return _specific(_for_babies(name, match), name)


# An age in months makes a title baby food: "ZQX KAROTTE PUR AB DEM 5. MONAT" is a jar, not
# carrots, a porridge's oats are a baby porridge and a pouch stays a pouch. Drinks, sweets,
# rusks and oils stay what they are, and from twelve months a child eats muesli and pasta
# unless the title calls it a menu. A baby's or child's snack keeps only a snack, sweet, cake or
# dried fruit; anything else in it is a flavour. A product for newborns that names no food is
# formula. An age in years is a toddler's, whose products keep their food.
_BABY_MONTHS = re.compile(r"\b(?:ab|nach) (?:dem )?(\d{1,2})\.? ?monat")
_FROM_BIRTH = re.compile(r"\bvon geburt an\b")
_TODDLER_YEARS = re.compile(r"\bab [1-3] ?\+? ?jahr")
_BABY_KEEPS = frozenset(
    {"baby_food", "drinks", "coffee_tea", "sweets", "snacks", "oils_vinegar", "plant_milk", "bread"}
)
_FAMILY_FOODS = frozenset({"cereal", "grains_pasta"})
_SNACK_KEEPS = frozenset(
    {"baby_food", "sweets", "snacks", "bread", "cake", "nuts_dried_fruit", "spreads"}
)
_MENUS = frozenset(words("menue"))
_BABY_JAR = built_in_food_id("baby_jar")
_BABY_PORRIDGES = _ids("oats semolina semolina_pudding rice_pudding")
_INFANT_FORMULA = built_in_food_id("infant_formula")


def _for_babies(name: str, match: ProductMatch, *, for_babies: bool = False) -> ProductMatch:
    folded = fold(name)
    age = _BABY_MONTHS.search(folded)
    months = int(age.group(1)) if age else None
    newborn = _FROM_BIRTH.search(folded) is not None
    baby = months is not None or newborn or for_babies
    toddler = _TODDLER_YEARS.search(folded) is not None
    snack = "snack" in folded and (baby or toddler)
    tokens = clean_words(name)
    kinds = _food_categories()
    named = {food for word in tokens if (food := _names().get((word,))) is not None}
    if (food := match.preferred) is not None:
        kind = kinds[food]
        if snack:
            if kind in _SNACK_KEEPS and food not in _FLAVORS:
                return match
            snacks = {food for food in named if kinds[food] in _SNACK_KEEPS} - _FLAVORS
            return ProductMatch(snacks.pop()) if len(snacks) == 1 else _baby_shelf(name, match)
        if not baby or kind in _BABY_KEEPS:
            return match
        if pouch := {food for food in named if kinds[food] == "baby_food"}:
            return ProductMatch(pouch.pop()) if len(pouch) == 1 else ProductMatch(_BABY_JAR)
        grown = months is not None and months >= 12
        if grown and kind in _FAMILY_FOODS and not _MENUS.intersection(tokens):
            return match
        porridge = food in _BABY_PORRIDGES
        return ProductMatch(built_in_food_id("baby_porridge") if porridge else _BABY_JAR)
    # Without a food, a tagged barcode's categories say what it is.
    if match.suggested_category is not None or for_babies:
        return match
    if newborn:
        return ProductMatch(_INFANT_FORMULA)
    if months is not None and not snack:
        return ProductMatch(_BABY_JAR)
    if baby or toddler:
        return _baby_shelf(name, match)
    return match


def _baby_shelf(name: str, match: ProductMatch) -> ProductMatch:
    return _shelf(name, match, "baby_food")


def _shelf(name: str, match: ProductMatch, category: Category) -> ProductMatch:
    """Suggest the shelf for the title without its brand."""
    brand = _brand_prefix_raw(name, _curated_brands()) or _brand_prefix_raw(name, _retail_brands())
    return ProductMatch(
        None,
        match.excluded,
        suggested_category=category,
        suggested_name=brand[2] if brand else clean_name(name),
    )


def _receipt_hints(name: str, store: str) -> ProductMatch | None:
    till = till_of(store)
    name = _join_hyphenated(expand_till_name(name, store))
    if is_non_food_product(name):
        return None

    tokens = clean_words(name)
    if (food := _names().get(tokens)) is not None:
        return ProductMatch(food)

    if stripped := without_till_prefix(name, till):
        matched = _token_match(clean_words(stripped), clean_name(stripped), allow_flavors=True)
        if matched.preferred is not None or matched.suggested_category is not None:
            return matched

    if result := _brand_match_with_kind(name):
        return result[0]
    return _token_match(tokens, clean_name(name), allow_flavors=True)
