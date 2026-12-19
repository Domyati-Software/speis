"""Conservative matching between active food recalls and a household's stocked items."""

from __future__ import annotations

from collections.abc import Iterable
from uuid import UUID

import msgspec

from speis.foods.product_text import clean_words

# Common modifiers, packaging words, and filler words that must never trigger a recall match
# on their own.
_STOPWORDS = frozenset(
    {
        "bio",
        "oeko",
        "frisch",
        "frische",
        "frischer",
        "frisches",
        "fresh",
        "natur",
        "natural",
        "klassik",
        "classic",
        "original",
        "extra",
        "fein",
        "feine",
        "feiner",
        "mild",
        "milde",
        "scharf",
        "scharfe",
        "hot",
        "ohne",
        "mit",
        "with",
        "without",
        "und",
        "and",
        "fuer",
        "for",
        "der",
        "die",
        "das",
        "ein",
        "eine",
        "von",
        "aus",
        "zum",
        "zur",
        "nach",
        "art",
        "style",
        "gramm",
        "kilogramm",
        "liter",
        "milliliter",
        "stueck",
        "packung",
        "beutel",
        "glas",
        "dose",
        "flasche",
        "schale",
        "karton",
        "produkte",
        "produkt",
        "product",
        "products",
        "update",
        "lose",
        "ware",
        "gemahlen",
        "ganz",
        "ganze",
        "geschnitten",
        "gerieben",
        "gehackt",
        "gewuerfelt",
        "tiefgekuehlt",
        "frozen",
        "geraeuchert",
        "smoked",
        "gekocht",
        "gebraten",
        "rot",
        "rote",
        "roter",
        "red",
        "gruen",
        "gruene",
        "green",
        "weiss",
        "weisse",
        "white",
        "schwarz",
        "schwarze",
        "black",
        "gelb",
        "gelbe",
        "yellow",
        "braun",
        "braune",
        "brown",
        "klein",
        "kleine",
        "gross",
        "grosse",
        "jung",
        "alt",
        "fettarm",
        "fettarme",
        "voll",
        "halbfett",
        "leicht",
        "light",
        "zero",
        "vegan",
        "vegane",
        "vegetarisch",
        "glutenfrei",
        "laktosefrei",
    }
)

# Overly broad category-like single words that would create noisy false positives.
_TOO_GENERIC = frozenset(
    {
        "gewuerz",
        "gewuerze",
        "spice",
        "spices",
        "obst",
        "fruit",
        "gemuese",
        "vegetable",
        "vegetables",
        "fleisch",
        "meat",
        "wurst",
        "sausage",
        "kaese",
        "cheese",
        "brot",
        "bread",
        "fisch",
        "fish",
        "snack",
        "snacks",
        "suessigkeiten",
        "sweets",
        "getraenk",
        "getraenke",
        "drink",
        "drinks",
        "nuesse",
        "nuts",
        "kraeuter",
        "herbs",
        "salat",
        "salad",
        "suppe",
        "soup",
        "sosse",
        "sauce",
        "sauces",
        "teig",
        "dough",
        "reste",
        "leftovers",
        "gericht",
        "essen",
        "food",
        "aufschnitt",
        "beilage",
        "zutat",
        "zutaten",
        "pulver",
        "powder",
        "creme",
        "paste",
        "mix",
        "mischung",
        "blend",
    }
)

# Compound heads whose prefixed German nouns often mean a different product altogether
# (e.g. Erdnussbutter != Butter, Kokosmilch != Milch, Rosenwasser != Wasser).
_NO_COMPOUND_HEADS = _TOO_GENERIC | frozenset(
    {
        "butter",
        "milch",
        "milk",
        "wasser",
        "water",
        "saft",
        "juice",
        "kuchen",
        "cake",
        "zucker",
        "sugar",
        "salz",
        "salt",
        "mehl",
        "flour",
        "oel",
        "oil",
        "essig",
        "vinegar",
        "honig",
        "honey",
        "sahne",
        "rahm",
        "cream",
        "senf",
        "schinken",
        "nudel",
        "nudeln",
        "reis",
        "rice",
        "bohne",
        "bohnen",
        "beere",
        "beeren",
        "nuss",
    }
)

