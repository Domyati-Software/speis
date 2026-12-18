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

    def shutdown(self) -> None: ...


class NoopAnalytics:
    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        return None

    def shutdown(self) -> None:
        return None


class PostHogAnalytics:
    def __init__(self, api_key: str, host: str) -> None:
        self._client = posthog.Posthog(api_key, host=host)

    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        try:
            self._client.capture(
                distinct_id=distinct_id,
                event=event,
                properties=dict(properties) if properties else None,
            )
        except Exception:
            logger.warning("PostHog capture failed for event %s", event, exc_info=True)

    def shutdown(self) -> None:
        self._client.shutdown()


@asynccontextmanager
async def analytics_for(
    settings: Settings, override: Analytics | None = None
) -> AsyncIterator[Analytics]:
    """Own the analytics client for one app lifespan."""
    if override is not None:
        yield override
        return
    if not settings.analytics_on:
        yield NoopAnalytics()
        return
    assert settings.posthog_api_key is not None
    client = PostHogAnalytics(settings.posthog_api_key, settings.posthog_host)
    try:
        yield client
    finally:
        client.shutdown()
