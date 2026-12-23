from datetime import datetime
from typing import Any
from uuid import UUID

from litestar import Controller, Request, get
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException
from litestar.params import FromPath, SkipValidation
from msgspec import Struct, structs
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics
from speis.barcodes.off import OffProduct, fetch_product
from speis.barcodes.resolution import (
    Known,
    Product,
    Resolution,
    Suggested,
    Unknown,
    predict_product,
)
from speis.barcodes.retail import retail_product
from speis.barcodes.rules import OffFood, is_valid_barcode
from speis.config import Settings
from speis.db.models import BarcodeAlias, Food, User
from speis.domain import Locale
from speis.foods.catalog import active_catalog_keys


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
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> Resolution:
        if not is_valid_barcode(code):
            raise ClientException("invalid_barcode", status_code=422)
        resolution = await _resolve_code(
            db_session, household_id, code, request.user.locale, settings
        )
        outcome = (
            "known"
            if isinstance(resolution, Known)
            else "suggested"
            if isinstance(resolution, Suggested)
            else "unknown"
        )
        analytics.capture(
            str(request.user.id),
            "barcode_scanned",
            {"household_id": str(household_id), "outcome": outcome},
        )
        return resolution


async def _resolve_code(
    db_session: AsyncSession,
    household_id: UUID,
    code: str,
    locale: Locale,
    settings: Settings,
) -> Resolution:
    known = (
        await db_session.execute(
            select(BarcodeAlias.food_id, BarcodeAlias.variant, BarcodeAlias.pack_size).where(
                BarcodeAlias.household_id == household_id, BarcodeAlias.barcode == code
            )
        )
    ).one_or_none()
    if known is not None:
        return Known(*known)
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

    prediction = predict_product(source, locale)
    if not prediction.tags:
        return prediction.resolve(())
    rows = await db.execute(
        select(Food.id, Food.off_categories, Food.off_name_words)
        .where(
            Food.visible_to(household_id),
            or_(Food.key.is_(None), Food.key.in_(active_catalog_keys())),
        )
        .order_by(Food.key)
    )
    return prediction.resolve([OffFood(*row) for row in rows])
