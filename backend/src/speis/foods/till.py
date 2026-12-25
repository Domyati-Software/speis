"""Expand till labels without changing the printed keys used for household links."""

import re

from speis.foods.product_text import clean_words, fold

_BILLA_BRANDS = {"CV": "CLEVER", "DKIH": "DA KOMM ICH HER!"}


def billa_product_name(name: str) -> str:
    """Drop the Immer Clever Preis flag and expand the brand printed after it."""
    name = re.sub(r"^IC\s+", "", name, flags=re.IGNORECASE)
    code, _, product = name.partition(" ")
    if product and (brand := _BILLA_BRANDS.get(code.upper())):
        return f"{brand} {product}"
    return name


# Only suggest broad food types for unlinked department totals.
COUNTER_FOODS = {
    ("edeka", "BELEG FRISCHFLEISCH + GEFLÜGEL"): "fresh_meat",
    ("edeka", "BELEG WURST/SCHINKEN"): "deli_meat",
}

# A store whose till prints another store's labels: Nahkauf is a REWE franchise and sells REWE's
# goods under REWE's till names, and HOFER is Aldi Süd in Austria, whose till keys its lines by
# Aldi's article numbers.
_TILLS = {"nahkauf": "rewe", "hofer": "aldi"}


def till_of(store: str) -> str:
    """The store whose till labels `store` prints: `rewe` for Nahkauf, `aldi` for HOFER, else
    the store itself."""
    return _TILLS.get(store, store)


# These names identify a product only at the given store, with no other qualifiers.
_STORE_PRODUCTS = {
    "kaufland": {("protein", "scheiben"): "Protein Käsescheiben"},
    "edeka": {("g", "g", "thunfischfilet"): "Thunfischdose"},
    "rewe": {
        ("naturelle",): "Mineralwasser",
        ("thunfischfi",): "Thunfischdose",
        ("sockeye", "wildlach"): "Räucherlachs",
        ("salted", "caramel"): "Eis",
        ("bourbon", "vanille"): "Eis",
        ("triple", "choc"): "Eis",
        ("classic", "paprika"): "Chips",
    },
    # HOFER's `Asia Curry 400g` is a curry with rice, `Mon Dessert` Milsani's pudding with cream.
    "aldi": {("asia", "curry"): "Fertiggericht", ("mon", "dessert"): "Pudding"},
}

# In Austria a Wecken is a loaf of bread; in Germany it is a roll.
_AUSTRIAN_BREAD = {r"wecken\b": "brot"}

