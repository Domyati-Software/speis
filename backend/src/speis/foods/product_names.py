"""Catalog and brand evidence for printed product names, before fuzzy receipt search."""

from __future__ import annotations

import csv
import re
from functools import cache
from itertools import pairwise
from pathlib import Path
from typing import Literal, NamedTuple
from uuid import NAMESPACE_URL, UUID, uuid5

import msgspec

from speis.barcodes.rules import OffFood, specific_by_name_word
from speis.domain import Category, normalize_variant
from speis.foods.catalog import built_in_food_id, load_catalog
from speis.foods.product_text import clean_name, clean_words, fold, raw_tokens, words
from speis.foods.substitutes import names_substitute, without_plant_fat
from speis.foods.till import expand_till_name, till_of, without_till_prefix

BrandKind = Literal[
    "non_food",
    "single_food",
    "store_brand",
    "multi_food",
    "single_category",
    "brand_as_food",
]


# What a title can say a drink is without naming one food of it: a wine of no one colour
# ("ZQX CUVEE DAC", "ZQX BROMBEERWEIN") or a juice of no one fruit ("ZQX NEKTAR MANGO-MARACUJA").
# The catalog has no food for either: the degeneralize migration retired the umbrella wine and
# juice. The matcher reads these kinds like foods, so a colour, grape, fruit or sweet word can
# still name the food, and a kind left over suggests its shelf instead (`_kind_shelf`). Their
# names are read from titles only, never searched or stored.
_KINDS: dict[str, tuple[Category, list[str]]] = {
    "wine": (
        "alcohol",
        [
            *("Wein", "Wine", "Reiswein", "Met", "Honigwein", "Obstwein", "Fruchtwein"),
            *("Spritzer", "Weinspritzer", "Spritzwein", "Weinmischgetränk"),
            *("Brombeerwein", "Heidelbeerwein", "Holunderwein", "Johannisbeerwein"),
            *("Ribiselwein", "Kirschwein", "Erdbeerwein"),
        ],
    ),
    "juice": (
        "drinks",
        [
            *("Fruchtsaft", "Nektar", "Direktsaft", "Muttersaft", "Direkt gepresst"),
            *("Fruchtgehalt", "fruit juice", "Gemüsesaft", "Gemüsemischsaft"),
        ],
    ),
}
_KIND_IDS = {kind: uuid5(NAMESPACE_URL, f"speis:drink-kind:{kind}") for kind in _KINDS}
_KIND_SHELVES = {_KIND_IDS[kind]: shelf for kind, (shelf, _) in _KINDS.items()}

# Names a title may use that a search must not offer: as search terms they would turn
# "ZQX SCHWEDENBOMBEN" into a liqueur and a pizza Margherita into a cocktail.
_TITLE_ONLY_NAMES = {
    "dessert_wine": ["Marsala", "Strohwein", "Trockenbeerenauslese"],
    "liqueur": ["Schwedenbitter"],
    "mixed_drink": ["Margarita"],
    "multivitamin_juice": ["Multi-Frucht", "Frühstückssaft"],
    "apple_spritzer": ["mit stillem Wasser", "Apfel still"],
}


@cache
def _names() -> dict[tuple[str, ...], UUID | None]:
    index: dict[tuple[str, ...], UUID | None] = {}
    foods = load_catalog().foods
    by_key = {food.key: food.id for food in foods}
    named = [
        (food.id, name) for food in foods for name in (food.name.de, food.name.en, *food.aliases)
    ]
    named += [(by_key[key], name) for key, names in _TITLE_ONLY_NAMES.items() for name in names]
    named += [(_KIND_IDS[kind], name) for kind, (_, names) in _KINDS.items() for name in names]
    for food, name in named:
        key = words(name)
        if key:
            index[key] = food if index.get(key, food) == food else None
    return index


@cache
def _food_kinds() -> dict[UUID, str]:
    """What the rules below reason about: finer than the categories a member sees."""
    return {food.id: food.kind for food in load_catalog().foods} | _KIND_SHELVES


@cache
def _food_categories() -> dict[UUID, Category]:
    return {food.id: food.category for food in load_catalog().foods} | _KIND_SHELVES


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


def _brand_target(key: str) -> UUID:
    """A brand row names a food, or a kind of drink it makes in no one colour or fruit."""
    return _KIND_IDS.get(key) or built_in_food_id(key)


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
        if targets - keys - _KIND_IDS.keys():
            raise ValueError(f"Unknown food for {name}: {targets - keys - _KIND_IDS.keys()}")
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
                _brand_target(key): [words(label) for label in labels]
                for key, labels in brand.products.items()
            },
            default=_brand_target(brand.default) if brand.default else None,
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
    r"gummiringe?|schnapsglas|schnapsglaeser|schnapsglaeschen|schuessel(?:set|n)?|"
    r"pflege-balsam|pflegestift|lotion|pants|feuchtetuecher|waschlappen|presse|knoblauchpresse|"
    r"zitronenpresse|kartoffelpresse|nasenspray|brauseschlauch|spielwagen|spielzeug)"
    r"(?:$|[\s,./()\-_])"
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
    nectarines onions oranges oregano paprika_powder parsley passion_fruit peaches pears pineapple
    plums pumpkin pumpkin_seeds raspberries red_currants salt strawberries tomatoes watermelon
    vanilla_pod sesame linseed desiccated_coconut prunes dried_figs dried_mango dried_pineapple
    dried_strawberries banana_chips apple_chips goji_berries semolina quinoa millet couscous
    marzipan cookie_dough pomegranate lychee persimmon papaya carambola brownie grapefruit
    fruit_salad
"""
_FLAVORS = frozenset(built_in_food_id(key) for key in _FLAVOR_KEYS.split())
# A grain flavours what it is in, but alone it is the product: "ZQX WEIZENGRIESS".
_GRAINS = frozenset(built_in_food_id(key) for key in ("semolina", "quinoa", "millet", "couscous"))
_MIXES = frozenset(
    built_in_food_id(key)
    for key in ("baking_mix", "salad_dressing_mix", "sauce_mix", "seasoning_mix")
)
_DAIRY_SOURCES = tuple(built_in_food_id(key) for key in ("milk", "cream"))
_SALT = built_in_food_id("salt")
_FLOUR_CLAIM = words("mehl aus")
_PUDDING = built_in_food_id("pudding")
_FILLED = "gefuellt"
_DESSERT_WORDS = frozenset(words("dessert desserts"))
_FILLED_ROLL = built_in_food_id("filled_roll")
_CHICKEN = built_in_food_id("chicken_breast")
_CHICKEN_LEGS = built_in_food_id("chicken_legs")
_SOUP_GARNISH = built_in_food_id("soup_garnish")
_ROLLS = built_in_food_id("rolls")
# A croissant or pretzel stick beside its ham and cheese is filled too:
# "ZQX SPECK-KAESE-LAUGENCROISSANT", "LAUGEN-KAESE-SCHINKEN STANGE".
_BREAD_ROLLS = frozenset(
    built_in_food_id(key) for key in ("rolls", "baguette", "croissants", "pretzels")
)
_ROLL_FILLINGS = frozenset({"cold_cuts", "cheese", "meat", "fish"})
# Tuna, an egg or nuggets fill a roll too, and greens go beside them: "ZQX THUNFISCH BAGUETTE",
# "ZQX BAGUETTE EI UND KRAEUTER".
_ROLL_FILLING_FOODS = frozenset(
    built_in_food_id(key) for key in ("tuna_can", "eggs", "chicken_nuggets")
)
_ROLL_GREENS = frozenset({"vegetables", "fresh_herbs"})
_BAKED_ON = frozenset(words("ueberbacken gratiniert"))
_MINCED_MEAT = built_in_food_id("minced_meat")
_WINE = _KIND_IDS["wine"]
_JUICE = _KIND_IDS["juice"]
_WINES = frozenset(built_in_food_id(key) for key in ("red_wine", "white_wine")) | {_WINE}
_WINE_STYLES = tuple(
    built_in_food_id(key)
    for key in ("grape_juice", "alcohol_free_wine", "sparkling_wine", "dessert_wine", "rose_wine")
)
_FLAVOR_MARKERS = frozenset(words("geschmack flavour flavor aroma"))
_FLAVOR_JOINS = frozenset(words("und and mit with"))
_CASKS = frozenset(words("cask casks finish finished barrels"))
_JOINS = frozenset(words("mit with in aus al von vom"))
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
_ORIGIN_WORDS = frozenset(words("wiener"))


# Explicit 3-4 character German food head nouns safe for compound-ending matching.
_SHORT_COMPOUND_HEADS = frozenset(
    words("""
        oel tee brot mehl reis saft bier salz senf feta tofu mais eier keks limo cola sekt
        sugo laib
    """)
)
# Words that end like a food but are none: flüssig is no Essig, a Granatapfel is no apple and
# Palatschinken are pancakes, not ham, and Oberwasser is a fish farm. Fruit chips are dried
# fruit (`_chips_made_of`).
_NOT_COMPOUNDS = frozenset(
    words(
        "fluessig fluessige fluessiger fluessiges fluessigen granatapfel palatschinken oberwasser"
        " tonkabohne tonkabohnen"
    )
)
# A surname ends in Eier too: "ZQX PFLUEGELMEIER".
_SURNAME_ENDINGS = ("meier", "maier", "meyer", "mayer")

# A cut such as "Schnitzel" or "Gulasch" stands for one animal's meat food. The animal a title
# names ("Kalbs-Schnitzel", "Hirschgulasch") decides instead, and an animal without a food of its
# own leaves the title without one.
_ANIMAL_STEMS: dict[str, str | None] = {
    stem: key
    for key, stems in (
        ("chicken_breast", "haehnchen huehnchen huehner huhn hendl chicken"),
        ("turkey_breast", "puten pute truthahn turkey"),
        ("pork", "schweine schweins schwein pork"),
        ("beef", "rinder rinds rind kalbs kalb beef veal almrind alprind alpenochs ochsen ochs"),
        ("beef", "murbodner laendlerind"),
        ("pork", "duroc"),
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


# A butcher's word for a piece of meat, which the animal before it names: "ZQX MURBODNER
# GULASCHFLEISCH", "ZQX SCHWEINS-SCHULTERBRATEN", "ZQX DUROC KARREEKRONE".
_MEAT_HEADS = tuple(
    words("""
        fleisch filet braten stueck stuecke teil teile karree karreerose krone bauch schnitte
        schnitten schulter stelze geschnetzeltes steakmix scherzl gusto streifen gyros
    """)
)
# Gyros without an animal is pork, also in a style: "ZQX GYROS NACH GRIECHISCHER ART". A fish
# gyros is no pork, and neither is what is for gyros: "ZQX MARINADE FUER GYROS".
_GYROS = ("gyros",)
_FOR_GYROS = frozenset(words("fuer for"))
_GYROS_BASES = tuple(words("gemuese veggie pilz soja gefluegel wrap"))
_PORK = built_in_food_id("pork")


def _pork_gyros(tokens: tuple[str, ...]) -> bool:
    """Whether the gyros is all a title names: a fish or vegetable gyros is no pork."""
    others = tokens[:-1]
    return (
        tokens[-1:] == _GYROS
        and others[-1:] not in {(word,) for word in _FOR_GYROS}
        and not _names_fish(others)
        and not _SOY_SEASONED.union(_SEASONINGS).intersection(others)
        and not any(_names().get((word,)) or word.startswith(_GYROS_BASES) for word in others)
    )


def _seasoning_for(tokens: tuple[str, ...]) -> bool:
    """A seasoning names the meat it is for: "ZQX MARINADE FUER HAEHNCHENGYROS"."""
    use = next((i for i, word in enumerate(tokens) if word in _FOR_GYROS), 0)
    return bool(
        _SOY_SEASONED.union(_SEASONINGS).intersection(tokens[:use])
        and not _names_animal(tokens[:use])
        and (_names_animal(tokens[use:]) or "gyros" in tokens[use:])
    )


def _names_animal(tokens: tuple[str, ...]) -> bool:
    """Whether a title names a real animal or its meat, in a compound or by a catalog name."""
    animal = _animal_foods()
    return _names_fish(tokens) or any(
        _ANIMAL_PREFIX.match(word) or _names().get((word,)) in animal for word in tokens
    )


def _meat_of(tokens: tuple[str, ...]) -> UUID | None:
    keys = {_ANIMAL_STEMS[match[0]] for word in tokens if (match := _ANIMAL_PREFIX.match(word))}
    if not keys and _pork_gyros(_without_style(tokens)):
        return _PORK
    if len(keys) != 1 or not any(word.endswith(_MEAT_HEADS) for word in tokens):
        return None
    key = keys.pop()
    return built_in_food_id(key) if key else None


# A bakery's own name says what it baked by its last word: "ZQX BACKSTUBE SACHERSCHNITTE" is
# cake, "ZQX BACKSTUBE LANGER ROGGEN" bread, "ZQX BACKSTUBE STEINOFENPAERLE" a roll.
_BAKERIES = frozenset(words("backstube backstuben"))
_BAKED_ENDINGS = tuple(
    (key, tuple(words(endings)))
    for key, endings in (
        (
            "cake",
            "schnitte schnitten torte kranz krone kronen tasche schweinchen schnecke herz herzen "
            "zopf beugel pinze reindling roulade rehruecken bienenstich baellchen wuerfel stern "
            "kuchen maeuse osterhase topfenblume",
        ),
        ("biscuits", "cookie cookies"),
        ("burger_buns", "burger"),
        (
            "rolls",
            "vinschgerl vintschgerl paerle wachauer eck zeile laibchen panino spitz wuerzile "
            "mediterraneo baeckerblume weckerl flesserl",
        ),
        (
            "bread",
            "roggen kasten laib kruste brot rad rustico toscana bayrisches kraftlackl grande",
        ),
    )
)


def _baked_of(tokens: tuple[str, ...], *, bakery: bool = False) -> UUID | None:
    if not (bakery or _BAKERIES.intersection(tokens)):
        return None
    for word in tokens:
        for key, endings in _BAKED_ENDINGS:
            if word.endswith(endings):
                return built_in_food_id(key)
    return None


def _ids(keys: str) -> frozenset[UUID]:
    return frozenset(built_in_food_id(key) for key in keys.split())


_BEER = built_in_food_id("beer")
_SPIRITS = _ids("gin vodka rum whisky schnapps brandy tequila")
_STILL_WINES = _ids("red_wine white_wine rose_wine")
_SCHNAPPS = built_in_food_id("schnapps")
_SPIRIT_GRAINS = _ids("rice potatoes")
# Foods a colour word on the label turns into a red, white or rosé wine.
_COLOURABLE_WINES = _STILL_WINES | {_WINE}
_ALL_WINES = _COLOURABLE_WINES | _ids("sparkling_wine dessert_wine")
_DESSERT_WINE = built_in_food_id("dessert_wine")
# Foods only a title's own words name, never a search on it: every alcohol-free beer reads like
# an alcohol-free wine, a coconut biscuit like coconut water, a carrot salad like carrot juice and
# a vodka's apricot flavour like apricot nectar.
_UNSEARCHED = _ids(
    "alcohol_free_wine alcohol_free_spirit coconut_water apricot_juice mango_juice peach_juice"
    " pear_juice strawberry_juice pineapple_juice banana_juice carrot_juice tomato_juice"
    " beetroot_juice"
)
_FRUIT_DRINK = built_in_food_id("fruit_drink")
_SYRUP = built_in_food_id("syrup")
_SUGAR = built_in_food_id("sugar")
# A brand's lines from the most general down: "ZQX BRAVO DURSTLOESCHER" is the fruit drink of a
# juice line.
_GENERAL_DRINKS = (_JUICE, _FRUIT_DRINK)
# Words of a late or dried harvest, which make a sweet wine.
_SWEET_WINE_WORDS = frozenset(
    words("""
        auslese beerenauslese trockenbeerenauslese spaetlese eiswein schilfwein strohwein ausbruch
    """)
)
# Words that say a wine or spirit holds no alcohol. "Zero" says so only on a wine: a
# "ZQX Cola Zero" is sugar-free.
_ALCOHOL_FREE_WORDS = frozenset(
    words("alkoholfrei alkoholfreie alkoholfreier alkoholfreies entalkoholisiert alcoholfree")
)
_ALCOHOL_FREE = (
    (_ALL_WINES | _ids("cider"), built_in_food_id("alcohol_free_wine")),
    (_SPIRITS | _ids("liqueur vermouth mixed_drink"), built_in_food_id("alcohol_free_spirit")),
)
# Words that say a label is a wine without naming its colour: "ZQX CUVEE DAC" is a wine.
# Beside one, a colour word names it: "ZQX CUVEE WEISS DAC".
_WINE_LABELS = frozenset(
    words("""
        chateau domaine tenuta weingut kellerei cantina bodega bodegas clos doc docg dac igt vdp
        vin vino cuvee crianza halbtrocken landwein tafelwein qualitätswein
    """)
)
# Labels that also mark a cheese, a grappa or a rum: only beside a colour word do they name a
# wine. "ZQX ROUGE AOP" is red wine, "ZQX TETE DE MOINE AOP" no wine.
_SHARED_LABELS = frozenset(words("castello cru classe igp aoc aop dop riserva reserva"))
_WINE_COLOURS = {
    word: built_in_food_id(key)
    for key, spelled in (
        ("red_wine", "rot rosso rouge tinto red"),
        ("white_wine", "weiss weisser bianco blanc blanco branco white"),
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
        "Côtes du Rhône",
    )
)
# Estates whose name holds a colour word that is not the wine's: Cheval Blanc is red.
_COLOURED_NAMES = tuple(words(name) for name in ("Cheval Blanc",))
# Graves and Pessac-Léognan make both colours, so only a colour word decides them.
_BOTH_COLOURS = tuple(words(label) for label in ("Graves", "Pessac-Léognan"))
_RED_WINE = built_in_food_id("red_wine")
_ROSE_WINE = built_in_food_id("rose_wine")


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


def _coloured_wine(food: UUID, tokens: tuple[str, ...]) -> UUID:
    """A colour word on a wine label wins over the colour its grape, region or estate would
    give, wherever it stands: "ZQX BLANC DE ZQX PAUILLAC", "ZQX TEMPRANILLO BLANCO",
    "ZQX LAGREIN ROSATO", and names the colour of an estate's wine. Sparkling, dessert and
    alcohol-free wine and grape juice keep theirs: "ZQX SEKT ROSE"."""
    if food not in _COLOURABLE_WINES:
        return food
    colours = _colours_named(tokens)
    return colours.pop() if len(colours) == 1 else food


def _sweet_wine(food: UUID, tokens: tuple[str, ...]) -> UUID:
    """A wine picked late or dried is a dessert wine, whatever its grape: "ZQX WELSCHRIESLING
    BEERENAUSLESE", "ZQX MUSKAT OTTONEL SCHILFWEIN", "ZQX AUSLESE ROSE". Auslese alone also
    names a tea or a coffee blend."""
    if food in _COLOURABLE_WINES and _SWEET_WINE_WORDS.intersection(tokens):
        return _DESSERT_WINE
    return food


def _alcohol_free(food: UUID, tokens: tuple[str, ...]) -> UUID:
    """A wine or spirit that says it holds no alcohol is its alcohol-free kind:
    "ZQX SEKT ALKOHOLFREI", "ZQX GIN 0,0% ALKOHOLFREI", "ZQX ZWEIGELT ZERO"."""
    free = _ALCOHOL_FREE_WORDS.intersection(tokens) or _contains_subseq(tokens, ("alcohol", "free"))
    for drinks, alcohol_free in _ALCOHOL_FREE:
        if food in drinks and (free or (food in _ALL_WINES and "zero" in tokens)):
            return alcohol_free
    return food


def _wine_by_label(tokens: tuple[str, ...], hits: set[UUID]) -> UUID | None:
    """The wine a label names when no grape or region decides it: "ZQX ROSSO DOC",
    "ZQX GRAND CRU CLASSE" (red), "ZQX BORDEAUX BLANC" (white), "ZQX ROSATO". A label that
    names no one colour is a wine: "ZQX CUVEE DAC", "ZQX MERLOT CHARDONNAY"."""
    grapes = hits & _STILL_WINES
    if hits - _FLAVORS - grapes:
        return None
    red = any(_contains_subseq(tokens, label) for label in _RED_LABELS)
    both = any(_contains_subseq(tokens, label) for label in _BOTH_COLOURS)
    colours = _colours_named(tokens)
    # Rosé on its own is a wine; red and white are also a sausage's or a tea's colour.
    labelled = red or both or grapes or _ROSE_WINE in colours or _WINE_LABELS.intersection(tokens)
    if not (labelled or (colours and _SHARED_LABELS.intersection(tokens))):
        return None
    if colours:
        return colours.pop() if len(colours) == 1 else _WINE
    return _RED_WINE if red and not both and not grapes else _WINE


_GRAPES = built_in_food_id("grapes")
# The juice of each fruit or vegetable that has one.
_JUICE_OF_PRODUCE = (
    ("apple_juice", "apples"),
    ("orange_juice", "oranges"),
    ("grape_juice", "grapes"),
    ("cherry_juice", "cherries"),
    ("lemon_juice", "lemons limes"),
    ("apricot_juice", "apricots"),
    ("mango_juice", "mango"),
    ("peach_juice", "peaches"),
    ("pear_juice", "pears"),
    ("strawberry_juice", "strawberries"),
    ("pineapple_juice", "pineapple"),
    ("banana_juice", "bananas"),
    ("carrot_juice", "carrots"),
    ("tomato_juice", "tomatoes"),
    ("beetroot_juice", "beetroot"),
)
_JUICES = _ids(" ".join(juice for juice, _ in _JUICE_OF_PRODUCE) + " multivitamin_juice") | {_JUICE}
# A juice, lemonade or fruit drink names the flavour that has a food of its own:
# "ZQX FRUCHTSAFT APFEL" is apple juice, a soda maker's "ZQX ORANGE" orange soda.
_FLAVOURED = {
    drink: {
        built_in_food_id(flavour): built_in_food_id(food)
        for food, flavours in kinds
        for flavour in flavours.split()
    }
    for drink, kinds in (
        (_JUICE, _JUICE_OF_PRODUCE),
        (
            built_in_food_id("fruit_soda"),
            (("orange_soda", "oranges"), ("lemon_soda", "lemons limes")),
        ),
    )
}
# A shot is a small juice: "ZQX INGWER-APFEL SHOT".
_JUICE_WORDS = frozenset(words("saft fruchtsaft direktsaft nektar fruchtnektar"))
_JUICE_ENDINGS = ("saft", "nektar", "shot", "juice")
_PRODUCE = frozenset({"fruit", "vegetables"})
# What a juice is pressed from or spiced with: "ZQX SHOT ANANAS & KURKUMA".
_JUICED = _PRODUCE | {"nuts_dried_fruit", "antipasti", "spices"}
_WATER = built_in_food_id("water")
_SPRITZER = built_in_food_id("apple_spritzer")
_LEMON_JUICE = built_in_food_id("lemon_juice")
_CITRUS = _ids("lemons limes")


@cache
def _drinks_made_from() -> tuple[tuple[UUID, frozenset[UUID]], ...]:
    """Each drink that names a title alongside the drinks it is made from or tastes of."""
    drinks = frozenset(food for food, kind in _food_kinds().items() if kind == "drinks")
    # What a cocktail or premix is made of besides its spirit: "ZQX WHISKEY COLA LONGDRINK".
    mixers = drinks - _ids("alcohol_free_wine alcohol_free_spirit")
    produce = frozenset(food for food, kind in _food_kinds().items() if kind in _PRODUCE)
    # "ZQX SCHOKO MARONI LIKOER", "ZQX MOHN-EIERLIKOER".
    nuts = frozenset(food for food, kind in _food_kinds().items() if kind == "nuts_dried_fruit")
    return (
        # "ZQX SIRUP APERITIVO", "ZQX MOJITO SIRUP".
        (built_in_food_id("syrup"), drinks | _ids("sugar liqueur mixed_drink")),
        # "ZQX SMOOTHIE FLOTTE KAROTTE", "ZQX SMOOTHIE & WATER".
        (built_in_food_id("smoothie"), produce | _JUICES | _ids("water")),
        (built_in_food_id("punch"), _SPIRITS | _JUICES | _ALL_WINES | _ids("cake")),
        (built_in_food_id("mixed_drink"), _SPIRITS | _ALL_WINES | mixers | _ids("liqueur")),
        (
            built_in_food_id("liqueur"),
            _SPIRITS | nuts | _ids("biscuits coffee cocoa cream eggs"),
        ),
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
        # A juice beside the word for any juice: "ZQX DIREKTSAFT ORANGENSAFT".
        *((juice, frozenset({_JUICE})) for juice in _JUICES - {_JUICE}),
        # A spirit made with wine or grain, or a vodka whose brand holds "Brand":
        # "ZQX VELTLINER GIN", "ZQX RICE VODKA", "ZQX BISON BRAND VODKA".
        *(
            (spirit, mixers | _ALL_WINES | _SPIRIT_GRAINS | {_SCHNAPPS})
            for spirit in _SPIRITS - {_SCHNAPPS}
        ),
    )


_HYPHEN = re.compile(r"\s*-\s*")
_WORD_END = re.compile(r"[^\W\d_]+$")
_WORD_START = re.compile(r"[^\W\d_]+")


def _join_hyphenated(name: str) -> str:
    """Two words split by a hyphen that spell one name are that word: "ZQX KAMILLEN-TEE" is
    Kamillentee, "ZQX PUNSCH -KRAPFEN" a Punschkrapfen. A mix names no one food:
    "ZQX BEEREN-MISCHUNG", and the flour a bread names its origin by is no part of the bread:
    "ZQX LANDBROT - MEHL AUS OESTERREICH"."""
    joined, *rest = _HYPHEN.split(name)
    if _produce_list(joined, rest):
        return name
    for part in rest:
        left, right = _WORD_END.search(joined), _WORD_START.match(part)
        claim = tuple(words(part)[:2]) == _FLOUR_CLAIM
        if left and right and not claim and _joins_after(joined, left.group(), right.group()):
            joined += part
        else:
            joined += "-" + part
    return joined


def _produce_list(first: str, rest: list[str]) -> bool:
    """Kinds of produce and nothing else are a list, which a juice reads as a mix: "ZQX
    ORANGE-KAROTTE-ZITRONE", though "ZQX KAROTTEN-SELLERIE-SALAT" is one salad."""
    ends = [_WORD_END.search(first), *(_WORD_START.match(part) for part in rest)]
    return bool(rest) and all(
        end is not None
        and (food := _stem_food(fold(end.group()))) is not None
        and _food_kinds()[food] in _PRODUCE
        for end in ends
    )