# Flavor-only single words that should not match on their own when they appear as a variant
# of an unrelated food (e.g. "Vanille" on a yogurt must not match a recall for "Vanille-Eis").
_FLAVOR_ONLY = frozenset(
    {
        "vanille",
        "vanilla",
        "schoko",
        "schokolade",
        "chocolate",
        "karamell",
        "caramel",
        "zitrone",
        "lemon",
        "orange",
        "erdbeer",
        "erdbeere",
        "himbeer",
        "himbeere",
        "kirsch",
        "kirsche",
        "pfirsich",
        "mango",
        "kokos",
        "coconut",
        "haselnuss",
        "mandel",
        "pistazie",
        "zimt",
        "honig",
        "kraeuter",
        "knoblauch",
        "zwiebel",
        "paprika",
        "chili",
        "curry",
        "pfeffer",
        "tomate",
        "basilikum",
    }
)

_SPELLING_CANONICAL = {
    "chilli": "chili",
    "chillipulver": "chilipulver",
    "yoghurt": "joghurt",
    "yogurt": "joghurt",
    "jogurt": "joghurt",
    "mozarella": "mozzarella",
    "catsup": "ketchup",
    "thunfisch": "thunfisch",
    "soya": "soja",
}


class StockedFood(msgspec.Struct, frozen=True):
    food_id: UUID
    name_de: str
    name_en: str
    aliases: tuple[str, ...] = ()
    needs_variant: bool = False
    variants: tuple[str, ...] = ()
    receipt_texts: tuple[str, ...] = ()


class RecallTarget(msgspec.Struct, frozen=True):
    id: str
    title: str
    product_description: str


class MatchedFoodItem(msgspec.Struct, frozen=True):
    food_id: UUID
    variants: tuple[str, ...] = ()


def _canonical(token: str) -> str:
    return _SPELLING_CANONICAL.get(token, token)


def _stem(token: str) -> str:
    """Light singularization for German/English food nouns without over-stemming."""
    if len(token) < 5:
        return token
    for suffix in ("en", "es", "e", "n", "s"):
        if token.endswith(suffix) and len(token) - len(suffix) >= 4:
            return token[: -len(suffix)]
    return token


def _tokens_of(text: str) -> tuple[str, ...]:
    return tuple(_canonical(word) for word in clean_words(text))


def _meaningful_tokens(text: str) -> tuple[str, ...]:
    tokens = [word for word in _tokens_of(text) if word not in _STOPWORDS and len(word) >= 3]
    if not any(len(word) >= 4 for word in tokens):
        return ()
    return tuple(tokens)


def _token_matches_recall(
    term: str,
    recall_tokens: tuple[str, ...],
    *,
    allow_compound_suffix: bool,
    distinct_catalog_tokens: frozenset[str],
) -> bool:
    term_stem = _stem(term)
    for recall_token in recall_tokens:
        if term == recall_token:
            return True
        if len(term) >= 5 and len(recall_token) >= 5 and term_stem == _stem(recall_token):
            return True
        if (
            allow_compound_suffix
            and len(term) >= 6
            and term not in _NO_COMPOUND_HEADS
            and recall_token not in distinct_catalog_tokens
            and len(recall_token) - len(term) >= 3
            and (recall_token.endswith(term) or _stem(recall_token).endswith(term_stem))
        ):
            return True
    return False