# SPAR's counter labels cut a word's end at a dot: `Voecklat.Bergk.ca. 3kg` is a Bergkäse,
# `Krustenb. 500g` a Krustenbrot, `Kuerbiskernw.` a Kürbiskernweckerl and `Weizenm.gl.` flour.
# A Wecken of a kilo is a loaf. A Kürbisk. is a pumpkin-seed bread, not a cheese.
_SPAR_COUNTER = {
    r"(?<=[a-z])(?=chedd\.)": " ",
    r"(?<=queso)(?=manch)": " ",
    r"(?<=[a-zäöü]{3})supp(?=\b|\d)": "suppe",
    r"tortell(?=toma|\b)": "tortellini ",
    r"senf(?=bauern|kraeuter|kräuter|wuerzig|würzig|pur)": "senf ",
    r"(?<=bio)senf": " senf",
    r"\bberg(?:ka)?\.(?=\s*g\.?u|\d|mild|\s*ca)": "bergkäse ",
    r"granapadan(?:o)?(?=dop)": "grana padano ",
    r"(?<=[a-z])dop\b": " dop",
    r"\bmanch\.": "manchego ",
    r"emment(?=scheiben)": "emmentaler ",
    r"(?<=emmentaler)sch\.": " scheiben",
    r"goudasch\.": "gouda scheiben ",
    r"jogh?\.": " joghurt ",
    r"(?<=zott)(?=sahne)": " ",
    r"sahnej(?=traum|\b)": "sahnejoghurt ",
    r"aufstrich(?=[a-zäöü]{4})": "aufstrich ",
    r"\bspaghett\b": "spaghetti",
    r"spiral\.": "spiralen ",
    r"fleckerl(?=dkl)": "fleckerl ",
    r"kaesewu\.": "käsewürfel ",
    r"(?<=[a-z])(\d+(?:,\d+)?kg)(?=[a-zäöü])": r" \1 ",
    r"mehl(?=glatt|griffig|t\d|weizen|roggen|dinkel)": "mehl ",
    r"(?<=[a-zäöü]{3})grie\.(?=mitt|fein|grob)": "grieß ",
    r"(?<=[a-zäöü]{3})gew(?=\s|\d|$)": "gewürz",
    r"(?<=[a-zäöü]{3})ca(?=[. ]*\d)": " ca",
    r"(?<=\w{3})weck\.(?=\s*1\s*kg)": "wecken ",
    r"(?<=[a-zäöü]{4})weck\.": "weckerl ",
    r"(?<=kern|ster|korn|arao)(?:w|we|wec)\.": "weckerl ",
    r"(?<!kuerbis)(?<=[a-zäöü]{4})(?:k|kae|kaes)\.": "käse ",
    r"\b(\w*?(?:krusten|kasten|kletzen|meter))b\.": r"\1brot ",
    r"(?<!butter)(?<=[a-zäöü]{4})(?:br|bro)\.(?![a-zäöü])": "brot ",
    r"krapf\.": "krapfen ",
    r"(?<=weizen|roggen|dinkel|vollk\.)\s*m(?:e|eh)?(?=[.t\d]|\b)": "mehl ",
    r"(?<=[a-zäöü]{3})(?:gr|gri|grie)\.(?![a-zäöü])": "grieß ",
    r"(?<=[a-zäöü]{3})(?:nud|nude)(?:\.|(?=\d))": "nudeln ",
    r"\bnude\.": "nudeln ",
    r"\bkornspi\.": "kornspitz ",
    r"(?<=[a-zäöü])fles\.": "flesserl ",
    r"(?<=[a-zäöü]{3})(?:kn|knoe|knoed|knoede)(?:\.|(?=\d))": "knödel ",
    r"\bstri(?:e)?\.": "Striezel ",
    r"\bkuch\.": "Kuchen ",
    r"\bsemm\.": "Semmel ",
    r"\bbrio\.": "Brioche ",
    r"(?<=[a-zäöü]{3})sal\.(?![a-zäöü])": "salat ",
    r"(?<=[a-zäöü]{3})lins\.(?![a-zäöü])": "linsen ",
    r"(?<=[a-zäöü]{3})konf\.(?![a-zäöü])": "konfitüre ",
    r"(?<=[a-zäöü]{3})baell\.(?![a-zäöü])": "bällchen ",
    r"\bcamemb\.": "Camembert ",
    r"\bchedd\.": "Cheddar ",
    r"\bemmenta\.": "Emmentaler ",
    r"\braclet\.": "Raclette ",
    r"\bprosciu\.": "Prosciutto ",
    r"\bpec\.": "Pecorino ",
    r"\brogg\.": "Roggen ",
    r"(?<=[a-z])(?=topfentraum)": " ",
    r"(?<=topfentraum)(?=[a-z])": " ",
    r"tiramisu(?=class)": "tiramisu ",
    r"streichw\.": "streichwurst ",
    r"edelziege(?=[a-z])": "edelziege ",
    r"weichk(?=[a-z]|\.)\.?": "weichkäse ",
    r"passata(?=[a-z])": "passata ",
    r"landjae\.": "landjäger ",
    r"backr\.": "backrohr ",
    r"(?<![a-z])fri\.": "frites ",
    r"feinewelle": "feine welle",
    # A weight glued to the word before it: "ZQX EIGHT400G".
    r"(?<=[a-zäöü]{3})(?=\d+(?:,\d+)?(?:g|kg|ml|l))": " ",
}

_VITALIS = {r"^oetk[. ]+(?:v|vit|vital|vitalis)[. ]+(?=kn\b|knus|mü|mue)": "Vitalis "}

_DRUGSTORE = {
    r"\bdeo[. ]+si?pr(?:ay)?\b": "Deospray",
    r"\bprot[. ]*(?:rgl|rieg)[a-z]?\b": "Proteinriegel",
}