def _joins_after(joined: str, left: str, right: str) -> bool:
    """A word of a two-word name before the hyphen stays apart: "ZQX GRUENER VELTLINER-SEKT". So
    do a single letter, "ZQX H-SCHOKOMILCH", an ingredient, "ZQX KOKOS-HAFER-GRUENTEE", and two
    words whose compound reads as another food: "ZQX ERDBEER-EIS" is no Reis."""
    word = fold(left + right)
    if word.endswith("mischung"):
        return False
    before = re.findall(r"[^\W\d_]+", joined)[-2:-1]
    if before and (fold(before[0]), fold(left)) in _names():
        return False
    if (word,) in _names():
        return _joins(left, right, word)
    if len(left) == 1 or fold(left) in _INGREDIENT_WORDS | _PROTEIN_WORDS:
        return False
    right_food = _names().get((fold(right),))
    if right_food is not None and _compound_food(word, allow_flavors=True) != right_food:
        return False
    return _joins(left, right, word)


def _joins(left: str, right: str, word: str) -> bool:
    """A compound names its last part: "ZQX SEMMEL-BROT" is a loaf, "ZQX BRIOCHE-KIPFERL" a
    croissant, "ZQX SHIITAKE-PESTO" a pesto. A cut, a spice word or a drink after the hyphen
    keeps both words, and so does a two-word name: "ZQX RIBEYE-STEAK", "ZQX BUTTER-CHICKEN"."""
    if (word,) in _names():
        return True
    left, right = fold(left), fold(right)
    right_food = _names().get((fold(right),))
    if right_food is not None and _food_kinds()[right_food] == "spices":
        return False
    if (
        left in _QUALIFIERS
        or right in _CUTS
        or right.endswith(_CUT_ENDINGS)
        or right in _SPICE_MODIFIERS
        or right.endswith(_SPICE_COMPOUND_SUFFIXES)
        or (left, right) in _names()
    ):
        return False
    food = _compound_food(word, allow_flavors=False)
    return food is not None and _food_kinds()[food] not in _DRINK_KINDS


_PACKED_IN = frozenset(words("in im mit"))
_PACKINGS = _JUICES | _ALL_WINES | _ids("syrup sauce_mix")


def _packed_from(core: tuple[str, ...], found: list[UUID | None]) -> int:
    """Where the juices, syrups, gravies and wines a food is packed in or made with start:
    after `in`, `im` or `mit`, or anywhere beside a canned food or fish."""
    if any(food and _food_kinds()[food] in ("canned", "fish") for food in found):
        return 0
    return next((i for i, word in enumerate(core) if word in _PACKED_IN), len(core))


def _flavours_named(tokens: tuple[str, ...]) -> set[UUID]:
    """The foods a drink's words name as its flavours, a fruit also in the singular: "ZQX KIRSCHE
    BANANE". Elsewhere a singular fruit is the fruit's own flavour: "ZQX JOGHURT KIRSCHE"."""
    names = _names()
    return {
        food
        for word in tokens
        if (food := names.get((word,)) or names.get((word + "n",))) is not None
    }


def _kinds_named(tokens: tuple[str, ...], kinds: dict[UUID, UUID]) -> set[UUID]:
    """The drinks of the flavours that the title's words name."""
    return {kinds[food] for food in _flavours_named(tokens) if food in kinds}


def _flavoured(drink: UUID, tokens: tuple[str, ...]) -> UUID:
    """The drink of the one flavour a title names that has a drink of its own:
    "ZQX SAFT ORANGE" (orange juice), "ZQX LIMO ZITRONE" (lemon soda)."""
    if (kinds := _FLAVOURED.get(drink)) is None:
        return drink
    named = _kinds_named(tokens, kinds)
    # A juice of two fruits is no juice of either: "ZQX MANGO-MARACUJA".
    if drink == _JUICE:
        categories = _food_kinds()
        if any(
            categories[food] in _JUICED and food not in kinds for food in _flavours_named(tokens)
        ):
            return drink
    return named.pop() if len(named) == 1 else drink


def _juice_of(core: tuple[str, ...], hits: set[UUID]) -> UUID | None:
    """A juice word beside fruits or vegetables names the juice of the one that has one, or a
    fruit juice: "ZQX FRUCHTSAFT APFEL NATURTRUEB", "ZQX APFEL-HOLUNDERSAFT",
    "ZQX NEKTAR MARILLE", "ZQX SAFT TOMATE". Juice with water is a spritzer:
    "ZQX SAFT & WASSER APFEL"."""
    juices = hits & _JUICES
    # A grape variety names the grapes a juice is pressed from: "ZQX TRAUBENSAFT ZWEIGELT".
    produce = {_GRAPES if food in _STILL_WINES else food for food in hits - juices}
    if not produce or (not juices and not any(word.endswith(_JUICE_ENDINGS) for word in core)):
        return None
    if _WATER in produce:
        return _SPRITZER
    kinds = _FLAVOURED[_JUICE]
    if any(
        food not in _FLAVORS and food not in kinds and _food_kinds()[food] not in _JUICED
        for food in produce
    ):
        return None
    # The one juice its words name: "ZQX ROTE RUEBEN SAFT", "ZQX SAUERKRAUT DIREKT GEPRESST",
    # "ZQX ORANGENSAFT MANGO", but "ZQX APFEL-ROTE RUEBEN SAFT" and "ZQX APFEL-WEICHSELSAFT"
    # are fruit juices.
    named = (juices - {_JUICE}) | _kinds_named(core, kinds)
    named |= {kinds[food] for food in produce if food in kinds}
    # Lemon juice is a lemon's or lime's alone: "ZQX SHOT INGWER LIMETTE" is a fruit juice.
    if named == {_LEMON_JUICE} and produce - _CITRUS:
        return _JUICE
    # A fruit without a juice of its own makes a juice of two: "ZQX MANGO-MARACUJA SAFT".
    if len(named) == 1 and all(
        food in kinds or (food in _FLAVORS and _food_kinds()[food] not in _PRODUCE)
        for food in produce
    ):
        return named.pop()
    return _JUICE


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
    # A juice in a beer flavours it: "ZQX ORANGENSAFT BIER".
    if _BEER in hits and others and others <= _JUICES:
        return _BEER
    if _BEER in hits and len(others) == 1:
        other = next(iter(others))
        # A beer's own name can hold a spirit: "ZQX FREIGEIST".
        if _food_kinds()[other] in ("drinks", "alcohol") and other not in _SPIRITS:
            return other
    return None


