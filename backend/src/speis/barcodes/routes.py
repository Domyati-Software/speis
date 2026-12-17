from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from typing import Any
from uuid import UUID

from litestar import Controller, Request, get
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException
from litestar.params import FromPath
from msgspec import Struct, structs
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.off import OffProduct, fetch_product, without_brand
from speis.barcodes.retail import retail_product
from speis.barcodes.rules import OffFood, is_valid_barcode, match_categories
from speis.config import Settings
from speis.db.models import BarcodeAlias, Food, User
from speis.domain import Category, Locale
from speis.foods.catalog import active_catalog_keys, built_in_food_id, match_category_tags
from speis.foods.product_names import ProductMatch, barcode_brand_kind, barcode_match


class Alias(Struct):
    """`linked_by` is None for a member who is gone. `picked` is false when the member kept the
    food Speis guessed."""

    barcode: str
    food_id: UUID
    variant: str | None
    pack_size: int | None
    linked_by: UUID | None
    linked_at: datetime
    picked: bool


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


class Unknown(Struct, tag="unknown", omit_defaults=True):
    product: Product | None
    suggested_category: Category | None = None
    suggested_name: str | None = None
    suggested_variant: str | None = None


Resolution = Known | Suggested | Unknown


class BarcodesController(Controller):
    path = "/barcodes"

    @get("")
    async def aliases(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[Alias]:
        rows = await db_session.execute(
            select(
                BarcodeAlias.barcode,
                BarcodeAlias.food_id,
                BarcodeAlias.variant,
                BarcodeAlias.pack_size,
                BarcodeAlias.linked_by,
                BarcodeAlias.linked_at,
                BarcodeAlias.picked,
            )
            .where(BarcodeAlias.household_id == household_id)
            .order_by(BarcodeAlias.barcode)
        )
        return [Alias(*row) for row in rows]

    @get("/{code:str}/resolve")
    async def resolve(
        self,
        household_id: FromPath[UUID],
        code: FromPath[str],
        request: Request[User, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> Resolution:
        if not is_valid_barcode(code):
            raise ClientException("invalid_barcode", status_code=422)
        known = (
            await db_session.execute(
                select(BarcodeAlias.food_id, BarcodeAlias.variant, BarcodeAlias.pack_size).where(
                    BarcodeAlias.household_id == household_id, BarcodeAlias.barcode == code
                )
            )
        ).one_or_none()
        if known is not None:
            return Known(*known)
        locale = request.user.locale
        retail = await retail_product(db_session, code)
        fallback = None
        if retail is not None:
            local = await _resolve_product(db_session, household_id, retail, locale)
            if not isinstance(local, Product):
                return local
            fallback = local

        # Only missing or unclassified, untagged products need a live lookup.
        live = await fetch_product(code, settings.public_url, settings.off_url)
        if live is None:
            return Unknown(fallback)
        result = await _resolve_product(db_session, household_id, live, locale)
        if isinstance(result, Suggested):
            return result
        if fallback and fallback.name:
            if isinstance(result, Unknown):
                return structs.replace(
                    result,
                    product=fallback,
                    suggested_name=result.suggested_name
                    or (fallback.name if result.suggested_category else None),
                )
            return Unknown(fallback)
        return Unknown(result) if isinstance(result, Product) else result


async def _resolve_product(
    db: AsyncSession, household_id: UUID, source: OffProduct, locale: Locale
) -> Suggested | Unknown | Product:
    """Return a bare product hint only when missing categories warrant a live lookup."""

    async def load_foods() -> list[OffFood]:
        rows = await db.execute(
            select(Food.id, Food.off_categories, Food.off_name_words)
            .where(
                Food.visible_to(household_id),
                or_(Food.key.is_(None), Food.key.in_(active_catalog_keys())),
            )
            .order_by(Food.key)
        )
        return [OffFood(*row) for row in rows]

    _, result = await resolve_product(source, locale, load_foods)
    return result


async def resolve_product(
    source: OffProduct, locale: Locale, load_foods: Callable[[], Awaitable[Sequence[OffFood]]]
) -> tuple[ProductMatch | None, Suggested | Unknown | Product]:
    """The name prediction and the local result. Load tag mappings only when needed."""
    full_name = source.name(locale)
    product = Product(
        name=full_name and without_brand(full_name, source.brands),
        quantity=source.quantity or None,
    )
    match = barcode_match(
        full_name or "",
        product.name or "",
        source.brands,
        for_babies="en:baby-foods" in (source.categories_tags or ()),
    )
    if match is None:
        return match, Unknown(product)
    brand_kind = barcode_brand_kind(full_name or "", product.name or "", source.brands)
    if brand_kind == "brand_as_food" and match.suggested_category is not None:
        return match, Unknown(
            product,
            suggested_category=match.suggested_category,
            suggested_name=match.suggested_name or product.name,
            suggested_variant=match.suggested_variant,
        )
    if match.preferred and brand_kind in ("curated", "single_food"):
        return match, Suggested([match.preferred], product)
    if source.categories_tags:
        foods = await load_foods()
        if matches := match_categories(source.categories_tags, full_name or "", foods):
            # A broad chicken tag can be the only mapped tag on a box of nuggets.
            if (
                match.preferred is not None
                and match.preferred == built_in_food_id("chicken_nuggets")
                and matches == [built_in_food_id("chicken_breast")]
                and "en:chickens" in source.categories_tags
            ):
                return match, Suggested([match.preferred], product)
            return match, Suggested(matches, product)
    if match.preferred:
        return match, Suggested([match.preferred], product)
    if match.suggested_category is not None:
        return match, Unknown(
            product,
            suggested_category=match.suggested_category,
            suggested_name=match.suggested_name or product.name,
            suggested_variant=match.suggested_variant,
        )
    if source.categories_tags:
        if (cat := match_category_tags(source.categories_tags)) is not None:
            return match, Unknown(product, suggested_category=cat, suggested_name=product.name)
        return match, Unknown(product)
    return match, product
