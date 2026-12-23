"""Which words of a line an empty variety loses. Pure: no network and no dspy."""

from __future__ import annotations

from speis.foods.catalog import CatalogFood
from speis.foods.product_text import clean_words
from speis.receipts.variety import letters, stands_for


def unsaid_words(printed: str, food: CatalogFood) -> list[str]:
    """Words of the line that the food's own names leave unsaid, so an empty variety loses them."""
    names = [letters(name) for name in (food.name.de, *food.aliases)]
    return [
        word
        for word in clean_words(printed)
        if len(letters(word)) > 3 and not any(stands_for(letters(word), name) for name in names)
    ]