_STORE_EXPANSIONS = {
    # HOFER's till runs `RedBullWinter250ml` together.
    "aldi": {
        r"^topa\b": "Toilettenpapier",
        r"^red\s*bul[l1](?=\w)": "Red Bull ",
        r"\bh(?:ä|ae)hn[. -]+brustfil(?:et)?\b": "Hähnchenbrustfilet",
        r"\bgrana[. ]+p\b": "Grana Padano",
        r"\bschi[. ]*/ *baconw\b": "Schinkenwürfel / Baconwürfel",
    },
    "billa": {
        **_AUSTRIAN_BREAD,
        r"^sonnenbw[. /-]+bein[. -]*sch(?:i|in|ink|inke)?\b": "Sonnenblumenweckerl Beinschinken",
        r"\beiscaf[. ]+(?=cappuc)": "Eiscafé ",
    },
    "dm": _DRUGSTORE,
    "rossmann": {
        **_DRUGSTORE,
        r"\btat(?:ü|ue)(?=[. ]+box\b)": "Taschentücher",
        r"\btopa\b": "Toilettenpapier",
        r"\bk(?:ü|ue)t(?:ü|ue)\b": "Küchentücher",
    },
    "hofer": _AUSTRIAN_BREAD,
    "spar": {**_SPAR_COUNTER, **_AUSTRIAN_BREAD},
    "edeka": {
        **_VITALIS,
        r"\bh-mi\b": "H-Milch",
        r"\bbechergl\b": "Kuchenglasur",
        r"\bvani[l1]{2}[. ]+zucker\b": "Vanillezucker",
        r"\bkatz[ae]nmilch\b": "Katzenmilch",
        # Herzstücke pet food, which the till cuts anywhere after the line's first letter:
        # Feines Ragout is cat food and the Knusperkissen a cat snack. No Herzstücke food for
        # people starts the same.
        r"^herz[., ]+feines[. ]+r\w*\.?": "Katzenfutter Feines Ragout",
        # Gut & Günstig's Salatkräuter are dried herbs in a jar, not a dressing mix.
        r"^g&g[. ]+salatkr(?:ä|ae)u\w*\.?": "Salatkräuter Gewürzmischung",
        r"^herz[., ]+(?:katzen[. ]+snack[. ]+)?knusperkissen\b": "Katzensnack Knusperkissen",
        # Hitchcock's plain juice is lemon or lime, one food. Its ginger juice says so.
        r"^hitch(?:cock)?[. ]+saft\b": "Hitchcock Zitronensaft",
        r"^gutf[. ]+(?=roast[. ]+(?:chicken|turkey)\b|h(?:ä|ae)hn[. ]+brust\b)": "Gutfried ",
        r"^kerryg[. ]+burg(?:er)?[. ]+ched\b": "Kerrygold Burger Cheddar",
        r"^ehrm[. ]+(?:h[. ]+)?prot[. ]+pudd?\b": "Ehrmann High Protein Pudding",
        r"^ehrm[. ]+(?:h[. ]+)?prot[. ]+jogh\b": "Ehrmann High Protein Joghurt",
    },
    "kaufland": {
        **_VITALIS,
        r"\bchampign?\b": "Champignons",
        r"^gr(?:ü|ue)nl[. ]+(?:leicht[. ]+)?scheib(?:en)?\b": "Grünländer Käsescheiben",
        r"^kpur[. ]+h[. ]+brustfil(?:et)?\b": "Kpur Hähnchenbrustfilet",
        r"\bclement?[. ]*/[. ]*mand(?:ar(?:in)?)?\b": "Mandarinen",
        r"^eras[. ]+(linsen|erbsen)topf\b": r"Erasco \1eintopf",
        r"^ma[. ]*gat(?=\w)": "MA.GAT ",
        r"^ma[. ]+(?=penne|ravioli|fix|helle)": "Maggi ",
        r"^m(?:ü|ue)[. ]+doppel[. -]*deck(?:er?)?\b": "Müller Doppeldecker",
        r"\bchick(?:en)?[. -]+nugg(?:et)?s?\b": "Chicken Nuggets",
        r"^tala day light\b": "Taschenlampe",
    },
    "rewe": {
        r"^w[. ]+s(?:ue|ü)(?:ss|ß)(?=[. ]+schoko)": "Vitalis",
        # Nahkauf and REWE abbreviate Hähnchenbrustfilet to `HA-BRUSTFILET`; a crease can
        # also turn `FI` into `T` (`HA-BRUSTTLET`).
        r"\bha[. -]+brust[a-zäöü-]*\b": "Hähnchenbrustfilet",
        r"\bpasta[. ]+chick(?:en)?[. ]+sal(?:sa)?\b": "Fertiggericht",
        # `SCHOK KIRSCH` is a chocolate, not the fruit; `SCHOK JOGHURT` is no chocolate.
        r"^schok[. ]+(?=traub|kirsch|erdb|himb|orang|(?:hasel)?nu(?:ss|ß)|mandel)": "Schokolade ",
    },
}

