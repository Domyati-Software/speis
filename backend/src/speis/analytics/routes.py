from typing import Literal

from litestar import get
from litestar.di import NamedDependency
from msgspec import Struct

from speis.config import Settings


class AnalyticsDisabled(Struct):
    enabled: Literal[False] = False


class AnalyticsEnabled(Struct):
    enabled: Literal[True]
    api_key: str
    api_host: str


type AnalyticsConfig = AnalyticsEnabled | AnalyticsDisabled


@get("/analytics/config")
async def analytics_config(settings: NamedDependency[Settings]) -> AnalyticsConfig:
    if not settings.analytics_on:
        return AnalyticsDisabled()
    assert settings.posthog_api_key is not None
    return AnalyticsEnabled(
        enabled=True,
        api_key=settings.posthog_api_key,
        api_host=settings.posthog_host,
    )