_SPICE_MODIFIERS = frozenset(
    words("""
        gemahlen gerebelt ganz ganze ganzer granuliert getrocknet getrocknete gewuerz
        gewuerzmischung gewuerzzubereitung ground whole dried seasoning
    """)
)
# Modifiers that say how a spice is sold but just as often how a bird, a fish or a fruit is:
# "ZQX PFEFFER GANZ" is a spice, "ZQX ENTE GANZ" and "ZQX MANGO GETROCKNET" are none.
_WEAK_SPICE_MODIFIERS = frozenset(words("ganz ganze ganzer getrocknet getrocknete whole dried"))
_SEASONINGS = frozenset(words("gewuerz gewuerzmischung gewuerzzubereitung seasoning"))
_MIX_WORDS = frozenset(words("gewuerzmischung gewuerzzubereitung seasoning"))
_MIX_MARKERS = frozenset(words("fix basis"))
_SAUCE_MIX = built_in_food_id("sauce_mix")
_UNMIXED = frozenset({"cereal", "dairy", "baking", "drinks", "alcohol"})
_SEASONED = frozenset({"spices", "sauces", "antipasti", "coffee_tea", "sweets"})
_SEASONING_MIX = built_in_food_id("seasoning_mix")
# A spice house sells spices, seeds, baking spices and stock; anything else of its is a blend.
_SPICE_HOUSE_KINDS = frozenset({"spices", "nuts_dried_fruit", "baking", "soups"})
_PUNCH = built_in_food_id("punch")
_DRINK_SEASONINGS = _SEASONINGS | {"fix"}
_UNGROUND = frozenset({"drinks", "alcohol"})
_FLAVOURED_BY_DRINK = frozenset(
    {"sweets", "sauces", "cold_cuts", "ice_cream", "cake", "bread", "desserts", "spreads", "snacks"}
)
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
    ("ingwer",): "ground_ginger",
    ("basilikum",): "dried_basil",
    ("petersilie",): "dried_parsley",
    ("dill",): "dried_dill",
    ("dillspitzen",): "dried_dill",
    ("minze",): "dried_mint",
    ("gruene", "minze"): "dried_mint",
    ("pfefferminze",): "dried_mint",
    ("liebstoeckel",): "lovage",
    ("liebstoeckl",): "lovage",
    ("kerbel",): "chervil",
    ("senfkoerner",): "mustard_seeds",
    ("senfkoerner", "gelb"): "mustard_seeds",
    ("fenchel",): "fennel_seeds",
    ("sumachfruechte",): "sumac",
    ("chilis",): "chili_powder",
    ("chilischoten",): "chili_powder",
    ("peperoncini",): "chili_powder",
    ("jalapeno",): "chili_powder",
    ("birdseye",): "chili_powder",
    ("korianderblaetter",): "coriander_spice",
    ("knoblauchscheiben",): "garlic_powder",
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


def _juice_compound(word: str) -> UUID | None:
    """The juice of the fruit or vegetable a juice compound starts with: "ZQX KAROTTENSAFT",
    "ZQX ORANGENNEKTAR", "ZQX BLUTORANGENSAFT"."""
    if not word.endswith(_JUICE_ENDINGS):
        return None
    names = _names()
    kinds = _FLAVOURED[_JUICE]
    for offset in range(len(word) - len("saft") - 4, -1, -1):
        stem = word[offset:].removesuffix("saft").removesuffix("nektar")
        if len(stem) > 3 and (food := names.get((stem,))) is not None and food in kinds:
            return kinds[food]
    return None


def _names_label(tokens: tuple[str, ...], label: tuple[str, ...]) -> bool:
    """A label's words written as one compound are the label: "ZQX MOLKE-RIEGEL"."""
    return _contains_subseq(tokens, label) or (len(label) > 1 and "".join(label) in tokens)


def _heads_compound(tokens: tuple[str, ...], label: tuple[str, ...]) -> bool:
    return len(label) == 1 and len(label[0]) >= 5 and any(t.endswith(label[0]) for t in tokens)


_SOUP = built_in_food_id("soup")
_STOCK_CUBES = built_in_food_id("stock_cubes")
_CUBES = frozenset(words("wuerfel"))
_SALAD = "salat"
_BLEND_ENDINGS = ("gewuerz", "gewuerzmischung", "gewuerzsalz")
_DELI_SALAD = built_in_food_id("deli_salad")
_MIXED_SALAD = built_in_food_id("mixed_salad")
_PICKLES = built_in_food_id("pickles")
_EGGS = built_in_food_id("eggs")
_POTATOES = built_in_food_id("potatoes")
_POTATO_SALAD = built_in_food_id("potato_salad")
_LEAVES = _ids("rocket iceberg_lettuce butterhead_lettuce romaine_lettuce lambs_lettuce spinach")
_SALAD_FOODS = frozenset({_DELI_SALAD, _PICKLES, _POTATO_SALAD})
_DELI_SALAD_KINDS = frozenset({"fish", "meat", "cold_cuts", "grains_pasta"})
_LEAF_SALADS = frozenset(words("misch jung endivien wildkraeuter spezial batavia frisee"))
_PICKLED_SALADS = frozenset(words("paprika puszta pussta rohkost rueben"))
_DELI_SALAD_WORDS = frozenset(words("gefluegel makrelen ochsenmaul meeresfruechte meeresfruecht"))


def _salad_of(stem: str) -> UUID | None:
    """A salad is named by what is in it: fish, meat, egg, pasta or a tin make a deli salad, a
    vegetable a pickled one, and leaves a salad mix: "ZQX HERINGSSALAT", "ZQX FISOLENSALAT",
    "ZQX JUNGSALAT". A salad of one leaf is that leaf: "ZQX RUCOLA-SALAT"."""
    if stem in _LEAF_SALADS:
        return _MIXED_SALAD
    if stem in _PICKLED_SALADS:
        return _PICKLES
    if stem in _DELI_SALAD_WORDS:
        return _DELI_SALAD
    food = _stem_food(stem) or (_stem_food(stem[:-1]) if stem.endswith("s") else None)
    if food is None:
        return None
    if food in _LEAVES or food == _POTATO_SALAD:
        return food
    if food == _POTATOES:
        return _POTATO_SALAD
    kind = _food_kinds()[food]
    if food == _EGGS or kind in _DELI_SALAD_KINDS or kind == "canned":
        return _DELI_SALAD
    return _PICKLES if kind == "vegetables" else None


def _compound_food(word: str, *, allow_flavors: bool) -> UUID | None:
    names = _names()
    if word in _NOT_COMPOUNDS or word.endswith(_SURNAME_ENDINGS):
        return None
    # A word that is a food's whole name has no head noun of its own: "ZQX KNOBLAUCH" is no leek.
    if (word,) in names:
        return None
    # A fruit's spritzer is a fruit spritzer, a bare one a wine spritzer: "ZQX MARILLENSPRITZER".
    if word.endswith("spritzer") and len(word) > len("spritzer") + 2:
        return _SPRITZER
    if (juice := _juice_compound(word)) is not None:
        return juice
    # Try the longest catalog ending first (German compound head noun).
    for offset in range(3, len(word) - 2):
        tail = word[offset:]
        if len(tail) < 5 and tail not in _SHORT_COMPOUND_HEADS:
            continue
        food = names.get((tail,))
        if food == _CRISPS and (made_of := _chips_made_of(word[:offset])) is not None:
            return made_of
        if food is not None and (allow_flavors or food not in _FLAVORS):
            return food
    # A strudel is a cake when fruit, curd or nuts fill it and its filling otherwise:
    # "ZQX ERDBEERSTRUDEL", "ZQX SPINATSTRUDEL".
    if word.endswith(_STRUDEL) and len(word) > len(_STRUDEL) + 2:
        filling = _stem_food(word[: -len(_STRUDEL)])
        if filling is not None and (
            filling in _DAIRY_FILLINGS or _food_kinds()[filling] in _STRUDEL_FILLINGS
        ):
            return _CAKE
        if filling is not None and (allow_flavors or filling not in _FLAVORS):
            return filling
    if word.endswith(_SALAD) and len(word) > len(_SALAD) + 2:
        return _salad_of(word[: -len(_SALAD)])
    # A fruit juice the catalog has no name for: "ZQX HOLUNDERSAFT".
    if word.endswith(_JUICE_ENDINGS) and len(word) > len("nektar") + 2:
        return _JUICE
    # Handle "<cheese>scheiben" compounds such as "GOUDASCHEIBEN".
    if word.endswith("scheiben") and len(word) > 10:
        stem = word[: -len("scheiben")]
        if (food := names.get((stem,))) is not None and (allow_flavors or food not in _FLAVORS):
            return food
    return None


# A cheese the catalog has no name for is a semi-hard cheese, Austria's everyday cheese:
# "ZQX BIERKAESE TRUEFFEL", "ZQX BERGSTEIGERKAS".
_CHEESE_WORDS = ("kaese", "kaes", "kas")
_CHEESE_STYLE_WORDS = words("nach fuer aus")
_SEMI_HARD_CHEESE = built_in_food_id("semi_hard_cheese")
_ICE_CREAM = built_in_food_id("ice_cream")
_CHEESE_SLICED = built_in_food_id("cheese_sliced")
_PRESERVED = {
    built_in_food_id(fresh): built_in_food_id(preserved)
    for fresh, preserved in (("mushrooms", "canned_mushrooms"), ("cucumber", "pickles"))
}
_PRESERVING = frozenset(words("oel essig"))


def _generic_food(word: str, *, among: tuple[str, ...] = (), at: int = 0) -> UUID | None:
    """Among other words (`word` is `among[at]`) a bare "Käse" names the product only when it
    leads the name or a style follows it: "ZQX KAESE FUER DEN OFEN", "ZQX KAESE NACH
    HOLLAENDISCHER ART", but "ZQX CHIPS KAESE" and "ZQX BUREK MIT KAESE" are flavoured with it."""
    if len(among) > 1 and word in _CHEESE_WORDS:
        styled = at + 1 < len(among) and among[at + 1] in _CHEESE_STYLE_WORDS
        if at > 0 and not styled:
            return None
    if len(word) < 7 and word not in _CHEESE_WORDS:
        return None
    return _SEMI_HARD_CHEESE if word.endswith(_CHEESE_WORDS) else None


def _resolve_spice_core(core: tuple[str, ...]) -> UUID | None:
    if not core:
        return None
    names = _names()
    food_cats = _food_kinds()
    for candidate in (core, tuple(word for word in core if word not in _QUALIFIERS)):
        if not candidate:
            continue
        if (food := names.get(candidate)) is not None and food_cats.get(food) == "spices":
            return food
        if (key := _SPICE_DISAMBIGUATION_KEYS.get(candidate)) is not None:
            return built_in_food_id(key)
    return None


def _spice_among(core: tuple[str, ...]) -> UUID | None:
    """One spice among other words names it: "ZQX ZIMT GANZ" from an unknown brand,
    "ZQX PFEFFER BUNT GANZ"."""
    names = _names()
    food_cats = _food_kinds()
    spices: set[UUID] = set()
    for n in (2, 1):
        for i in range(len(core) - n + 1):
            part = core[i : i + n]
            if (key := _SPICE_DISAMBIGUATION_KEYS.get(part)) is not None:
                spices.add(built_in_food_id(key))
            elif (food := names.get(part)) is not None and food_cats.get(food) == "spices":
                spices.add(food)
    return spices.pop() if len(spices) == 1 else None


def _spice_from_tokens(tokens: tuple[str, ...]) -> tuple[UUID | None, bool]:
    """Match a spice phrase to an active spice food, or report an unmatched spice hint. A
    seasoning that comes with a food names no spice: "ZQX DORADE MIT GRILLGEWUERZ"."""
    head = tokens[: next((i for i, word in enumerate(tokens) if i and word in _JOINS), None)]
    if not any(word in _SPICE_MODIFIERS for word in head):
        # A "-gewürz" compound seasons the dish it names: "ZQX BRATAPFELGEWUERZ".
        if len(tokens) == 1 and tokens[0].endswith(_SPICE_COMPOUND_SUFFIXES):
            return _SEASONING_MIX, True
        return None, False
    core = tuple(word for word in tokens if word not in _SPICE_MODIFIERS)
    if (spice := _resolve_spice_core(core)) is not None:
        return spice, True
    # Ground coffee is no spice: "ZQX KAFFEE GEMAHLEN", and nothing dried or ground is a
    # drink. A seasoning for a dish is a seasoning mix: "ZQX PIZZA GEWUERZ", but
    # "ZQX GEWUERZ KETCHUP" is ketchup.
    food = _food_from_tokens(core, allow_flavors=False)
    # Seeds and nuts whole or ground are no spice either: "ZQX LEINSAMEN GANZ".
    if food is None and (seed := _food_from_tokens(core, allow_flavors=True)) is not None:
        food = seed if _food_kinds()[seed] in ("nuts_dried_fruit", "canned") else None
        # A seasoning of fruit or vegetables is a seasoning mix: "ZQX GEWUERZMISCHUNG
        # AVOCADO MIX".
        if _SEASONINGS & set(tokens) and food is None:
            return _SEASONING_MIX, True
    if food is not None:
        kind = _food_kinds()[food]
        if _SEASONINGS & set(tokens):
            return (None, False) if kind in _SEASONED else (_SEASONING_MIX, True)
        if kind not in _UNGROUND:
            return None, False
    # A seasoning mix names the dish it is for, not a spice in it:
    # "ZQX GEWUERZMISCHUNG KNOBLAUCH UND SHRIMP".
    if _MIX_WORDS & set(tokens):
        return _SEASONING_MIX, True
    if (spice := _spice_among(core)) is not None:
        return spice, True
    # Whole or dried names a spice only beside one: "ZQX ENTE GANZ" is none.
    if _SPICE_MODIFIERS.intersection(tokens) <= _WEAK_SPICE_MODIFIERS:
        return None, False
    # A seasoning named after its dish or cuisine is a seasoning mix: "ZQX MASALA GEWUERZ".
    return (_SEASONING_MIX if _SEASONINGS.intersection(tokens) else None), True


def _spice_named(tokens: tuple[str, ...]) -> UUID | None:
    """A spice that a brand of many foods sells by how it is ground or dried, which bare names
    a flavour: "ZQX PFEFFER SCHWARZ GANZ", but not "ZQX PFEFFER" alone."""
    return _spice_from_tokens(tokens)[0]


# Dried fruit is no fresh fruit: "ZQX MARILLEN GETROCKNET", "ZQX MANGO GEFRIERGETROCKNET".
# Smoked, grilled or sliced poultry breast is a cold cut: "ZQX PUTEN SCHWARZWAELDER",
# "ZQX HUEHNERBRUST GEGRILLT", "ZQX SCHWARZE PUTE".
_COOKED_WORDS = frozenset(words("schwarzwaelder schwarze farmer aufschnitt"))
# A whole bird is grilled or smoked as often as its breast is, and a schnitzel is cut raw:
# "ZQX 1/2 HENDL GEGRILLT", "ZQX HAEHNCHENSCHNITZEL GESCHNITTEN".
_COOKED_BREAST_WORDS = frozenset(
    words(
        "geraeuchert geraeucherte gegrillt gegrillte gebraten gebratene gekocht gekochte"
        " geschnitten"
    )
)
_VEGGIE_SCHNITZEL = built_in_food_id("veggie_schnitzel")
_VEGGIE_PIECES = built_in_food_id("veggie_pieces")
_FROZEN_CHICKEN = built_in_food_id("frozen_chicken")
_POULTRY_SLICES = {
    built_in_food_id(fresh): built_in_food_id(sliced)
    for fresh, sliced in (("turkey_breast", "turkey_slices"), ("chicken_breast", "chicken_slices"))
}


_SALADS = frozenset(words("salat salate"))