# Expand till terms for matching only. The printed name and household key stay intact.
_TILL_WORDS = {
    "alpenvoll": "Alpenvollmilchschokolade",
    "baguett": "Baguette",
    # OCR reads the O of HOFER's `BIO-` as a zero.
    "bi0": "Bio",
    "bratw": "Bratwurst",
    "broet": "Brötchen",
    "bruzz1kracher": "Bruzzlkracher",
    "caccia": "Cacciatore",
    "edelsal": "Edelsalami",
    "erdn": "Erdnuss",
    "espr": "Espresso",
    "frankfurt": "Frankfurter",
    # Whole words only: a Nussknacker is no sausage and Traubenkernöl no pumpkin seed oil.
    "knacker": "Knackwurst",
    "kernoel": "Kürbiskernöl",
    "flammkuchenb": "Flammkuchenboden",
    "gnocc": "Gnocchi",
    "granapad": "Grana Padano",
    "gutsleberw": "Gutsleberwurst",
    "hackfl": "Hackfleisch",
    "haehnchenbr": "Hähnchenbrust",
    "jogh": "Joghurt",
    "kinderbueno": "Kinder Bueno",
    "kaisersemm": "Kaisersemmel",
    "kaiserg": "Kaisergemüse",
    "leberw": "Leberwurst",
    "leichtm": "Leichtmilch",
    "markenbut": "Butter",
    "mayonn": "Mayonnaise",
    "miniromato": "Miniromatomaten",
    "mortad": "Mortadella",
    "naturjog": "Naturjoghurt",
    "porr": "Porridge",
    "proteinpudd": "Proteinpudding",
    # OCR of a blurry photo.
    "protetin": "Protein",
    "raeucher1": "Räucherlachs",
    "raeucherl": "Räucherlachs",
    "raeucherla": "Räucherlachs",
    "rotebete": "Rote Bete",
    "sandw": "Sandwichbrot",
    "schafkaesewuerfe": "Schafskäse Würfel",
    "schlagsah": "Schlagsahne",
    "schokol": "Schokolade",
    "schweinebratw": "Schweinebratwurst",
    "speisequ": "Speisequark",
    "stufu": "Studentenfutter",
    "tafelschoko": "Tafelschokolade",
    "toert": "Törtchen",
    # EDEKA shortens Tomatenkonzentrat: `ZQX BIO TOMTENK.`
    "tomtenk": "Tomatenkonzentrat",
    "traub": "Trauben",
    "wildlach": "Wildlachs",
    "wurstsp": "Wurstspezialität",
}

