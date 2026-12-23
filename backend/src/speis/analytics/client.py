import asyncio
import logging
import re
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Protocol

import posthog
from litestar.datastructures import Headers, State
from litestar.middleware import ASGIMiddleware
from litestar.types import ASGIApp, Receive, Scope, Send
from posthog import contexts

from speis.config import Settings

logger = logging.getLogger(__name__)

_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_SCRUBBED_PROPS = (
    "$request_path",
    "$current_url",
    "$request_method",
    "$ip",
    "$user_agent",
    "$raw_user_agent",
    "$pathname",
    "$host",
)
_SHUTDOWN_TIMEOUT_SECONDS = 5.0
_PENDING_STATE_KEY = "_pending_analytics"


def _scrub_event(event: dict[str, Any]) -> dict[str, Any]:
    """Strip ambient request metadata and exception messages before any event leaves Speis."""
    props = event.get("properties")
    if isinstance(props, dict):
        for key in _SCRUBBED_PROPS:
            props.pop(key, None)
        exceptions = props.get("$exception_list")
        if isinstance(exceptions, list):
            for entry in exceptions:
                if not isinstance(entry, dict):
                    continue
                entry["value"] = entry.get("type") or "Exception"
                entry.pop("raw_value", None)
                stacktrace = entry.get("stacktrace")
                if isinstance(stacktrace, dict):
                    for frame in stacktrace.get("frames", ()):
                        if isinstance(frame, dict):
                            frame.pop("vars", None)
    return event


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


@dataclass(frozen=True)
class PendingEvent:
    distinct_id: str
    event: str
    properties: dict[str, Any] | None


class RequestAnalytics:
    """Buffers events captured during a DB transaction until commit succeeds."""

    def __init__(self, sink: Analytics) -> None:
        self._sink = sink
        self._pending: list[PendingEvent] = []

    def capture(
        self,
        distinct_id: str,
        event: str,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        self._pending.append(
            PendingEvent(distinct_id, event, dict(properties) if properties else None)
        )

    def capture_exception(
        self,
        exc: BaseException,
        *,
        distinct_id: str | None = None,
        properties: Mapping[str, Any] | None = None,
    ) -> None:
        self._sink.capture_exception(exc, distinct_id=distinct_id, properties=properties)

    def flush(self) -> None:
        pending = self._pending
        self._pending = []
        for item in pending:
            try:
                self._sink.capture(item.distinct_id, item.event, item.properties)
            except Exception:
                logger.warning("PostHog capture failed for event %s", item.event, exc_info=True)

    def discard(self) -> None:
        self._pending.clear()

    async def aclose(self) -> None:
        return None


def request_analytics(state: State, scope: Scope) -> RequestAnalytics:
    req_state: dict[str, Any] = scope.setdefault("state", {})
    existing = req_state.get(_PENDING_STATE_KEY)
    if isinstance(existing, RequestAnalytics):
        return existing
    pending = RequestAnalytics(state.analytics)
    req_state[_PENDING_STATE_KEY] = pending
    return pending


class AnalyticsSession(ASGIMiddleware):
    """Attach only a validated browser PostHog session ID to /api requests."""

    async def handle(self, scope: Scope, receive: Receive, send: Send, next_app: ASGIApp) -> None:
        if scope.get("type") != "http" or not scope.get("path", "").startswith("/api/"):
            await next_app(scope, receive, send)
            return
        session_id = Headers.from_scope(scope).get("x-posthog-session-id")
        if not session_id or not _SESSION_ID_RE.fullmatch(session_id):
            await next_app(scope, receive, send)
            return
        with contexts.new_context(capture_exceptions=False):
            contexts.set_context_session(session_id)
            await next_app(scope, receive, send)


class PostHogAnalytics:
    def __init__(self, api_key: str, host: str) -> None:
        self._client = posthog.AsyncPosthog(api_key, host=host, before_send=_scrub_event)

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
        try:
            await asyncio.wait_for(self._client.shutdown(), timeout=_SHUTDOWN_TIMEOUT_SECONDS)
        except TimeoutError:
            logger.warning("PostHog shutdown timed out after %ss", _SHUTDOWN_TIMEOUT_SECONDS)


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
    client = PostHogAnalytics(settings.posthog_api_key, settings.posthog_ingest_host)
    try:
        yield client
    finally:
        await client.aclose()