def _phrase_matches(
    phrase_tokens: tuple[str, ...],
    recall_tokens: tuple[str, ...],
    *,
    distinct_catalog_tokens: frozenset[str],
) -> bool:
    if not phrase_tokens:
        return False
    if len(phrase_tokens) == 1:
        single = phrase_tokens[0]
        if len(single) < 4 or single in _TOO_GENERIC:
            return False
        return _token_matches_recall(
            single,
            recall_tokens,
            allow_compound_suffix=True,
            distinct_catalog_tokens=distinct_catalog_tokens,
        )
    # Multi-word food term: every meaningful word must be present in the recall product text.
    return all(
        _token_matches_recall(
            token,
            recall_tokens,
            allow_compound_suffix=(len(token) >= 6),
            distinct_catalog_tokens=distinct_catalog_tokens,
        )
        for token in phrase_tokens
    )


def _variant_matches(
    variant_text: str,
    recall_tokens: tuple[str, ...],
    *,
    needs_variant: bool,
    distinct_catalog_tokens: frozenset[str],
) -> bool:
    tokens = _meaningful_tokens(variant_text)
    if not tokens:
        return False
    if len(tokens) == 1:
        single = tokens[0]
        if len(single) < 5 or single in _TOO_GENERIC:
            return False
        if not needs_variant and single in _FLAVOR_ONLY:
            return False
        return _token_matches_recall(
            single,
            recall_tokens,
            allow_compound_suffix=True,
            distinct_catalog_tokens=distinct_catalog_tokens,
        )
    # Multi-word variant (e.g. "Ökoland Fenchelsalami" or "Chilli Powder Extra Hot"):
    # match if all meaningful tokens match, OR if at least 2 specific tokens match, OR if a
    # specific long token (>= 7 chars, not generic/flavor-only) matches directly.
    matched = [
        token
        for token in tokens
        if _token_matches_recall(
            token,
            recall_tokens,
            allow_compound_suffix=(len(token) >= 6),
            distinct_catalog_tokens=distinct_catalog_tokens,
        )
    ]
    if len(matched) == len(tokens):
        return True
    specific_matches = [token for token in matched if len(token) >= 4 and token not in _TOO_GENERIC]
    if len(specific_matches) >= 2:
        return True
    return any(
        len(token) >= 7 and token not in _TOO_GENERIC and token not in _FLAVOR_ONLY
        for token in specific_matches
    )


def _own_single_tokens(food: StockedFood) -> set[str]:
    own: set[str] = set()
    for text in (food.name_de, food.name_en, *food.aliases):
        tokens = _meaningful_tokens(text)
        if len(tokens) == 1:
            own.add(tokens[0])
    return own


def match_recall_to_stock(
    recall: RecallTarget,
    stocked_foods: Iterable[StockedFood],
    *,
    catalog_single_tokens: frozenset[str] = frozenset(),
) -> list[MatchedFoodItem]:
    """Returns the stocked foods conservatively matched against `recall`."""
    recall_tokens = _tokens_of(f"{recall.title} {recall.product_description}")
    if not recall_tokens:
        return []

    matches: list[MatchedFoodItem] = []
    for food in stocked_foods:
        distinct_catalog = catalog_single_tokens - _own_single_tokens(food)
        generic_match = False
        if not food.needs_variant:
            for term in (food.name_de, food.name_en, *food.aliases):
                if _phrase_matches(
                    _meaningful_tokens(term),
                    recall_tokens,
                    distinct_catalog_tokens=distinct_catalog,
                ):
                    generic_match = True
                    break

        matched_variants: list[str] = []
        for variant in food.variants:
            if _variant_matches(
                variant,
                recall_tokens,
                needs_variant=food.needs_variant,
                distinct_catalog_tokens=distinct_catalog,
            ):
                matched_variants.append(variant)

        receipt_match = False
        if not generic_match and not matched_variants:
            for receipt_text in food.receipt_texts:
                if _variant_matches(
                    receipt_text,
                    recall_tokens,
                    needs_variant=food.needs_variant,
                    distinct_catalog_tokens=distinct_catalog,
                ):
                    receipt_match = True
                    break

        if generic_match or matched_variants or receipt_match:
            shown_variants = tuple(matched_variants) if matched_variants else food.variants
            matches.append(MatchedFoodItem(food_id=food.food_id, variants=shown_variants))

    return matches
