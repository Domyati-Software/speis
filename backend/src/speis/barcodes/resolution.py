"""Local barcode resolution shared by household lookups and offline catalog review."""

from collections.abc import Sequence
from uuid import UUID

from msgspec import Struct

from speis.barcodes.off import OffProduct, without_brand
from speis.barcodes.rules import OffFood, match_categories
from speis.domain import Category, Locale
from speis.foods.catalog import built_in_food_id, match_category_tags
from speis.foods.product_names import ProductMatch, barcode_prediction


class Product(Struct):
    """Package name and quantity shown as hints when resolving a barcode."""

    name: str | None
    quantity: str | None


class Known(Struct, tag="known", omit_defaults=True):
    food_id: UUID
    variant: str | None
    pack_size: int | None = None
    """The pieces in this package, remembered for a food counted by the piece."""


class Suggested(Struct, tag="suggested", omit_defaults=True):
    food_ids: list[UUID]
    product: Product | None
    variant: str | None = None
    """The variety of the first food on a receipt line, empty when the line names none."""


class Unknown(Struct, tag="unknown", omit_defaults=True):
    product: Product | None
    suggested_category: Category | None = None
    suggested_name: str | None = None
    suggested_variant: str | None = None


Resolution = Known | Suggested | Unknown


class ProductPrediction(Struct, frozen=True):
    """The name match and only those tags that may still influence the decision."""

    product: Product
    full_name: str
    match: ProductMatch | None
    tags: Sequence[str]

    def resolve(self, foods: Sequence[OffFood]) -> Suggested | Unknown | Product:
        """A bare product leaves the decision open for a live lookup."""
        match = self.match
        if match is None:
            return Unknown(self.product)
        if self.tags:
            matches = match_categories(self.tags, self.full_name, foods)
            if matches and not self._generic_chicken_match(matches):
                return Suggested(matches, self.product)
        if match.preferred:
            return Suggested([match.preferred], self.product)
        if match.suggested_category is not None:
            return Unknown(
                self.product,
                suggested_category=match.suggested_category,
                suggested_name=match.suggested_name or self.product.name,
                suggested_variant=match.suggested_variant,
            )
        if not self.tags:
            return self.product
        category = match_category_tags(self.tags)
        return Unknown(
            self.product,
            suggested_category=category,
            suggested_name=self.product.name if category else None,
        )

    def _generic_chicken_match(self, matches: list[UUID]) -> bool:
        return (
            "en:chickens" in self.tags
            and self.match is not None
            and self.match.preferred == built_in_food_id("chicken_nuggets")
            and matches == [built_in_food_id("chicken_breast")]
        )


def predict_product(source: OffProduct, locale: Locale) -> ProductPrediction:
    full_name = source.name(locale)
    product = Product(
        name=full_name and without_brand(full_name, source.brands),
        quantity=source.quantity or None,
    )
    tags = source.categories_tags
    match, kind = barcode_prediction(
        full_name or "",
        product.name or "",
        source.brands,
        for_babies="en:baby-foods" in tags,
    )
    if (
        match is None
        or (kind == "brand_as_food" and match.suggested_category is not None)
        or (kind in ("curated", "single_food") and match.preferred is not None)
    ):
        tags = []
    return ProductPrediction(product, full_name or "", match, tags)
