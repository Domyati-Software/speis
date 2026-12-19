import re
import time
from importlib.metadata import version

import httpx
import msgspec

from speis.domain import Locale

PRODUCT_PATH = "/api/v2/product/{code}"
TIMEOUT_SECONDS = 3.0
# Asked for any product type, Open Food Facts redirects a product of a sister database there.
# Only pet food can match the catalog, so only that redirect is followed.
PET_FOOD_HOST = "world.openpetfoodfacts.org"
FIELDS = "product_name,product_name_de,product_name_en,brands,quantity,categories_tags"
# Open Food Facts blocks an IP that asks too often, which would break lookups for everyone, so
# an answer, a miss included, is kept for a while. A failure is not an answer and is not kept.
# The oldest entry goes when the cache is full.
CACHE_SECONDS = 600.0
CACHE_SIZE = 10_000
_cache: dict[tuple[str, str], tuple[float, "OffProduct | None"]] = {}


class OffProduct(msgspec.Struct, frozen=True):
    product_name: str | None = None
    product_name_de: str | None = None
    product_name_en: str | None = None
    brands: str | None = None
    quantity: str | None = None
    categories_tags: list[str] = msgspec.field(default_factory=list)

    def name(self, locale: Locale) -> str | None:
        localized = self.product_name_de if locale == "de" else self.product_name_en
        return (localized or self.product_name or "").strip() or None


# "40 g", "1,5 l", "10 Stück" at the end of a name.
_QUANTITY = re.compile(
    r"\s*[-,]?\s*\d+(?:[.,]\d+)?\s*(?:mg|g|gr|kg|ml|cl|l|ltr|stück|stk)\.?$", re.IGNORECASE
)
_EDGES = " -\u2013,·|/"


def without_brand(name: str, brands: str | None) -> str:
    """The product name as a variety: without its brands and a trailing quantity, since a variety
    never names a brand. A name that is only its brand, such as "Nutella", stays as it is."""
    text = name
    for brand in sorted((b.strip() for b in (brands or "").split(",")), key=len, reverse=True):
        if brand:
            text = re.sub(rf"(?<!\w){re.escape(brand)}(?!\w)", " ", text, flags=re.IGNORECASE)
    text = _QUANTITY.sub("", " ".join(text.split())).strip(_EDGES)
    return text or name


class _Unavailable(Exception):
    """Open Food Facts was slow or failed, so it said nothing about the barcode."""


class _Response(msgspec.Struct):
    status: int = 0
    product: OffProduct | None = None


def user_agent(public_url: str) -> str:
    return f"Speis/{version('speis')} ({public_url})"


async def fetch_product(code: str, public_url: str, off_url: str) -> OffProduct | None:
    """The product for a barcode, or None when Open Food Facts does not know it, is slow, or
    fails. The caller shows a hint and stores nothing."""
    key = (off_url, code)
    now = time.monotonic()
    if (cached := _cache.get(key)) and now - cached[0] < CACHE_SECONDS:
        return cached[1]
    try:
        product = await _ask(code, public_url, off_url)
    except _Unavailable:
        return None
    _cache.pop(key, None)
    if len(_cache) >= CACHE_SIZE:
        del _cache[next(iter(_cache))]
    _cache[key] = (now, product)
    return product


async def _ask(code: str, public_url: str, off_url: str) -> OffProduct | None:
    try:
        async with httpx.AsyncClient(
            timeout=TIMEOUT_SECONDS, headers={"user-agent": user_agent(public_url)}
        ) as http:
            response = await http.get(
                off_url + PRODUCT_PATH.format(code=code),
                params={"fields": FIELDS, "product_type": "all"},
            )
            if (redirect := response.next_request) is not None:
                if redirect.url.host != PET_FOOD_HOST:
                    return None
                response = await http.send(redirect)
        if response.status_code == 404:
            return None
        response.raise_for_status()
        body = msgspec.json.decode(response.content, type=_Response)
    except (httpx.HTTPError, msgspec.DecodeError, msgspec.ValidationError) as error:
        raise _Unavailable from error
    return body.product if body.status == 1 else None