def _split_compound(core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """A closing `Salat` heads a compound with an earlier word: "ZQX KARTOFFEL-MAYO-SALAT" is a
    potato salad, and "ZQX PUSZTA SALAT" a Pusztasalat."""
    if len(core) < 2 or core[-1] not in _SALADS:
        return None
    names = _names()
    compounds = {food for word in core[:-2] if (food := names.get((word + core[-1],))) is not None}
    if compounds:
        return compounds.pop() if len(compounds) == 1 else None
    return _salad_of(core[-2])


def _dish_after_marker(core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """A base or fix for the dish after it is a sauce mix: "ZQX FIX FUER RAHMSCHNITZEL",
    "ZQX BASIS GULASCH". A base of a breakfast, a cream or a drink is that food: "ZQX BASIS
    GRANOLA", "ZQX SAHNE BASIS", and a fix after a food or before what it comes with is that
    food: "ZQX POLENTA FIX", "ZQX GELIER FIX MIT AGAR"."""
    marker = next((i for i, word in enumerate(core) if word in _MIX_MARKERS), None)
    if marker is None or marker + 1 == len(core) or core[marker + 1] in _JOINS:
        return None
    food_cats = _food_kinds()
    before = [food for food in found[:marker] if food is not None]
    after = [food for food in found[marker + 1 :] if food is not None]
    if after and all(food_cats[food] in _UNMIXED for food in after):
        return None
    if not after and before:
        return None
    mixes = {food for food in after if food_cats[food] == "mixes"}
    return mixes.pop() if len(mixes) == 1 else _SAUCE_MIX


_SPREAD_WORDS = ("aufstrich", "aufstriche")
_SAVOURY_SPREAD = built_in_food_id("veggie_spread")
_JAM = built_in_food_id("jam")
_CHOCOLATE_SPREAD = built_in_food_id("chocolate_spread")
_SWEET_SPREADS = ("nougat", "schoko", "kakao", "haselnuss")


def _spread_of(core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """A spread is the product, whatever it is made of: "ZQX AUFSTRICH KUERBISKERN" and "ZQX
    THUNFISCH-AUFSTRICH" are savoury spreads, "ZQX BIRNEN AUFSTRICH" is jam. A spread that comes
    with another food is not: "ZQX WEICHES BROETCHEN MIT EIAUFSTRICH"."""
    end = next((i for i, word in enumerate(core) if i and word in _JOINS), len(core))
    spread = next((i for i in range(end) if core[i].endswith(_SPREAD_WORDS)), None)
    if spread is None:
        return None
    if found[spread] not in (None, _SAVOURY_SPREAD):
        return found[spread]
    food_cats = _food_kinds()
    # A roll sold with a spread is a roll: "ZQX EIAUFSTRICH PER PARTYBROETCHEN".
    if any(food is not None and food_cats[food] == "bread" for food in found):
        return None
    names = _names()
    stem = re.sub(r"(aufstrich|aufstriche)$", "", core[spread])
    made_of = [_stem_food(stem)] if stem else []
    # A cheese spread is that cheese: "ZQX FRISCHKAESEAUFSTRICH KRAEUTER".
    if made_of and made_of[0] is not None and food_cats[made_of[0]] == "cheese":
        return made_of[0]
    others = {
        food
        for food in [*found[:end], *made_of, *(names.get(pair) for pair in pairwise(core[:end]))]
        if food not in (None, _SAVOURY_SPREAD)
    }
    if len(spreads := {food for food in others if food_cats[food] == "spreads"}) == 1:
        return spreads.pop()
    if any(word.startswith(_SWEET_SPREADS) for word in core):
        return _CHOCOLATE_SPREAD
    fruit = [_stem_food(word) for word in core[:end] if word != core[spread]] + made_of
    if (
        (not stem or made_of[0] is not None)
        and any(fruit)
        and all(food_cats[food] == "fruit" for food in fruit if food is not None)
    ):
        return _JAM
    return _SAVOURY_SPREAD


def _stem_food(stem: str) -> UUID | None:
    """The food a compound's first part names: "himbeer", "marillen", "erdbeer"."""
    names = _names()
    for word in (stem, stem + "en", stem + "n", stem + "e"):
        if (food := names.get((word,)) or _compound_food(word, allow_flavors=True)) is not None:
            return food
    return None


_GRATED_CHEESE = built_in_food_id("grated_cheese")
_QUARK = built_in_food_id("quark")
_CHEESE_SEASONINGS = _ids("eggs leek garlic onions chives horseradish chili")


def _seasoned_cheese(hits: set[UUID]) -> UUID | None:
    """Herbs, garlic or egg season a cheese, and a grated cheese names its kind:
    "ZQX STREICHKAESE BAERLAUCH", "ZQX EI STREICHKAESE", "ZQX EMMENTALER REIBKAESE"."""
    food_cats = _food_kinds()
    cheeses = {food for food in hits if food_cats[food] == "cheese" or food == _QUARK}
    if len(cheeses) == 2 and _GRATED_CHEESE in cheeses and hits == cheeses:
        return _GRATED_CHEESE
    seasonings = hits - cheeses
    if len(cheeses) != 1 or not seasonings:
        return None
    if all(
        food in _CHEESE_SEASONINGS or food_cats[food] in ("fresh_herbs", "spices")
        for food in seasonings
    ):
        return cheeses.pop()
    return None


def _contains_name(tokens: tuple[str, ...], food: UUID, n: int) -> bool:
    names = _names()
    return any(names.get(tokens[i : i + n]) == food for i in range(len(tokens) - n + 1))


_STRUDEL_FILLINGS = frozenset({"fruit", "nuts_dried_fruit", "sweets", "spreads"})
_DAIRY_FILLINGS = _ids("quark butter cream")
_STRUDEL = "strudel"
_CAKE_FLAVOURED = ("creme", "dessert", "joghurt", "jogurt")
_CAKE_NOUNS = ("kuchen", "torte")


def _cake_flavoured(core: tuple[str, ...]) -> bool:
    """A cream or yoghurt tastes of a cake, "ZQX TOPFENCREME CHEESECAKE", unless a plain cake
    noun names the cake: "ZQX JOGHURT RUEHRKUCHEN", though Lebkuchen is a flavour too."""
    return any(word.endswith(_CAKE_FLAVOURED) for word in core) and not any(
        word.endswith(_CAKE_NOUNS) and word != "lebkuchen" for word in core
    )


_CAKE = built_in_food_id("cake")


def _filled_pastry(hits: set[UUID], core: tuple[str, ...]) -> UUID | None:
    """Fruit, curd or butter fill a pastry: "ZQX TOPFEN HEIDELBEERSTRUDEL", "ZQX BUTTER
    APFELSTRUDEL", "ZQX STRUDEL DI MELE"."""
    if _cake_flavoured(core):
        return None
    food_cats = _food_kinds()
    pastries = {food for food in hits if food_cats[food] == "cake"}
    if not pastries and _STRUDEL in core and hits:
        pastries = {_CAKE}
    if len(pastries) != 1 or not all(
        food in _FLAVORS or food in _DAIRY_FILLINGS or food_cats[food] in _STRUDEL_FILLINGS
        for food in hits - pastries
    ):
        return None
    return pastries.pop()


_BAR = "riegel"
_PROTEIN_BAR = built_in_food_id("protein_bar")
_CEREAL_BAR = built_in_food_id("cereal_bars")
_CHOCOLATE_BAR = built_in_food_id("chocolate_bar")
_CHOCOLATE = built_in_food_id("chocolate")
_CEREAL_BAR_WORDS = ("muesli", "hafer", "frucht", "nuss", "cereal", "granola", "korn", "dattel")
_CHOCOLATE_WORDS = (
    "schoko",
    "chocolate",
    "choco",
    "karamell",
    "caramel",
    "nougat",
    "marzipan",
    "dubai",
)


def _bar_of(core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """A bar is the product, and its words say which: "ZQX RIEGEL ERDNUSS CRANBERRY" is a cereal
    bar, "ZQX PROTEIN RIEGEL" a protein bar and "ZQX KARAMELL RIEGEL" a chocolate bar."""
    bar = next((i for i, word in enumerate(core) if word.endswith(_BAR)), None)
    if bar is None:
        return None
    # A plain "Riegel" says no more than that it is a bar.
    named = found[bar]
    if named is not None and named != _CEREAL_BAR and _food_kinds()[named] == "sweets":
        return named
    if any("protein" in word for word in core) or _PROTEIN_BAR in found:
        return _PROTEIN_BAR
    food_cats = _food_kinds()
    fillings = {food_cats[food] for food in found if food is not None}
    if any(word.startswith(_CEREAL_BAR_WORDS) or word.endswith(_CEREAL_BAR_WORDS) for word in core):
        return _CEREAL_BAR
    if fillings & {"fruit", "nuts_dried_fruit", "cereal"}:
        return _CEREAL_BAR
    if any(word.startswith(_CHOCOLATE_WORDS) for word in core) or _CHOCOLATE in found:
        return _CHOCOLATE_BAR
    return _CEREAL_BAR


_CRISPS = built_in_food_id("crisps")
_FROZEN_PIZZA = built_in_food_id("frozen_pizza")
_MARGHERITA = "margherita"
_PIZZA_TOPPINGS = frozenset(
    {"meat", "cold_cuts", "fish", "canned", "vegetables", "mushrooms", "sauces"}
)
_CHEWING_GUM = built_in_food_id("chewing_gum")
_LIQUEUR = built_in_food_id("liqueur")
_MILK = built_in_food_id("milk")
_CHIPS = "chips"


def _chips_made_of(stem: str) -> UUID | None:
    """Chips of fruit are the fruit, which `_food_from_tokens` dries, and of chocolate chocolate:
    "ZQX APFELCHIPS", "ZQX ERDBEER CHIPS", "ZQX CHOCO CHIPS"."""
    if stem.startswith(_CHOCOLATE_WORDS):
        return _CHOCOLATE
    for part in (stem, stem.removesuffix("s")):
        if (food := _stem_food(part)) is not None and _food_kinds()[food] == "fruit":
            return food
    return None


_OIL_AND_VINEGAR_ENDINGS = ("oel", "essig")
_OIL_FLAVOURS = frozenset(
    {
        "fruit",
        "vegetables",
        "fresh_herbs",
        "mushrooms",
        "spices",
        "nuts_dried_fruit",
        "drinks",
        "alcohol",
    }
)
_FRUIT_CHIPS_STEMS = frozenset(words("frucht smoothie"))


def _fruit_chips(core: tuple[str, ...]) -> bool:
    return any(
        word.endswith(_CHIPS)
        and (word.removesuffix(_CHIPS) or (core[i - 1] if i else "")) in _FRUIT_CHIPS_STEMS
        for i, word in enumerate(core)
    )


def _chips_of(core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """Chips are the product, whatever seasons them: "ZQX CHIPS KETCHUP", "ZQX KRABBEN CHIPS",
    unless they are of fruit or chocolate. A snack after them names the product: "ZQX CHIPS
    CRACKER"."""
    at = next(
        (i for i, word in enumerate(core) if word.endswith(_CHIPS) and found[i] == _CRISPS), None
    )
    if at is None:
        return None
    food_cats = _food_kinds()
    if at and len(core[at - 1]) > 2 and (made_of := _chips_made_of(core[at - 1])) is not None:
        return made_of
    snacks = [food for food in found[at + 1 :] if food is not None and food_cats[food] == "snacks"]
    return snacks[-1] if snacks else _CRISPS


def _cooked_poultry(tokens: tuple[str, ...]) -> bool:
    if _COOKED_WORDS.intersection(tokens):
        return True
    return bool(_COOKED_BREAST_WORDS.intersection(tokens)) and any("brust" in t for t in tokens)


def _plant_version(food: UUID, tokens: tuple[str, ...]) -> UUID:
    """A vegan meat is its plant version: "ZQX VEGANES FASCHIERTES", "ZQX VEGANE CHICKEN NUGGETS",
    "ZQX VEGANES RIND"."""
    plant_words = _plant_words(tokens)
    if not plant_words:
        return food
    if food in _PLANT_VERSIONS:
        return _PLANT_VERSIONS[food]
    if food == _FROZEN_CHICKEN:
        return _VEGGIE_SCHNITZEL
    category = _food_kinds()[food]
    # Vegetarian cheese is cheese made with vegetarian rennet: "ZQX GOUDA VEGETARISCH".
    if plant_words - _VEGETARIAN_WORDS:
        if food in _PLANT_DAIRY:
            return _PLANT_DAIRY[food]
        if category == "cheese":
            return _PLANT_CHEESE
    return _VEGGIE_PIECES if category == "meat" else food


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
    "ZQX PFLANZENDRINK SOJA" is a Sojadrink, "ZQX KRAEUTERTEE KAMILLE" a Kamillentee. A particle
    modifies nothing: "ZQX TERRE DU MIDI" holds no Duerre."""
    names = _names()
    if len(modifier) < 3:
        return None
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
        ("nut_butter", "peanut_butter almond_butter tahini"),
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
# A biscuit, wafer or gingerbread is dipped in chocolate: "ZQX SCHOKO-BUTTERKEKSE
# VOLLMILCH-SCHOKOLADE".
_CHOCOLATE_COATED = _ids("biscuits waffles cake")
# A spread, sauce, tea, sweet, bread or plant drink names the product, and foods of these kinds
# beside it are what it is made of or filled with: "ZQX BROTAUFSTRICH FETA FEIGE", "ZQX
# TOMATENSAUCE RICOTTA", "ZQX KRAEUTERTEE SALBEI", "ZQX SCHOKORIEGEL VOLLMILCH", "ZQX PISTAZIEN
# CASHEWMUS", "ZQX JOGHURTALTERNATIVE MANDEL", "ZQX TEMPEH SOJABOHNE TERIYAKI", "ZQX TORTELLONI
# RICOTTA SPINAT".
_FILLINGS = frozenset({"dairy", "nuts_dried_fruit", "coffee_tea", "fruit", "vegetables", "spices"})
_CARRIERS: dict[str, frozenset[str]] = {
    "spreads": _FILLINGS
    | {"vegetables", "cheese", "cold_cuts", "meat", "fresh_herbs", "sauces", "canned", "antipasti"}
    | {"plant_protein", "grains_pasta", "fish"},
    "sauces": _FILLINGS
    | {"cheese", "vegetables", "fresh_herbs", "grains_pasta", "meat", "cold_cuts", "spreads"},
    # Dry pasta is filled or coloured: "ZQX CANNELLONI RICOTTA SPINAT".
    "grains_pasta": frozenset({"cheese", "vegetables", "fresh_herbs", "spices", "mushrooms"}),
    "coffee_tea": _FILLINGS - {"coffee_tea"} | {"fresh_herbs"},
    "sweets": _FILLINGS | {"cereal"},
    "snacks": _FILLINGS | {"cereal"},
    "cake": _FILLINGS | {"baking", "desserts"},
    "cereal": _FILLINGS | {"sweets"},
    "bread": _FILLINGS | {"vegetables", "cheese"},
    "ready_meals": frozenset({"grains_pasta", "vegetables", "meat", "fish", "cheese", "spices"})
    | {"plant_protein", "canned", "sauces", "cold_cuts", "bread", "mushrooms", "fresh_herbs"}
    | {"dairy"},
    # A dessert or an ice cream tastes of a sweet or a cake: "ZQX PUDDINGPULVER SCHOKOLADE",
    # "ZQX TIRAMISU EIS". A frozen dish is topped or filled: "ZQX ROESTI BERGKAESE".
    "desserts": _FILLINGS | {"sweets", "cake"},
    "ice_cream": _FILLINGS | {"sweets", "cake", "desserts"},
    # A frozen fish dish names its fish: "ZQX SCHLEMMERFILET BROKKOLI MIT SEELACHS".
    "frozen": frozenset({"vegetables", "fresh_herbs", "spices", "mushrooms", "sauces", "fish"}),
    "plant_protein": frozenset({"vegetables", "fresh_herbs", "spices", "nuts_dried_fruit"})
    | {"canned", "sauces"},
    "plant_milk": frozenset({"nuts_dried_fruit", "fruit", "spices", "coffee_tea"}),
    # Seeds and nuts are roasted with a spice: "ZQX KUERBISKNABBERKERNE ZIMT".
    "nuts_dried_fruit": frozenset({"spices"}),
    "dairy": frozenset({"coffee_tea", "canned"}),
    # A tin of fish is in a sauce or with vegetables: "ZQX HERINGSFILETS SENF CREME".
    "canned": frozenset({"sauces", "spices", "fresh_herbs", "vegetables", "nuts_dried_fruit"}),
    # A vegetable pan holds potatoes, mushrooms or cream: "ZQX GEMUESE PFANNE KARTOFFEL".
    "frozen_produce": frozenset({"vegetables", "mushrooms", "fresh_herbs", "spices", "dairy"}),
    # A cheese is rolled in herbs or nuts or eaten with fruit: "ZQX FRISCHKAESE ANANAS/MANDEL".
    "cheese": frozenset({"fruit", "nuts_dried_fruit", "spices", "fresh_herbs", "vegetables"})
    | {"mushrooms", "fish"},
    "fresh_pasta": frozenset({"cheese", "vegetables", "mushrooms", "meat", "cold_cuts", "fish"})
    | {"dairy", "fresh_herbs", "spices", "nuts_dried_fruit", "sauces", "fruit", "sweets"},
}
_FILLED_PASTAS = _ids("tortellini ravioli")
_GRAIN_BARS = _ids("protein_bar cereal_bars")


def _fills(carrier: UUID, filling: UUID) -> bool:
    """Coffee and tea take milk or cream, but a yoghurt with coffee is a yoghurt:
    "ZQX KAFFEE MILCH", "ZQX JOGHURT KAFFEE"."""
    kinds = _food_kinds()
    if {kinds[carrier], kinds[filling]} != {"coffee_tea", "dairy"}:
        return True
    dairy = carrier if kinds[carrier] == "dairy" else filling
    return (dairy in _DAIRY_SOURCES) == (carrier != dairy)


def _carrier(foods: set[UUID], order: list[UUID | None] | None = None) -> UUID | None:
    """The one food the others fill. Of two that fill each other, the title names the product
    first: "ZQX MUESLI SCHOKOLADE"."""
    kinds = _food_kinds()
    carriers = {
        food
        for food in foods
        if (fillings := _CARRIERS.get(kinds[food])) is not None
        and all(
            (kinds[other] in fillings and _fills(food, other))
            or (food in _BARS and kinds[other] in ("sweets", "spreads"))
            or (food in _CHOCOLATE_COATED and other == _CHOCOLATE)
            for other in foods - {food}
        )
    }
    if len(carriers) == 2 and order is not None:
        return next((food for food in order if food in carriers), None)
    return carriers.pop() if len(carriers) == 1 else None


# A plant word makes a sausage or cold cut its plant version: "ZQX VEGANE CURRYWURST",
# "ZQX SEITAN BRATWURST". A vegan meat cut has no food: "ZQX VEGANES GULASCH".
_PLANT_WORDS = frozenset(
    words("""
        vegan vegane veganer veganes veganen veggie vegetarisch vegetarische vegetarischer
        vegetarisches vegetarischen tofu seitan soja weizeneiweiss plant planted pflanzlich
        pflanzliche pflanzlicher pflanzliches
    """)
)
# In a plant title a cut or shape names the plant food, and the meat beside it only its style:
# "ZQX VEGETARISCHES SCHNITZEL", "ZQX FILET HUHN-ART VEGAN", "ZQX VEGANE NUGGETS",
# "ZQX PLANTED KEBAB", "ZQX VEGANE FRIKADELLEN".
# Soy that seasons is no plant protein: "ZQX LACHS MIT SOJA SAUCE", "ZQX LACHSFILET SOJA INGWER
# MARINADE". A sauce after a join or a shape is what plant protein comes in: "ZQX SOJA
# GESCHNETZELTES IN SAUCE", "ZQX SOJA-SCHNITZEL BBQ-MARINADE".
_SOY_SEASONED = frozenset(words("sauce sosse saucen marinade glasur dressing"))
_VEGETARIAN_WORDS = frozenset(
    words("vegetarisch vegetarische vegetarischer vegetarisches vegetarischen")
)


def _plant_words(tokens: tuple[str, ...]) -> frozenset[str]:
    return frozenset(
        word
        for i, word in enumerate(tokens)
        if word in _PLANT_WORDS
        and not (word == "soja" and _seasons(tokens[i + 1 :]))
        and not _accompanies(tokens, i)
    )


_MEAT_SALAD = built_in_food_id("meat_salad")


def _accompanies(tokens: tuple[str, ...], i: int) -> bool:
    """Whether the plant word only describes what comes with real fish or a meat salad: "ZQX
    FISCHSTAEBCHEN MIT VEGANER REMOULADE". A closing "vegan" describes all of it: "ZQX
    RAEUCHERLACHS MIT DILL (VEGAN)"."""
    if tokens[i:] == ("vegan",):
        return False
    join = next((k for k, word in enumerate(tokens[:i]) if word in _FLAVOR_JOINS), 0)
    before = _without_imitated(tokens[:join])
    animal = _names_fish(before) or any(_names().get((word,)) == _MEAT_SALAD for word in before)
    return animal and not _PLANT_WORDS.intersection(before)


def _seasons(after: tuple[str, ...]) -> bool:
    """Whether a seasoning follows before a join, a shape or a meat the soy makes: soy in it is
    the seasoning's."""
    for word in after:
        if word in _JOINS | _CUTS or word in _PLANT_SHAPES or _names_animal((word,)):
            return False
        if word in _SOY_SEASONED:
            return True
    return False


_PLANT_SHAPES = {
    word: built_in_food_id(plant)
    for plant, shapes in (
        (
            "veggie_schnitzel",
            """
            schnitzel cordon nuggets nugget tenders wings steak steaks filetsteaks filet filets
            medaillon medaillons stangerl
            """,
        ),
        (
            "veggie_pieces",
            """
            stueckchen filetstueckchen filetwuerfel chunks geschnetzeltes geschnetzelts kebab
            gyros doener shawarma streifen filetstreifen
            """,
        ),
        ("veggie_burger", "burger patties frikadellen frikadelle frika laibchen cevapcici bifteki"),
        ("veggie_slices", "hauchgenuss"),
    )
    for word in words(shapes)
}
_PLANT_SHAPE_FOODS = frozenset(_PLANT_SHAPES.values())
_PLANT_VERSIONS = {
    built_in_food_id(meat): built_in_food_id(plant)
    for plant, meats in (
        ("veggie_sausage", "sausages bratwurst salami fleischwurst cevapcici"),
        (
            "veggie_slices",
            "lyoner ham cured_ham deli_meat chicken_slices turkey_slices mortadella"
            " leberkaese bacon",
        ),
        ("veggie_mince", "minced_meat"),
        ("veggie_pieces", "chicken_breast"),
        ("veggie_schnitzel", "chicken_nuggets"),
        ("veggie_spread", "lard liver_sausage meat_salad"),
        (
            "plant_fish",
            "salmon smoked_salmon fish_fillet pollock cod trout herring shrimp tuna_can"
            " fish_fingers fish_bake canned_herring canned_sardines anchovies",
        ),
    )
    for meat in meats.split()
}
_PLANT_FISH = built_in_food_id("plant_fish")
# A plant word makes a dairy food its alternative: "ZQX VEGANER JOGHURT", "ZQX VEGANE SCHEIBEN
# GOUDA-ART". Butter stays butter: a vegan block is sold as butter.
_PLANT_DAIRY = {
    built_in_food_id(dairy): built_in_food_id(plant)
    for plant, foods in (("plant_yogurt", "yogurt skyr"), ("plant_cream", "cream"))
    for dairy in foods.split()
}
_PLANT_CHEESE = built_in_food_id("plant_cheese")
_PLANT_MATERIALS = _ids("tofu seitan")
_STYLE_WORDS = frozenset((word,) for word in words("style art typ"))
# An animal named as a style is what a plant product imitates: "ZQX FILET (HAEHNCHEN-ART)",
# "ZQX STREIFEN NACH HUHN ART", "ZQX CHICKEN STYLE NUGGETS", "ZQX LACHSART". A style named for a
# place or a cook keeps meat meat: "ZQX SCHNITZEL NACH WIENER ART", "ZQX GYROS NACH GRIECHISCHER
# ART", and so does a title that names a real animal besides: "ZQX PUTENBRUST SCHINKEN-ART".
_IMITATED_ANIMALS = frozenset(
    words("""
        haehnchen huehnchen huhn chicken gefluegel pute puten truthahn turkey rind rinder beef
        schwein schweine pork kalb lamm ente lachs thunfisch thun tuna salmon fisch fish garnele
        garnelen shrimp shrimps krabben hering kabeljau schinken salami speck bacon hack mett
        wurst bratwurst leberwurst
    """)
)
_IMITATED_FISH = frozenset(
    words("lachs thunfisch thun tuna salmon fisch fish garnele garnelen shrimp shrimps krabben")
    + words("hering kabeljau")
)
# A fish anywhere in a word names a real one: "ZQX REGENBOGENFORELLE", "ZQX SEELACHSFILET".
_FISH_STEMS = tuple(
    words("""
        fisch fish lachs hering kabeljau garnele forelle makrele dorsch zander karpfen scholle
        sardine sardelle krabbe scampi matjes pangasius barsch hecht muschel
    """)
)


@cache
def _fish_names() -> frozenset[tuple[str, ...]]:
    kinds = _food_kinds()
    return frozenset(
        name
        for name, food in _names().items()
        if food is not None and (kinds[food] == "fish" or _PLANT_VERSIONS.get(food) == _PLANT_FISH)
    )


def _names_fish(tokens: tuple[str, ...]) -> bool:
    """Whether a title names a fish or seafood, by a stem or by a name the catalog knows."""
    return any(stem in word for word in tokens for stem in _FISH_STEMS) or any(
        _contains_subseq(tokens, name) for name in _fish_names()
    )


# Poultry or cured meat named besides a style is real too: "ZQX SCHINKENSPECK NACH BACON-ART".
_MEAT_STEMS = ("schinken", "speck", "salami", "gefluegel")


def _styled(tokens: tuple[str, ...]) -> dict[int, str]:
    """The animals a title names as a style, at each token of the style."""
    styled: dict[int, str] = {}
    for i, word in enumerate(tokens):
        if word.endswith("art") and word[: -len("art")] in _IMITATED_ANIMALS:
            styled[i] = word[: -len("art")]
        elif word in _IMITATED_ANIMALS and tokens[i + 1 : i + 2] in _STYLE_WORDS:
            styled[i] = styled[i + 1] = word
    return styled


def _without_imitated(tokens: tuple[str, ...]) -> tuple[str, ...]:
    styled = _styled(tokens)
    return tuple(word for i, word in enumerate(tokens) if i not in styled)


def _imitated(tokens: tuple[str, ...]) -> Literal["fish", "meat"] | None:
    """What an animal named as a style makes a title imitate, unless the title names a real
    animal besides it."""
    styled = _styled(tokens)
    if not styled:
        return None
    others = _without_imitated(tokens)
    if _names_fish(others) or any(
        _ANIMAL_PREFIX.match(word) or any(meat in word for meat in _MEAT_STEMS) for word in others
    ):
        return None
    return "fish" if _IMITATED_FISH.intersection(styled.values()) else "meat"


def _without_style(tokens: tuple[str, ...]) -> tuple[str, ...]:
    """The title without a style it names and its "nach": "ZQX GYROS NACH GRIECHISCHER ART"."""
    kept = list(tokens)
    for i in reversed(range(len(tokens))):
        if (tokens[i],) in _STYLE_WORDS and i:
            start = i - 2 if i >= 2 and tokens[i - 2] == "nach" else i - 1
            del kept[start : i + 1]
    return tuple(kept)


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
        getrocknet getrocknete getrockneter gefriergetrocknet gefriergetrocknete
        sonnengetrocknet sonnengetrocknete
    """)
)
_DRIED_OF = {
    built_in_food_id(fruit): built_in_food_id(dried)
    for fruit, dried in (
        ("apricots", "dried_apricots"),
        ("grapes", "raisins"),
        ("plums", "prunes"),
        ("mango", "dried_mango"),
        ("pineapple", "dried_pineapple"),
        ("strawberries", "dried_strawberries"),
        ("bananas", "banana_chips"),
        ("apples", "apple_chips"),
        ("tomatoes", "mixed_antipasti"),
    )
}
_COATED = frozenset(words("schokoliert schokolierte schokolierter schokolierten"))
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
_PASTAS = _KINDS_OF[built_in_food_id("pasta")] | {built_in_food_id("pasta")}
_WAFFLES = built_in_food_id("waffles")
_WAFFLE_GRAINS = _ids("corn_can rice quinoa millet grains") | _LEGUMES
_RICE_CAKES = built_in_food_id("rice_cakes")
_READY_MEAL = built_in_food_id("ready_meal")


def _curry_dish(core: tuple[str, ...], hits: set[UUID]) -> bool:
    end = next((i for i, word in enumerate(core) if word in _JOINS), len(core))
    if end < 2 or core[end - 1] not in _CURRY_WORDS:
        return False
    kinds = _food_kinds()
    others = {food for food in hits - _FLAVORS if kinds[food] != "spices"}
    fillings = {food for food in others if kinds[food] in _CURRY_FILLINGS or food in _LEGUMES}
    return others <= fillings | _SIDES and bool(fillings or (others and end < len(core)))


def _food_from_tokens(
    tokens: tuple[str, ...],
    *,
    allow_flavors: bool,
    category: Category | None = None,
) -> UUID | None:
    # The flour whose origin a bread states is no product: "ZQX LANDBROT - MEHL AUS OESTERREICH".
    claim = next((i for i in range(1, len(tokens) - 1) if tokens[i : i + 2] == _FLOUR_CLAIM), None)
    if claim is not None:
        made = _food_named(tokens[:claim], allow_flavors=allow_flavors, category=category)
        tokens = tokens[:claim] if made is not None else tokens
    imitated = _imitated(tokens)
    if imitated and not _plant_words(tokens):
        tokens = ("vegan", *tokens)
    food = _food_named(tokens, allow_flavors=allow_flavors, category=category)
    if _seasoning_for(tokens) and (food is None or food in _animal_foods()):
        return None
    # An imitated fish is plant fish in whatever shape, unless the title names a dish or spread
    # it is in: "ZQX FILET (LACHS-ART)", but "ZQX SANDWICH LACHS-ART".
    if (
        imitated == "fish"
        and category in (None, "plant_protein", "fish", "meat", "cold_cuts")
        and (food is None or food in _PLANT_SHAPE_FOODS or food in _animal_foods())
    ):
        return _PLANT_FISH
    if food is None and category is None:
        food = _meat_of(tokens) or _baked_of(tokens)
    if food is not None and (analogue := _plant_version(food, tokens)) != food:
        return analogue
    if food is not None and food in _POULTRY_SLICES and _cooked_poultry(tokens):
        return _POULTRY_SLICES[food]
    if food is None:
        return None
    fruit = _food_kinds()[food] == "fruit"
    chips = fruit and any(word.endswith(_CHIPS) for word in tokens)
    if not (chips or _DRIED_WORDS.intersection(tokens)):
        return food
    # A dried fruit without a dried food of its own names only its shelf: "ZQX HIMBEEREN
    # GEFRIERGETROCKNET".
    return _DRIED_OF.get(food, None if fruit else food)


_SAUCE = built_in_food_id("sauce")
# What a sauce tastes of or goes with: "ZQX CURRY SAUCE", "ZQX STEAK SAUCE", "ZQX SAUCE KAESE".
_SAUCE_FLAVOUR_CATEGORIES = frozenset(
    {
        "spices",
        "fresh_herbs",
        "fruit",
        "vegetables",
        "meat",
        "fish",
        "cheese",
        "dairy",
        "nuts_dried_fruit",
        "mushrooms",
        "sweets",
        "oils_vinegar",
    }
)


_SAUCE_WORDS = ("sauce", "sosse", "sugo")


def _sauce_of(hits: set[UUID], core: tuple[str, ...], found: list[UUID | None]) -> UUID | None:
    """In a title that says sauce or ends with one, a named sauce beats the generic one, and a
    sauce beats what flavours it: "ZQX TABASCO PEPPER SAUCE" is a hot sauce, "ZQX KNOBLAUCH
    SAUCE" a sauce, "ZQX ESTRAGON SENF" a mustard, "ZQX DRESSING ESSIG-OEL" a dressing, but
    "ZQX KARTOFFEL-MAYO-SALAT" no mayonnaise."""
    food_cats = _food_kinds()
    named = [
        (i, food)
        for i, food in enumerate(found)
        if food is not None and food_cats[food] != "oils_vinegar"
    ]
    ends_with_sauce = bool(named) and (
        food_cats[named[-1][1]] == "sauces"
        and not any(word.endswith("salat") for word in core[named[-1][0] :])
    )
    if not ends_with_sauce and not any(word.endswith(_SAUCE_WORDS) for word in core):
        return None
    # What comes in a sauce is the product: "ZQX HERINGSFILET IN DILL-SAHNESAUCE".
    joined = next((i for i, word in enumerate(core) if i and word in _JOINS), len(core))
    if any(food is not None and food_cats[food] != "sauces" for food in found[:joined]) and any(
        word.endswith(_SAUCE_WORDS) for word in core[joined:]
    ):
        return None
    sauces = {food for food in hits if food_cats[food] == "sauces"}
    if len(sauces) > 1:
        sauces.discard(_SAUCE)
    if len(sauces) != 1 or not all(
        food_cats[food] in _SAUCE_FLAVOUR_CATEGORIES for food in hits - sauces - {_SAUCE}
    ):
        return None
    return sauces.pop()


def _yields_to_product(phrase: UUID, tokens: tuple[str, ...], at: int) -> bool:
    """A flavour phrase yields to another word's product: "ZQX PUDDING BUBBLE GUM", though not
    to a word of its own: "ZQX INSTANT NOODLES HUHN GESCHMACK". So does
    a phrase at `at` after a join to the product before it: "ZQX GARNELEN MIT CHILI SAUCE"."""
    names = _names()

    def products(words: tuple[str, ...]) -> set[UUID | None]:
        return {names.get((word,)) for word in words} - _FLAVORS - {None, phrase}

    if phrase in _FLAVORS and products(tokens[:at] + tokens[at + 2 :]):
        return True
    others = products(tokens[:at] + tokens[at + 2 :])
    # Pasta made of a legume phrase is pasta: "ZQX SPAGHETTI ROTE LINSEN".
    if phrase in _LEGUMES and others & _PASTAS:
        return True
    # A filled pasta is filled with a phrase: "ZQX RAVIOLI GRUENER SPARGEL", "ZQX RAVIOLI PESTO
    # ROSSO".
    food_cats = _food_kinds()
    if food_cats[phrase] in _CARRIERS["fresh_pasta"] and others & _FILLED_PASTAS:
        return True
    # A dish or a dessert holds the phrase it tastes of: "ZQX EIS PANNA COTTA", "ZQX RISOTTO
    # ITALIENISCHE KRAEUTER".
    if any(
        food_cats[phrase] in _CARRIERS.get(food_cats[food], frozenset())
        for food in others
        if food is not None and food_cats[food] in ("ready_meals", "ice_cream", "desserts")
    ):
        return True
    # A bar tastes of a sweet or a cake: "ZQX PROTEINRIEGEL DARK CHOCOLATE".
    if food_cats[phrase] in ("sweets", "cake") and others & _GRAIN_BARS:
        return True
    # Chips, crackers and sauces taste of a phrase: "ZQX CHIPS SOUR CREAM", "ZQX SAUCE SOUR CREAM",
    # though a sauce phrase names the sauce: "ZQX BBQ SAUCE".
    if food_cats[phrase] not in ("snacks", "sauces") and (
        _SAUCE in others or any(food and food_cats[food] == "snacks" for food in others)
    ):
        return True
    # A phrase before `Geschmack` after the product is a flavour too: "ZQX CHIPS SOUR CREAM
    # GESCHMACK", but "ZQX SAUCY NOODLES TERIYAKI GESCHMACK" are noodles.
    if _FLAVOR_MARKERS.intersection(tokens[at:]) and products(tokens[:at]):
        return True
    end = next((i for i, word in enumerate(tokens) if i and word in _JOINS), None)
    if end is None or at < end:
        return False
    return any(names.get((word,)) not in (None, phrase) for word in tokens[:end])


def _pet_food(hits: set[UUID], food_cats: dict[UUID, Category]) -> UUID | None:
    """The one pet food among `hits`. Pet food names the product and the rest its flavour or
    shape, so a cat snack is never bread or cereal: "ZQX KATZENSNACK KNUSPERKISSEN"."""
    pets = [food for food in hits if food_cats[food] == "petfood"]
    return pets[0] if len(pets) == 1 else None


def _garnished(hits: set[UUID], found: list[UUID | None], core: tuple[str, ...]) -> UUID | None:
    """What a title with croutons or Backerbsen in `hits` names: the dish named before them
    ("ZQX SALATMIX CROUTONS", "ZQX SALAT CAESAR MIT CROUTONS", "ZQX TOMATENSUPPE CROUTONS"),
    or else the garnish itself, whose flavour follows it ("ZQX CROUTONS MIT GOUDA"). None
    without a garnish, or with more than one dish before it. `found` holds the food of each
    word of `core`."""
    if _SOUP_GARNISH not in hits:
        return None
    at = found.index(_SOUP_GARNISH) if _SOUP_GARNISH in found else len(core)
    dish = hits.intersection(found[:at]) - {_SOUP_GARNISH} - _FLAVORS
    if dish:
        return next(iter(dish)) if len(dish) == 1 else None
    salad = any(word.endswith(tuple(_SALADS)) for word in core[:at])
    return _MIXED_SALAD if salad else _SOUP_GARNISH


def _food_named(
    tokens: tuple[str, ...],
    *,
    allow_flavors: bool,
    category: Category | None = None,
) -> UUID | None:
    if not tokens:
        return None
    tokens = _joined(tokens)
    names = _names()
    food_cats = _food_kinds()
    plant = category == "plant_protein" or bool(_plant_words(tokens))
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
        if not allow_flavors and food in _FLAVORS - _GRAINS:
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
    # BUTTER CUPS" are no peanut butter. A juice is left to the juice rule, which also sees the
    # fruits beside it: "ZQX APFEL-ROTE RUEBEN SAFT". A soup names the dish it fills: "ZQX ZUPPA AI
    # FRUTTI DI MARE".
    soups = {
        soup
        for word in tokens
        if (soup := names.get((word,))) is not None and food_cats[soup] == "soups"
    }
    for size in range(len(tokens) - 1, 2, -1):
        longer = {
            food
            for i in range(len(tokens) - size + 1)
            if (food := acceptable(names.get(tokens[i : i + size]))) is not None
            and food not in _JUICES
        }
        if len(longer) == 1:
            return acceptable(soups.pop()) if len(soups) == 1 else longer.pop()

    # Preparation phrases ("TOMATEN STUECKIG", "BIO TOMATEN GESCHAELT", "KAESE GERIEBEN").
    phrase_matches = {
        food
        for first, second in pairwise(tokens)
        if (food := acceptable(_phrases().get(_phrase(first, second)))) is not None
    }
    if phrase_matches:
        # A juice word makes the produce a juice: "ZQX ROTE RUEBEN SAFT",
        # "ZQX ROTE RUEBE DIREKT GEPRESST".
        words_named = {
            food
            for word in tokens
            if (food := acceptable(names.get((word,)) or _juice_compound(word))) is not None
        }
        named = phrase_matches | words_named
        juice = acceptable(_juice_of(tokens, named))
        if len(phrase_matches) > 1:
            if juice is not None:
                return juice
            # A qualifier may spell a second phrase with the product: "ZQX PROTEIN JOGHURT
            # NATUR" is a protein yoghurt, its "Joghurt natur" no plain one.
            core = tokens
            while core and core[-1] in _QUALIFIERS:
                core = core[:-1]
            spelled = {food for food in phrase_matches if _contains_name(core, food, 2)}
            return spelled.pop() if len(spelled) == 1 else None
        # The phrase may name what another word's drink is made of: "ZQX ESPRESSO GANZE BOHNE".
        if (drink := _drink_named(named) or juice) is not None:
            return drink
        phrase = phrase_matches.pop()
        at = next(
            i
            for i, (first, second) in enumerate(pairwise(tokens))
            if acceptable(_phrases().get(_phrase(first, second))) == phrase
        )
        if not _yields_to_product(phrase, tokens, at):
            return phrase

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
        word = core[0]
        return acceptable(
            next(iter(shapes), None)
            or _compound_food(word, allow_flavors=allow_flavors)
            or _generic_food(word)
        )

    # Multi-word product title: check unambiguous 2-word catalog phrases first. A juice word
    # makes a phrase's produce a juice: "ZQX ROTE RUEBEN SAFT", "ZQX ORANGE DIREKT GEPRESST".
    bigram_matches = {
        food for a, b in pairwise(core) if (food := acceptable(names.get((a, b)))) is not None
    }
    if bigram_matches:
        found = [names.get((word,)) or _compound_food(word, allow_flavors=True) for word in core]
        packed_from = _packed_from(core, found)
        named = bigram_matches | {food for food in found[:packed_from] if food is not None}
        if (juice := _juice_of(core[:packed_from], named)) is not None:
            return acceptable(juice)
    if len(bigram_matches) == 1 and not _yields_to_product(
        bigram := bigram_matches.pop(),
        core,
        next(i for i, pair in enumerate(pairwise(core)) if acceptable(names.get(pair)) == bigram),
    ):
        return bigram

    # Single-token / compound hits across the remaining words. The foods just before `Geschmack`
    # or `Flavour` name the flavour, not the product, when the last of them is a flavour food
    # or another word or a snack names the product: "Tasty Donut Flavour Kaugummi", `Truthahn-,
    # Salbei- & Zwiebel-Geschmack`, "ZQX RIEGEL HIMBEERE JOGHURT GESCHMACK", "ZQX POPCORN
    # BUTTER GESCHMACK". Neither "Gouda Geschmack" nor "den natürlichen Geschmack" names one.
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
    if (
        dish := _dish_after_marker(core, found)
        or _spread_of(core, found)
        or _bar_of(core, found)
        or _split_compound(core, found)
    ) is not None:
        return acceptable(dish)
    # A cheese without a catalog name is the product only when nothing else is: "ZQX
    # BIERKAESE TRUEFFEL", but "ZQX KAESE LEBERKAESE" and "ZQX BAGUETTE KAESE" are no cheese.
    if not any(found):
        found = [_generic_food(word, among=core, at=i) for i, word in enumerate(core)]
    # Wiener before another food says where it is from: "ZQX WIENER GRIESS".
    for i, word in enumerate(core):
        if word in _ORIGIN_WORDS and any(found[i + 1 :]):
            found[i] = None
    flavour: set[int] = set()
    for end, word in enumerate(core):
        if word not in _FLAVOR_MARKERS:
            continue
        start = end
        # The product before its flavour ends the flavour: "ZQX PUDDING VANILLE-GESCHMACK".
        while start > 0 and (
            (
                (before := found[start - 1]) is not None
                and food_cats[before] != "snacks"
                and not (before not in _FLAVORS and found[start] in _FLAVORS)
            )
            or core[start - 1] in _FLAVOR_JOINS
        ):
            start -= 1
        others = found[:start] + found[end + 1 :]
        snack = start > 0 and found[start - 1] is not None
        if end and (
            found[end - 1] in _FLAVORS
            or snack
            or (found[end - 1] is not None and any(food is not None for food in others))
        ):
            flavour.update(range(start, end))
    # What a title says it is without is not in it: "ZQX MUESLI OHNE ROSINEN".
    flavour |= {i for i in range(1, len(core)) if core[i - 1] == "ohne"}
    # The wine or spirit before `Cask`, `Barrel` or `Finish` names the barrel a drink aged in:
    # "ZQX SHERRY CASK", "ZQX RUM CASK FINISH", "ZQX MERLOT AGED IN RUM BARRELS".
    flavour.update(i - 1 for i, word in enumerate(core) if i and word in _CASKS)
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
    # Pasta of lentils, chickpeas or edamame is pasta: "ZQX SPAGHETTI ROTE LINSEN".
    if len(pastas := hits & _PASTAS) == 1 and hits - pastas <= _LEGUMES:
        return acceptable(pastas.pop())
    # A salad leads, and what follows says what is in it: "ZQX HERINGSSALAT HERING MIT SAHNE".
    first = next((food for food in found if food is not None), None)
    if first in _SALAD_FOODS and first in hits:
        return acceptable(first)
    # Waffles of corn, rice or another grain are rice cakes: "ZQX WAFFELN MAIS-QUINOA".
    if _WAFFLES in hits and len(hits) > 1 and hits - {_WAFFLES} <= _WAFFLE_GRAINS:
        return acceptable(_RICE_CAKES)
    if _curry_dish(core, hits):
        return acceptable(_READY_MEAL)
    if plant and (
        meats := {
            f
            for f in hits
            if food_cats[f] in ("meat", "cold_cuts", "fish")
            or f in _PLANT_VERSIONS
            or f == _FROZEN_CHICKEN
        }
    ):
        # A plant food the title names wins, and the meat beside it is its style:
        # "ZQX VEGANER CHICKEN BURGER".
        named = {f for f in hits if food_cats[f] == "plant_protein"} - _PLANT_MATERIALS
        # A fish's plant version wins over the shape it comes in: "ZQX FILET (LACHS-ART)".
        fish = {_PLANT_FISH} if _PLANT_FISH in {_PLANT_VERSIONS.get(f) for f in meats} else set()
        # A meat without a plant version of its own is plant pieces: "ZQX VEGANE PUTENBRUST".
        meat_versions = {
            _PLANT_VERSIONS.get(f) or _VEGGIE_PIECES
            for f in meats
            if f in _PLANT_VERSIONS or food_cats[f] == "meat"
        }
        versions = set() if named else fish or shapes or meat_versions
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
    # Dried fruit is the fruit's dried food: "ZQX TROCKENFRUECHTE APRIKOSEN" are dried apricots.
    # A fruit without one, "ZQX HIMBEEREN GETROCKNET", and "ZQX TROCKENFRUECHTE INGWER" only find
    # their shelf.
    if _DRIED_WORDS.intersection(core):
        fruit = {food for food in hits if food_cats[food] == "fruit"}
        dried = {_DRIED_OF.get(food, food) for food in fruit}
        hits = hits - fruit | dried
        if any(food_cats[food] == "fruit" for food in dried) or (
            _DRIED_FRUIT_WORDS.intersection(core)
            and any(food_cats[food] != "nuts_dried_fruit" for food in hits)
        ):
            return None
    # In a drinks range, the mango in "Smoothie Mango" is a flavour. A range of cold cuts keeps
    # its plant versions: "ZQX PFLANZLICHER SCHINKEN".
    if category is not None:
        hits = {food for food in hits if in_range(food)}
    # The juice a food is packed in or made with is no drink: "ZQX ANANAS IN ANANASSAFT",
    # "ZQX THUNFISCH IM EIGENEN SAFT", "ZQX THUN.FIL.SAFT", "ZQX SAUCE MIT YUZUSAFT".
    # A seasoning or mix for a drink is a seasoning mix: "ZQX GLUEHWEIN-GEWUERZ".
    if (
        _DRINK_SEASONINGS.intersection(core)
        and hits
        and all(food_cats[food] in _UNGROUND for food in hits)
    ):
        return acceptable(_SEASONING_MIX)
    packed_from = _packed_from(core, found)
    hits -= {food for food in found[packed_from:] if food is not None and food in _PACKINGS}
    # Sugar on a soft drink says how much it holds: "ZQX COLA ZERO SUGAR".
    if _SUGAR in hits and any(food_cats[food] == "drinks" for food in hits):
        hits.discard(_SUGAR)
    # A juice of two fruits is no juice of either: "ZQX APFEL-KAROTTENSAFT".
    if (juice := _juice_of(core[:packed_from], hits)) is not None:
        return acceptable(juice)
    # A pizza is the product its toppings top, but a cheese for pizza is a cheese: "ZQX PIZZA
    # SALAMI", "ZQX PIZZA MOZZARELLA". A Margherita tops itself with cheese: "ZQX PIZZA
    # MARGHERITA DOPPIA MOZZARELLA".
    named_first = next((food for food in found if food is not None), None)
    toppings = _PIZZA_TOPPINGS | ({"cheese"} if _MARGHERITA in core else set())
    if named_first == _FROZEN_PIZZA and all(
        food_cats[food] in toppings for food in hits - {_FROZEN_PIZZA}
    ):
        return acceptable(_FROZEN_PIZZA)
    # Whole milk names a sweet's kind: "ZQX KUVERTUERE VOLLMILCH".
    if "vollmilch" in core and any(food_cats[food] == "sweets" for food in hits):
        hits.discard(_MILK)
    # Bubble gum is a flavour of another product: "ZQX PUDDING BUBBLE GUM".
    if _contains_subseq(core, ("bubble", "gum")) and len(hits) > 1:
        hits.discard(_CHEWING_GUM)
    if (drink := _drink_named(hits)) is not None:
        return acceptable(drink)
    if _STRUDEL in core and (pastry := _filled_pastry(hits, core)) is not None:
        return acceptable(pastry)
    # The milk a product is made from is no product: "ZQX KAERNTNER GOLD AUS WIESENMILCH" is
    # none, "ZQX ALMKAESE AUS HEUMILCH" a cheese.
    if "aus" in core[1:]:
        made_from = core.index("aus", 1)
        hits -= {food for food in found[made_from:] if food == _MILK} - set(found[:made_from])
        if not hits:
            cheeses = {_generic_food(word, among=core, at=i) for i, word in enumerate(core)} - {
                None
            }
            return acceptable(cheeses.pop()) if len(cheeses) == 1 else None
    # A salad mix is the leaves it mixes: "ZQX SALAT-MISCHUNG CHICOREE, RADICCHIO".
    if _MIXED_SALAD in hits and all(food_cats[food] == "vegetables" for food in hits):
        return _MIXED_SALAD
    # An oil or vinegar names its kind or only its shelf, never what flavours it: "ZQX
    # TOMATEN-ESSIG", "ZQX CHILI-GEWUERZOEL". A dressing stays one: "ZQX DRESSING ESSIG-OEL".
    end = next((i for i, word in enumerate(core) if i and word in _JOINS), len(core))
    if (
        end
        and any(word.endswith(_OIL_AND_VINEGAR_ENDINGS) for word in core[:end])
        and all(food in _FLAVORS or food_cats[food] in _OIL_FLAVOURS for food in hits)
    ):
        return None
    # Fruit chips are the dried fruit they name, else only their shelf: "ZQX FRUCHTCHIPS
    # ERDBEERE", "ZQX SMOOTHIE-CHIPS MULTIFRUCHT".
    if _CRISPS in hits and _fruit_chips(core):
        fruit = [food for food in hits if food_cats[food] == "fruit"]
        return _DRIED_OF.get(fruit[0]) if len(fruit) == 1 else None
    if _CRISPS in hits and (chips := _chips_of(core, found)) is not None:
        return acceptable(chips)
    # Mushrooms and cucumbers in oil or vinegar are preserved, and the oil or vinegar is no
    # product: "ZQX CHAMPIGNONS IN OEL", "ZQX GURKEN IN ESSIG".
    joined = next((i for i, word in enumerate(core) if i and word in _JOINS), len(core))
    # So is the oil or vinegar a salad is dressed with: "ZQX KARTOFFELSALAT ESSIG/OEL".
    product = next(
        (
            i
            for i, food in enumerate(found)
            if food is not None
            and food not in _FLAVORS
            and food_cats[food] not in ("oils_vinegar", "spices", "fresh_herbs")
        ),
        len(core),
    )
    # Only a food comes in oil or vinegar: "ZQX QUORX IN RAPSOEL MIT THYMIAN" names none.
    held = any(
        food is not None and food_cats[food] not in ("oils_vinegar", "spices", "fresh_herbs")
        for food in found
    )
    medium = {
        food
        for food in found[min(joined, product + 1) :]
        if held and food is not None and food_cats[food] == "oils_vinegar"
    }
    hits = hits - medium or hits
    if (
        len(hits) == 1
        and (preserved := _PRESERVED.get(next(iter(hits)))) is not None
        and _PRESERVING.intersection(core[joined:])
    ):
        return acceptable(preserved)
    # A bare "Dessert" names a pudding only when no other food is named: "ZQX JOGHURT VANILLE
    # DESSERT" is a yoghurt, "ZQX GRAND DESSERT VANILLE" a pudding.
    # What a food is filled with is no product: "ZQX PFEFFERONI GEFUELLT MIT FRISCHKAESE".
    if _FILLED in core[1:]:
        at = core.index(_FILLED, 1)
        filling = {food for food in found[at:] if food is not None} - set(found[:at])
        hits = hits - filling or hits
    named_by = {word for word, food in zip(core, found, strict=True) if food == _PUDDING}
    if _PUDDING in hits and named_by <= _DESSERT_WORDS and hits - _FLAVORS - {_PUDDING}:
        hits.discard(_PUDDING)
    # A named cheese beats its sliced form: "ZQX GOUDA KAESESCHEIBEN".
    if (
        _CHEESE_SLICED in hits
        and all(food_cats[food] == "cheese" for food in hits)
        and len(hits) == 2
    ):
        hits.discard(_CHEESE_SLICED)
    # A soup in cubes is stock: "ZQX HUEHNERSUPPE 6 WUERFEL".
    if _SOUP in hits and _CUBES.intersection(core):
        return acceptable(_STOCK_CUBES)
    # The generic sauce is what a product comes with: "ZQX GRIESS PUDDING KIRSCHSOSSE", though
    # not what comes with the sauce: "ZQX DILL-SENF-SAUCE MIT HONIG".
    joined = next((i for i, word in enumerate(core) if i and word in _JOINS), len(core))
    with_sauce = hits.intersection(found[:joined]) if _SAUCE in found[:joined] else hits
    if any(food_cats[food] not in _SAUCE_FLAVOUR_CATEGORIES for food in with_sauce - {_SAUCE}):
        hits.discard(_SAUCE)
    if (titled := _pet_food(hits, food_cats) or _garnished(hits, found, core)) is not None:
        return acceptable(titled)
    if len(hits) == 1:
        return acceptable(hits.pop())

    # What comes with a product is not the product: "ZQX CABANOSSI MIT KAESE",
    # "ZQX THUNFISCHFILETS IN OLIVENOEL".
    # A title that starts with one is a brand: "von ZQX HONIG".
    if _JOINS.intersection(core[1:]):
        end = next(i for i, word in enumerate(core) if i and word in _JOINS)
        before = {food for food in found[:end] if food is not None and food in hits}
        if len(before) == 1:
            product = before.pop()
            # A roll with ham, cheese or a spread is a filled roll: "ZQX SEMMERL MIT SCHINKEN".
            fillings = {food_cats[food] for food in found[end:] if food is not None}
            if product == _ROLLS and fillings & (_ROLL_FILLINGS | {"spreads"}):
                return acceptable(_FILLED_ROLL)
            return acceptable(product)
    # A roll beside its ham or cheese is filled too, unless the cheese is baked on:
    # "ZQX BAGUETTE BROETCHEN SCHINKEN KAESE", "ZQX BAGUETTE GOUDA UEBERBACKEN".
    rolls = hits & _BREAD_ROLLS
    fillings = hits - rolls
    filled = {
        food
        for food in fillings
        if food_cats[food] in _ROLL_FILLINGS or food in _ROLL_FILLING_FOODS
    }
    if (
        rolls
        and filled
        and all(food in filled or food_cats[food] in _ROLL_GREENS for food in fillings)
        and not _BAKED_ON.intersection(core)
    ):
        return acceptable(_FILLED_ROLL)
    if (cheese := _seasoned_cheese(hits) or _filled_pastry(hits, core)) is not None:
        return acceptable(cheese)

    # A wine or spirit names the flavour of the one sweet, sauce, sausage or bread beside it:
    # "ZQX GLUEHWEIN SCHINKEN", "ZQX SCHOKOLADE RUM", "ZQX WHISKY SENF".
    flavoured = {food for food in hits - _FLAVORS if food_cats[food] in _FLAVOURED_BY_DRINK}
    alcohol = hits - _FLAVORS - flavoured
    if len(flavoured) == 1 and alcohol and alcohol <= _ALL_WINES | _SPIRITS | {_PUNCH}:
        return acceptable(flavoured.pop())

    # A grape names which wine a title calls only wine: "ZQX ZWEIGELT BIO-WEIN".
    if _WINE in hits and len(wines := hits - {_WINE}) == 1 and wines <= _ALL_WINES:
        return acceptable(wines.pop())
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
    if (sauce := _sauce_of(hits, core, found)) is not None:
        return acceptable(sauce)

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
    # it may be the product: "Kräuter Butter Salz" seasons herb butter. A snack or a bread
    # only tastes of it: "ZQX FOCACCIA MEERSALZ".
    if len(products := hits - _FLAVORS) == 1 and (
        found[-1] != _SALT or food_cats[next(iter(products))] in ("snacks", "bread")
    ):
        return acceptable(products.pop())
    if len(products) > 1 and (carrier := _carrier(products, found)) is not None:
        if food_cats[carrier] != "cake" or not _cake_flavoured(core):
            return acceptable(carrier)
        # A cream or yoghurt tasting of a cake is the cream: "ZQX JOGHURT KARAMELL CHEESECAKE".
        if len(creams := {food for food in products if food_cats[food] != "cake"}) == 1:
            return acceptable(creams.pop())
    # Of flavours alone, the seed or nut is roasted with the spice: "ZQX KUERBISKERNE ZIMT".
    if not products and len(hits) > 1 and (carrier := _carrier(hits, found)) is not None:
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

    @property
    def ruled_out(self) -> frozenset[UUID]:
        """The foods the line is not, whoever suggests them. `_UNSEARCHED` foods are only hidden
        from the search, so they can still be right."""
        return self.excluded - _UNSEARCHED


_SPICE_RACK: frozenset[str] = frozenset({"baking", "fresh_herbs", "mushrooms"})


def _category_food(category: Category, rest_tokens: tuple[str, ...]) -> UUID | None:
    """A food of the brand's category the name spells out. A spice house also packs what shares
    the spice rack: "ZQX VANILLEZUCKER MIT BOURBON VANILLE", dried "ZQX STEINPILZE GETROCKNET"."""
    if category == "spices":
        named = _food_from_tokens(rest_tokens, allow_flavors=True)
        if named is not None and _food_kinds()[named] in _SPICE_RACK:
            return named
        # A baking word beside a flavour: "ZQX DRAGIERTE ZUCKERSTREUSEL SCHOKOLADE". A herb
        # alone is dried and stays on the spice shelf: "ZQX BASILIKUM GEREBELT".
        rack = {
            food
            for word in rest_tokens
            if (food := _names().get((word,))) is not None
            and _food_kinds()[food] in _SPICE_RACK - {"fresh_herbs"}
        }
        if len(rack) == 1:
            return rack.pop()
    if (food := _food_from_tokens(rest_tokens, allow_flavors=True, category=category)) is not None:
        return food
    # A name of the category inside a longer title: "ZQX KRAEUTERMISCHUNG KRAEUTER DER PROVENCE".
    spelled = sorted(
        (
            (len(name), food)
            for name, food in _names().items()
            if food is not None
            and len(name) > 1
            and _food_kinds()[food] == category
            and _contains_subseq(rest_tokens, name)
        ),
        key=lambda pair: pair[0],
    )
    if spelled:
        return spelled[-1][1]
    # A spice house's word for what it seasons names a seasoning mix: "ZQX LIEBLINGS
    # BRATKARTOFFEL", "ZQX KRAEUTERQUARK A LA MINUTE"; its seeds stay seeds: "ZQX BLAUE MOHNSAMEN".
    if category == "spices":
        if (spice := _spice_house_line(rest_tokens)) is not None:
            return spice
        named = _food_from_tokens(rest_tokens, allow_flavors=True)
        if named is None or _food_kinds()[named] in _SPICE_HOUSE_KINDS:
            return named
        return _SEASONING_MIX
    # A dried-fruit house's fruit is dried: "ZQX MANGO SPEZIAL", "ZQX CRANBERRIES IN SCHOKOLADE".
    if category == "nuts_dried_fruit":
        fruit = _food_from_tokens(rest_tokens, allow_flavors=True)
        return _DRIED_OF.get(fruit) if fruit is not None else None
    # A bakery bakes cake too, and its last word names what: "ZQX NUSSSCHNECKEN", "ZQX ROGGEN
    # KASTEN".
    # Its biscuit stays a biscuit: "ZQX LINZER KIPFERL".
    if category == "bread":
        named = _food_from_tokens(rest_tokens, allow_flavors=True)
        named_category = _food_kinds()[named] if named is not None else None
        if named_category == "sweets":
            return None
        if cake := _food_from_tokens(rest_tokens, allow_flavors=False, category="cake"):
            return cake
        if named_category is not None and named_category not in _BARE_FLAVOURS:
            return None
        return _baked_of(rest_tokens, bakery=True)
    return _baby_line(rest_tokens) if category == "baby_food" else None


# A baby brand's line: "ZQX ZEBRA RIEGEL APFEL" is a snack, "ZQX GUTE NACHT GRIESSBREI" a
# porridge, "ZQX KAROTTEN MIT HUHN" a jar. Its tea, juice and water stay what they are.
_BABY_SNACK_WORDS = frozenset(
    words("crispy crunchy drops cookies dinos loops pops poppies bits donuts churros pancakes")
)
_BABY_SNACK_PARTS = ("riegel", "waffeln", "stangen", "kringel", "raeder", "knabber", "knusper")
_BABY_SNACK_PARTS += ("chips", "puffs", "laugen", "snack", "staebchen", "sticks", "haeppchen")
_BABY_SNACK_PARTS += ("ringe", "gefriergetrocknet")
_BABY_SNACK_ENDINGS = ("sternchen", "fruchtschnitten", "keks", "kekse")
_BABY_JAR_PARTS = (
    "glaeschen",
    "menue",
    "zubereitung",
    "risotto",
    "pfanne",
    "gemuese",
    "sauce",
    "bolognese",
    "napoli",
    "carbonara",
)
_BABY_PORRIDGE_PARTS = ("brei", "getreide", "muesli", "mueesli", "griess")


def _baby_line(rest_tokens: tuple[str, ...]) -> UUID | None:
    # A child's drink of fruit: "ZQX HELDENTRANK", "ZQX DRINK APFEL HIMBEERE".
    if any(part in word for word in rest_tokens for part in ("drink", "trank", "trink")):
        return built_in_food_id("fruit_drink")
    if any(
        word in _BABY_SNACK_WORDS or any(part in word for part in _BABY_SNACK_PARTS)
        for word in rest_tokens
    ):
        return built_in_food_id("baby_snack")
    if any(part in word for word in rest_tokens for part in _BABY_PORRIDGE_PARTS):
        return built_in_food_id("baby_porridge")
    if any(word.endswith(_BABY_SNACK_ENDINGS) for word in rest_tokens):
        return built_in_food_id("baby_snack")
    if (named := _food_from_tokens(rest_tokens, allow_flavors=True)) is not None:
        if _food_kinds()[named] in _BABY_KEEPS:
            return named
        # A child's pasta or cereal alone is the family food's kind, not a jar: the brand
        # suggests its shelf for "ZQX STERNCHENNUDELN".
        jar = "mit" in rest_tokens or any(
            part in word for word in rest_tokens for part in _BABY_JAR_PARTS
        )
        return _BABY_JAR if jar or _food_kinds()[named] not in _FAMILY_FOODS else None
    # Several foods are a menu: "ZQX REIS MIT KAROTTEN & PUTE".
    foods = {
        food
        for word in rest_tokens
        if (food := _food_named((word,), allow_flavors=True)) is not None
    }
    if any(part in word for word in rest_tokens for part in _BABY_JAR_PARTS) or any(
        _food_kinds()[food] not in _BABY_KEEPS for food in foods
    ):
        return _BABY_JAR
    return None


_BLENDS = frozenset(words("mix fix spice spices topping wuerzmittel wuerzig muehle allrounder"))
_BLEND_PARTS = ("gewuerz", "mischung", "kraeuter", "beize", "gericht", "lebkuchen")


def _spice_house_line(rest_tokens: tuple[str, ...]) -> UUID | None:
    """A spice house names one spice among other words, "ZQX PEPERONCINI CHILI BIRDSEYE", and
    its blend is a seasoning mix: "ZQX GRILLGEWUERZ FUER GEFLUEGEL", "ZQX ITALIAN ALLROUNDER",
    "ZQX KRAEUTER RUSTIKANA MUEHLE". A bakery of the same name bakes bread: "ZQX LANDBROT"."""
    named = _food_from_tokens(rest_tokens, allow_flavors=False)
    if named is not None and _food_kinds()[named] == "bread":
        return named
    if (spice := _spice_among(rest_tokens)) is not None:
        return spice
    if any(word in _BLENDS or any(part in word for part in _BLEND_PARTS) for word in rest_tokens):
        return _SEASONING_MIX
    return None


def _match_single_category(
    category: Category,
    rest_tokens: tuple[str, ...],
    rest_name: str | None,
    display_name: str,
) -> ProductMatch:
    if (food := _category_food(category, rest_tokens)) is not None:
        return ProductMatch(food)
    return ProductMatch(
        None,
        _FLAVORS,
        suggested_category=category,
        suggested_name=rest_name or display_name,
    )


_DISH_LINES = _ids("ice_cream ready_meal buttered_vegetables fish_bake")


def _match_curated_brand(
    brand: BrandRule, rest_tokens: tuple[str, ...], rest_name: str | None
) -> tuple[ProductMatch, str] | None:
    exact = _names().get(rest_tokens)
    matches = {
        food
        for food, labels in brand.products.items()
        if food == exact or any(_names_label(rest_tokens, label) for label in labels)
    }
    # A drink the title names wins over the brand's line it is made from: a brewery's
    # "ZQX NATURRADLER", a juice brand's "ZQX HAPPY DAY ORANGENSAFT". A drink of the default's
    # own kind is more than the brand's guess: "ZQX GRUENTEE" from a coffee roaster. A food
    # named after the brand is the brand: "Coca-Cola Limonade".
    default = brand.default
    lines = matches or ({default} if default else set())
    # A colour word names the colour of a wine house's wine, not another drink: a sparkling
    # wine maker's "ZQX ROSE BRUT" stays sparkling (`_coloured_wine`).
    named_from = (
        tuple(word for word in rest_tokens if word not in _WINE_COLOURS)
        if lines & _ALL_WINES
        else rest_tokens
    )
    named = _food_from_tokens(named_from, allow_flavors=False) if lines else None
    # A label that says only "wine" adds nothing to a wine house's own kind.
    if named == _WINE and lines & _ALL_WINES:
        named = None
    # A soft drink maker's punch or ginger beer holds no alcohol: "ZQX HAPPY DAY WINTERPUNSCH".
    if named is not None and brand.category == "drinks" and _food_kinds()[named] == "alcohol":
        named = None
    if named is not None and lines & _ALL_WINES:
        # A wine house's title that names a style is that style: "ZQX TRAUBENSAFT", "ZQX VERJUS",
        # "ZQX SPAETLESE". A grape only names what a sparkling or dessert wine house made from
        # it: "ZQX GRUENER VELTLINER BRUT" stays sparkling.
        if named in _WINE_STYLES:
            return ProductMatch(named), "curated"
        if named in _COLOURABLE_WINES and not lines & _COLOURABLE_WINES:
            named = None
    if named is not None:
        drink = _drink_named(lines | {named})
        own_kind = (
            not matches
            and default is not None
            and _food_kinds()[named] == _food_kinds()[default] in _DRINK_KINDS
            and _names().get(words(brand.display_name)) != default
            # A fruit drink maker's juice is the flavour of its drink: "ZQX MULTIVITAMIN".
            and not (default == _FRUIT_DRINK and named in _JUICES)
            # A syrup maker's iced tea is the syrup's flavour: "ZQX PEACH ICED TEA".
            and default != _SYRUP
            # A distiller's wine names the cask: "ZQX DOUBLE CASK OLOROSO".
            and not (default in _SPIRITS and named in _ALL_WINES)
        )
        plant_version = any(_PLANT_VERSIONS.get(food) == named for food in lines)
        if own_kind or plant_version or drink == named:
            return ProductMatch(named), "curated"
    # A sweets maker's liqueur is a liqueur, though its rum truffles stay sweets: "ZQX-SWEETS
    # ZITRONE LIKOER", "ZQX-SWEETS SCHOKOBANANEN CREMELIKOER".
    food_cats = _food_kinds()
    if (
        lines
        and all(food_cats[line] not in _UNGROUND for line in lines)
        and any(
            (_names().get((word,)) or _compound_food(word, allow_flavors=True)) == _LIQUEUR
            for word in rest_tokens
        )
    ):
        return ProductMatch(_LIQUEUR), "curated"
    if len(matches) == 1:
        return ProductMatch(
            _flavoured(_plant_version(matches.pop(), rest_tokens), rest_tokens)
        ), "curated"
    # A juice or fruit drink line names its kind, the product its flavour:
    # "ZQX HAPPY DAY MULTIVITAMIN", "ZQX YIPPY ICETEA".
    specific = set(matches)
    for general in _GENERAL_DRINKS:
        if len(specific) > 1:
            specific.discard(general)
    if len(matches) > 1 and len(specific) == 1:
        return ProductMatch(specific.pop()), "curated"
    # Ice cream wins over the line it tastes of, and a dish over the foods in it: "ZQX BUENO ICE
    # CREAM", "ZQX GENIESSER-PFANNE GNOCCHI MIT BLATTSPINAT", "ZQX GOLDSCHATZ SPINAT".
    if len(matches) > 1 and (dish := next((f for f in _DISH_LINES if f in matches), None)):
        return ProductMatch(dish), "curated"
    # The line the title's words read as wins over a line it tastes of: "ZQX CHUTNEY KNOBLAUCH".
    read = _food_from_tokens(rest_tokens, allow_flavors=False) if len(matches) > 1 else None
    if read in matches:
        return ProductMatch(read), "curated"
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
    if brand.category is not None and (food := _category_food(brand.category, rest_tokens)):
        return ProductMatch(food), "curated"
    if brand.default:
        return ProductMatch(_flavoured(brand.default, rest_tokens)), "curated"
    if (line := _sub_brand(rest_name)) is not None:
        return line
    if not brand.allow_fallback:
        # A brand that makes only its lines may name one as a compound's head:
        # "ZQX ERDBEER-SAHNETORTE".
        heads = {
            food
            for food, labels in brand.products.items()
            if any(_heads_compound(rest_tokens, label) for label in labels)
        }
        return ProductMatch(heads.pop()) if len(heads) == 1 else ProductMatch(
            None, _FLAVORS
        ), "curated"
    if brand.category is not None:
        # A title that names a food beyond the maker's shelf is that food: a butcher's "ZQX
        # GRAMMELSCHMALZ", a bakery's "ZQX SEMMELBROESEL", "ZQX MARZIPANSCHWEIN". A bare fruit
        # or spice stays a flavour of the maker's own shelf, and a baby maker's pasta is baby food.
        food = _food_from_tokens(rest_tokens, allow_flavors=True)
        if (
            food is not None
            and _food_kinds()[food] not in _BARE_FLAVOURS
            and brand.category != "baby_food"
        ):
            return ProductMatch(food), "curated"
        return (
            _match_single_category(brand.category, rest_tokens, rest_name, brand.display_name),
            "single_category",
        )
    # A title that is only the brand reads as the brand's own words: "ZQX MILCH". A brand known
    # only for some lines says nothing about its other products: the retail table or the name
    # decides "ZQX CHILI" from a winemaker who also sells spices.
    tokens = rest_tokens or words(brand.display_name)
    food = _food_from_tokens(tokens, allow_flavors=False) or _spice_named(tokens)
    return (ProductMatch(food), "curated") if food else None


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
# "ZQX DIREKTSAFT KAROTTE", "ZQX TROCKENFRUECHTE FEIGEN", "ZQX FRUCHTESSIG". A wooden case
# ("HK", "6erHK") holds several wines: "ZQX KLASSIKER 6ERHK".
_WINE_CASES = frozenset(
    {"hk", "holzkiste"} | {f"{count}er{case}" for count in range(2, 13) for case in ("h", "hk")}
)
_BROAD_SHELVES: tuple[tuple[frozenset[str], tuple[str, ...], Category], ...] = (
    (_JUICE_WORDS, _JUICE_ENDINGS, "drinks"),
    (_WINE_CASES, (), "alcohol"),
    (
        frozenset(words("trockenfruechte trockenobst fruchtchips nuesse nusskerne")),
        (),
        "nuts_dried_fruit",
    ),
    (
        frozenset(words("tafeloel speiseoel pflanzenoel gewuerzoel")),
        ("essig", "oel"),
        "oils_vinegar",
    ),
    # A cheese the catalog has no kind for: "ZQX ALMKAS", "ZQX KAESE KRAEUTER".
    (
        frozenset(words("kaese kas kaes cheese fromage formaggio queso paneer cheestrings")),
        ("kaese", "kaesle"),
        "cheese",
    ),
    # A dried fruit the catalog has no dried kind for: "ZQX HEIDELBEEREN GETROCKNET".
    (frozenset(words("getrocknet gefriergetrocknet")), (), "nuts_dried_fruit"),
    # A cup or mix of several fruits, and a fish the catalog has no food for: "ZQX OBSTBECHER",
    # "ZQX MAKRELENFILETS SCHARF".
    (
        frozenset(words("obstbecher obstmix fruchtbecher beerenmix beerenmischung")),
        (),
        "fruit",
    ),
    (
        frozenset(
            words("makrele makrelen hummer languste meeresfruechte seafood dorade goldbrasse")
            + words("wolfsbarsch")
        ),
        ("makrelenfilet", "makrelenfilets"),
        "fish",
    ),
)


def _shared_shelf(tokens: tuple[str, ...]) -> Category | None:
    """Foods no word picks among still share a shelf: "ZQX GOUDA & BERGKAESE", "ZQX MASCARPONE &
    GORGONZOLA"."""
    names = _names()
    named = {
        food
        for word in tokens
        if (food := names.get((word,)) or _compound_food(word, allow_flavors=True)) is not None
    }
    shelves = {_food_categories()[food] for food in named}
    return shelves.pop() if len(named) > 1 and len(shelves) == 1 else None


def _blend_named(tokens: tuple[str, ...]) -> bool:
    """A spice blend is named for what it seasons, before any "mit": "ZQX FISCHGEWUERZ", but
    "ZQX DORADE MIT GRILLGEWUERZ" is seasoned fish."""
    end = next((i for i, word in enumerate(tokens) if i and word in _JOINS), len(tokens))
    return any(
        word.endswith(_BLEND_ENDINGS) and len(word) > len("gewuerz") + 2 for word in tokens[:end]
    )


def _broad_shelf(tokens: tuple[str, ...]) -> Category | None:
    for broad, endings, shelf in _BROAD_SHELVES:
        if any(word in broad or word.endswith(endings) for word in tokens):
            return shelf
    return None


@cache
def _animal_foods() -> frozenset[UUID]:
    """Meat and fish, also frozen or canned: "fish_fingers", "tuna_can"."""
    return frozenset(
        food
        for food, category in _food_kinds().items()
        if category in ("meat", "cold_cuts", "fish")
    ) | {*_PLANT_VERSIONS, _FROZEN_CHICKEN}


@cache
def _dairy_foods() -> frozenset[UUID]:
    """Milk, cream and cheese. Butter, spreads and protein products are sold as plant ones too."""
    kinds = _food_kinds()
    return frozenset(food for food, kind in kinds.items() if kind in ("dairy", "cheese")) - _ids(
        "butter margarine protein_drink protein_yogurt"
    )


def _brand_match_with_kind(name: str) -> tuple[ProductMatch, str] | None:
    """An unknown brand allows ordinary search. A known but ambiguous one excludes flavours."""
    if curated := _brand_prefix_raw(name, _curated_brands()):
        brand, rest_tokens, rest_name = curated
        if brand.plant_based:
            rest_tokens = ("vegan", *rest_tokens)
        if matched := _match_curated_brand(brand, rest_tokens, rest_name):
            return matched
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
            # A plant-protein maker's "ZQX BRATWURST" is its veggie sausage, "ZQX HACK" its mince.
            categories = _food_kinds()
            if named is not None and categories[brand.food_id] == "plant_protein":
                named = _PLANT_VERSIONS.get(named, named)
                if categories[named] == "plant_protein":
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
        if (line := _sub_brand(rest_name)) is not None:
            return line
        # A title that is only the brand reads as its words: "ZQX EUROCREM". A rest that is one
        # prepared food's whole name is that food, though it flavours others: "ZQX KEKSTEIG". A
        # bare fruit, vegetable or spice is a flavour of the maker's line: "ZQX TOMATE".
        tokens = rest_tokens or words(brand.display_name)
        whole = _names().get(tokens)
        if whole is not None and _food_kinds().get(whole) in _BARE_FLAVOURS:
            whole = None
        food = _food_from_tokens(tokens, allow_flavors=False) or _spice_named(tokens) or whole
        return (ProductMatch(food) if food else ProductMatch(None, _FLAVORS)), brand.kind
    return None


_PACK_SIZES = ("XXL", "XL", "Maxi", "Mini")
_BARE_FLAVOURS = frozenset({"fruit", "vegetables", "fresh_herbs", "spices", "nuts_dried_fruit"})


def _sub_brand(rest_name: str | None) -> tuple[ProductMatch, str] | None:
    """A maker's sub-brand names its rest, after a pack size: "ZQX-MAKER KINDER RIEGEL",
    "ZQX-MAKER XXL ACTIMEL"."""
    if not rest_name:
        return None
    first, _, after = rest_name.strip().partition(" ")
    if first.upper() in (size.upper() for size in _PACK_SIZES) and after:
        rest_name = after
    if (curated := _brand_prefix_raw(rest_name, _curated_brands())) and (
        line := _match_curated_brand(*curated)
    ):
        match, kind = line
        # A line named after its brand still names a food of its kind: "ZQX-MAKER DUPLO
        # WEIHNACHTSMANN", though a plain "Riegel" names none.
        named = _food_from_tokens(curated[1], allow_flavors=False)
        if (
            kind == "brand_as_food"
            and named is not None
            and named != _CEREAL_BAR
            and _food_categories()[named] == match.suggested_category
        ):
            return ProductMatch(named), "curated"
        return match, kind
    retail = _brand_prefix_raw(rest_name, _retail_brands())
    if retail is None or retail[0].kind != "single_food" or (food := retail[0].food_id) is None:
        return None
    # A food of the line's own kind is more than its guess: "ZQX-MAKER ACTIVIA KEFIR".
    named = _food_from_tokens(retail[1], allow_flavors=False)
    if named is not None and _food_kinds()[named] == _food_kinds()[food]:
        food = named
    return ProductMatch(food), "single_food"


@cache
def catalog_off_foods() -> tuple[OffFood, ...]:
    """In key order, like the barcode tag query, so a tie picks the same food."""
    foods = sorted(load_catalog().foods, key=lambda food: food.key)
    return tuple(OffFood(food.id, food.off_categories, food.off_name_words) for food in foods)


def _specific(match: ProductMatch, name: str) -> ProductMatch:
    if match.preferred is None:
        return match
    tokens = words(name)
    drink = _alcohol_free(_coloured_wine(_sweet_wine(match.preferred, tokens), tokens), tokens)
    # A wine or juice that no word names more closely suggests its shelf: "ZQX CUVEE DAC" a new
    # wine, "ZQX NEKTAR MANGO-MARACUJA" a new juice.
    if (shelf := _KIND_SHELVES.get(drink)) is not None:
        return ProductMatch(
            None, match.excluded, suggested_category=shelf, suggested_name=clean_name(name) or name
        )
    preferred = specific_by_name_word(drink, name, catalog_off_foods())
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


class BarcodePrediction(NamedTuple):
    match: ProductMatch | None
    kind: str | None


def barcode_prediction(
    full_name: str, name: str, brands: str | None, *, for_babies: bool = False
) -> BarcodePrediction:
    """Check the printed title for non-food evidence before matching the brand-free variety.

    A product tagged as baby food counts as one whose title names an age in months.
    """
    resolved = _resolve_barcode_probes(full_name, name, brands)
    if resolved is None:
        return BarcodePrediction(None, None)
    match, kind = resolved
    match = _for_babies(full_name, match, for_babies=for_babies)
    return BarcodePrediction(_specific(match, full_name), kind)


def _is_plant_based_brand(name: str) -> bool:
    """A plant-based maker sells no meat or fish, whatever its title or a search on it names."""
    curated = _brand_prefix_raw(name, _curated_brands())
    return curated is not None and curated[0].plant_based


def _substitute(match: ProductMatch) -> ProductMatch:
    """The match of a title that names a substitute for meat, fish or dairy: never what it
    imitates, but its plant version or the shelf that has it."""
    imitated = match.preferred
    ruled_out = _animal_foods() | _dairy_foods()
    if imitated is not None and imitated not in ruled_out:
        return match
    plant, shelf = None, match.suggested_category
    if imitated is None:
        shelf = "plant_protein" if shelf in ("meat", "cold_cuts", "fish") else shelf
    elif imitated in _animal_foods():
        plant, shelf = _PLANT_VERSIONS.get(imitated), "plant_protein"
    elif _food_kinds()[imitated] == "cheese":
        plant = _PLANT_CHEESE
    # A plant egg is as often made of chocolate: "ZQX VEGAN HAZELNUT EGGS".
    elif imitated not in _ids("eggs"):
        plant, shelf = _PLANT_DAIRY.get(imitated), "plant_milk"
    if plant is not None:
        return ProductMatch(plant)
    return msgspec.structs.replace(
        match, preferred=None, excluded=match.excluded | ruled_out, suggested_category=shelf
    )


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
        if _blend_named(tokens):
            match = ProductMatch(_SEASONING_MIX, match.excluded)
        elif shelf := _broad_shelf(tokens):
            match = _shelf(name, match, shelf)
        elif shelf := _shared_shelf(tokens):
            # The search still looks for its foods, and the shelf answers when it finds none.
            match = msgspec.structs.replace(match, suggested_category=shelf)
        elif "nuggets" in tokens or "nugget" in tokens:
            match = ProductMatch(None, match.excluded | _ids("chicken_nuggets"))
    match = _specific(_for_babies(name, match), name)
    plant_based = _is_plant_based_brand(name)
    if plant_based and match.preferred is not None and match.preferred in _animal_foods():
        match = msgspec.structs.replace(match, preferred=_PLANT_VERSIONS.get(match.preferred))
    if (
        names_substitute(name)
        or _plant_words(clean_words(without_plant_fat(name))) - _VEGETARIAN_WORDS
    ):
        match = _substitute(match)
    if match.preferred is None:
        excluded = match.excluded | _UNSEARCHED
        if plant_based or _seasoning_for(clean_words(name)):
            excluded |= _animal_foods()
        return msgspec.structs.replace(match, excluded=excluded)
    return match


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
_BABY_PORRIDGES = _ids("oats grain_flakes semolina semolina_pudding rice_pudding")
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
    kinds = _food_kinds()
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


_LIST_JOINS = re.compile(r"&|,|\b(?:und|and)\b", re.IGNORECASE)


def _labelled_product(name: str, store: str) -> ProductMatch | None:
    """A label names the product before a comma and its variety after it: "ZQX GOUDA, JUNG",
    "ZQX ERDNUESSE GEROESTET, OHNE SALZ". A flavour before the comma starts a list of them,
    "ZQX FRUCHTMUS APFEL, BIRNE & BANANE", and so does any food before a list: "ZQX GIRASOLI
    LACHS, MASCARPONE & DILL". Fresh meat leaves the cut or animal after it to the whole name:
    "ZQX SCHNITZEL, KALBIN"."""
    product, comma, variety = name.partition(", ")
    if not comma:
        return None
    # A base or fix names its dish after the comma: "ZQX BASIS, GULASCH".
    if words(product)[-1:] and words(product)[-1] in _MIX_MARKERS:
        return _receipt_hints(f"{product} {variety}", store)
    # A drink kind before the comma waits for the whole title to name its kind: "ZQX
    # DIREKTSAFT, ZITRONE".
    if (match := _receipt_hints(product, store)) is None or match.preferred in _KIND_SHELVES:
        return None
    food_cats = _food_kinds()
    if match.preferred is None:
        # A cut that names no animal leaves it to the variety: "ZQX LEICHTE STEAKS, SCHWEIN".
        # A grilled breast is a cold cut: "ZQX GEFLUEGELBRUST GEGRILLT, HUHN".
        named = words(variety)
        if len(named) == 1 and (key := _ANIMAL_STEMS.get(named[0])) is not None:
            animal = built_in_food_id(key)
        elif (animal := _food_from_tokens(named, allow_flavors=False)) is None:
            return None
        if food_cats[animal] != "meat":
            return None
        if animal in _POULTRY_SLICES and _cooked_poultry(words(product)):
            animal = _POULTRY_SLICES[animal]
        return ProductMatch(animal)
    after = _food_from_tokens(words(variety), allow_flavors=False)
    last = words(product)[-1:]
    # A flavour before the comma starts a list of them, "ZQX FRUCHTMUS APFEL, BIRNE", but
    # names the product before what it is pickled in: "ZQX BORETTANE ZWIEBELN, ACETO BALSAMICO".
    if (match.preferred in _FLAVORS and after is None) or (
        _LIST_JOINS.search(variety) and last and _food_from_tokens(last, allow_flavors=True)
    ):
        return None
    if food_cats[match.preferred] == "meat" and after and food_cats[after] in ("meat", "cold_cuts"):
        return None
    # Sliced cheese names the cheese after it: "ZQX KAESESCHEIBEN, EMMENTALER", and a broad
    # food its kind: "ZQX PFLANZENDRINK, REIS NATUR", "ZQX NUDELN, TORTELLINI GEMUESE".
    if match.preferred == _CHEESE_SLICED and after and food_cats[after] == "cheese":
        return ProductMatch(after)
    if after is not None and (kinds := _KINDS_OF.get(match.preferred)) is not None:
        whole = _food_from_tokens(words(product) + words(variety), allow_flavors=False)
        if whole in kinds:
            return ProductMatch(whole)
    return match


def _receipt_hints(name: str, store: str) -> ProductMatch | None:
    if (labelled := _labelled_product(name, store)) is not None:
        return labelled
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
