from litestar import get
from litestar.di import NamedDependency
from msgspec import Struct

from speis.config import Settings


class AnalyticsConfig(Struct):
    enabled: bool
    api_key: str | None = None
    api_host: str | None = None


@get("/analytics/config")
async def analytics_config(settings: NamedDependency[Settings]) -> AnalyticsConfig:
    if not settings.analytics_on:
        return AnalyticsConfig(enabled=False)
    return AnalyticsConfig(
        enabled=True,
        api_key=settings.posthog_api_key,
        api_host=settings.posthog_host,
    )
