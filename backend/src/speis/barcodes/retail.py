"""Resolve a retail barcode using the request's PostgreSQL session."""

from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.off import OffProduct
from speis.db.models import RetailBarcode


async def retail_product(db: AsyncSession, code: str) -> OffProduct | None:
    product = await db.get(RetailBarcode, code)
    if product is None:
        return None
    return OffProduct(
        product_name=product.name,
        product_name_de=product.name_de,
        product_name_en=product.name_en,
        brands=product.brand,
        quantity=product.quantity,
        categories_tags=product.categories,
    )