_TUNA_FILLET = r"(?:thun[. ]+fil|thunfischfi(?:lets?)?)"
# OCR can read the O of OEL as D.
_CANNED_IN = r"(?:[. ]+\w+)?[. ]+(?:saft|aufguss|(?:sb-|in )?(?:\w*(?:öl|oel)|[od]el|wasser))\b"
_TILL_PHRASES = {
    r"fol[. ]+ep1": "Fol Epi",
    r"galbani[. ]+ger": "Galbani Reibekäse",
    r"kart(?=[. ]+(?:vorw[. ]+)?(?:festk|mehlig))": "Kartoffeln",
    r"maxi[. ]+mix[. ]+kalender": "Kinder Maxi Mix",
    # OCR reads `Cookies` in a crease as `Cogkies` or `Cogries`.
    r"cog[kr]ies": "Cookies",
    # OCR reads `Powerbar` on a blurry photo as `Poverbar`, `Povertar` or `Povertrar`.
    r"pover(?:b|tr?)ar": "PowerBar",
    r"prot[. ]+pulver": "Proteinpulver",
    r"prot(?:ein)?[. ]+pudd": "Proteinpudding",
    # Tills shorten Ritter Sport to `RITTER`. Ritter Pils is a beer.
    r"^ritter(?:[ .]+sp\b)?(?![ .-]*(?:sport|pils|bier))": "Ritter Sport",
    r"schmelzk[. ]+scheib": "Schmelzkäsescheiben",
    # `Sandw. Scheiben Gouda` is cheese sliced for sandwiches, not sandwich bread.
    r"hochland[. ]+sandw[. ]+scheib(?:en)?": "Hochland Scheiben",
    r"sandw[. ]+scheiben(?![. ]+(?:weizen|vollkorn|dinkel)\b)": "Scheiben",
    r"ser[. ]+schink": "Serrano Schinken",
    r"spian[. ]+picc": "Spianata Piccante",
    # Tills cut the head of `ORANGENLIMONADE` to `ORANGENLIMONA.`.
    r"(\w+)limona(?=\.)": r"\1limonade",
    # The head of a compound such as `TOMATEN-WUERZ.`, Ostmann's Tomaten-Würzer: a seasoning.
    r"(?<=-)wuerz": "Würzer",
    # Oil, water or brine, also after one more word, indicates a can.
    rf"{_TUNA_FILLET}(?={_CANNED_IN})": "Thunfisch",
    _TUNA_FILLET: "Thunfischfilet",
    # A strudel or Knödel split at its filling, `ZQX NUSS-STRUDEL`, is the one-word dish. Spelled
    # apart as a catalog alias, its filling word would let fuzzy search find the dish for a
    # branded flavour, `SMIRNOFF APFEL`. Only these fillings make a strudel a cake.
    r"(apfel|topfen|mohn|nuss|milchrahm)[- ]+strudel": r"\1strudel",
    # `LAMB.1KGGEBAECKMISCH.` is Lambertz' biscuit assortment, not lamb.
    r"lamb(?=\.)": "Lambertz",
    # An Osterlamm is a cake baked in the shape of a lamb.
    r"oster[- ]+lamm": "Osterlamm",
    r"(semmel|kartoffel|topfen|speck|grammel|germ|marillen)[- ]+(kn(?:ö|oe)del)": r"\1\2",
    # Any word before a closing Knödel names its filling, `ZQX SPINAT KNOEDEL 6 STK`. In
    # `ZQX KNOEDEL BROT` the Knödel names what the bread is for.
    r"([a-zäöüß]+)[- ]+(kn(?:ö|oe)del)(?=[ .]*(?:\d|$))": r"\1\2",
    # Wholesale till abbreviations scoped to their product context.
    r"^mei[. ]+(?=mini\s+wini|(?:w[. ]+)?w(?:ü|ue)rst|wiener)": "Meica ",
    r"w(?:ü|ue)rst(?=\.)": "Würstchen",
    r"teigta(?=\.)|teigtaschen?": "Fertiggericht",
    r"butterk[. ]+sch(?:b|eib)(\d*)": r"Butterkäse Scheiben \1",
    r"laugen[- ]+([a-zäöüß -]+?)[- ]+stangen?": r"Laugenstange \1",
    r"laugen[- ]+stangen?": "Laugenstange",
    r"mc[. ]+(?=mexi[ck]o\s+mix|butterk)": "METRO Chef ",
}


def expand_till_name(name: str, store: str) -> str:
    """Apply store-specific readings before the common grocery abbreviations: those of the till
    `store` prints, then the store's own, as HOFER prints Aldi's names but sells Austria's bread."""
    till = till_of(store)
    if till == "billa":
        name = billa_product_name(name)
    products = _STORE_PRODUCTS.get(till)
    if products and (product := products.get(clean_words(name))):
        return product
    for key in dict.fromkeys((till, store)):
        for pattern, expansion in _STORE_EXPANSIONS.get(key, {}).items():
            name = re.sub(pattern, expansion, name, flags=re.IGNORECASE)
    for pattern, expansion in _TILL_PHRASES.items():
        name = re.sub(rf"\b{pattern}\b", expansion, name, flags=re.IGNORECASE)
    return re.sub(r"\w+", lambda m: _TILL_WORDS.get(fold(m[0]), m[0]), name)


_GENERIC_PREFIX = re.compile(r"^(?:JA!?|WS|F&G)[ .-]+", re.IGNORECASE)
_STORE_PREFIXES = {
    "kaufland": re.compile(r"^(?:KLC|KBIO|KFAV|KGOLD|KPUR)[ .-]+", re.IGNORECASE),
    "edeka": re.compile(r"^HERZ[., ]+", re.IGNORECASE),
}


def without_till_prefix(name: str, store: str) -> str | None:
    """Try the product alone before allowing the prefix to influence the match."""
    specific = _STORE_PREFIXES.get(store)
    if prefix := (specific and specific.match(name)) or _GENERIC_PREFIX.match(name):
        return name[prefix.end() :]
    return None
