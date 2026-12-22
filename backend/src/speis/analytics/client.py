import logging
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from typing import Any, Protocol

import posthog

from speis.config import Settings

logger = logging.getLogger(__name__)


class Analytics(Protocol):
    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None: ...

    def capture_exception(
        self,
        exc: BaseException,
        *,
        distinct_id: str | None = None,
        properties: Mapping[str, Any] | None = None,
    ) -> None: ...

    async def aclose(self) -> None: ...


class NoopAnalytics:
    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        return None

    def capture_exception(
        self,
        exc: BaseException,
        *,
        distinct_id: str | None = None,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        return None

    async def aclose(self) -> None:
        return None


class PostHogAnalytics:
    def __init__(self, api_key: str, host: str) -> None:
        self._client = posthog.AsyncPosthog(api_key, host=host)

    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        try:
            self._client.capture(
                event,
                distinct_id=distinct_id,
                properties=dict(properties) if properties else None,
            )
        except Exception:
            logger.warning("PostHog capture failed for event %s", event, exc_info=True)

    def capture_exception(
        self,
        exc: BaseException,
        *,
        distinct_id: str | None = None,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        try:
            self._client.capture_exception(
                exc,
                distinct_id=distinct_id,
                properties=dict(properties) if properties else None,
            )
        except Exception:
            logger.warning(
                "PostHog capture_exception failed for %s", type(exc).__name__, exc_info=True
            )

    async def aclose(self) -> None:
        await self._client.shutdown()


@asynccontextmanager
async def analytics_for(
    settings: Settings, override: Analytics | None = None
) -> AsyncIterator[Analytics]:
    """Own the analytics client for one app lifespan."""
    if override is not None:
        yield override
        return
    if not settings.analytics_on:
        if settings.dev_login:
            logger.warning(
                "POSTHOG_API_KEY variable required by PostHog is missing or un-configured, "
                "this causes events to be silently missed. This error stops appearing once "
                "POSTHOG_API_KEY is configured"
            )
        yield NoopAnalytics()
        return
    assert settings.posthog_api_key is not None
    client = PostHogAnalytics(settings.posthog_api_key, settings.posthog_ingest_host)
    try:
        yield client
    finally:
        await client.aclose()
