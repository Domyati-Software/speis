from typing import Any

import httpx
from litestar import Request, Response, get, route
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import NotFoundException, ValidationException
from litestar.params import FromPath
from msgspec import Struct

from speis.config import Settings

STATIC_HOSTS = {
    "https://eu.i.posthog.com": "https://eu-assets.i.posthog.com",
    "https://us.i.posthog.com": "https://us-assets.i.posthog.com",
}
FORWARDED_REQUEST_HEADERS = ("content-type", "content-encoding", "accept", "user-agent")


class AnalyticsConfig(Struct):
    enabled: bool
    api_key: str | None = None
    api_host: str = "/api/t"


def upstream_url(posthog_host: str, path: str, query: str) -> str:
    cleaned = path.lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise ValidationException("Invalid analytics path")
    if cleaned == "static" or cleaned.startswith("static/"):
        base = STATIC_HOSTS.get(posthog_host, posthog_host)
    else:
        base = posthog_host
    target = f"{base}/{cleaned}"
    return f"{target}?{query}" if query else target


@get("/analytics/config")
async def analytics_config(settings: NamedDependency[Settings]) -> AnalyticsConfig:
    if not settings.analytics_on:
        return AnalyticsConfig(enabled=False)
    return AnalyticsConfig(
        enabled=True,
        api_key=settings.posthog_api_key,
        api_host="/api/t",
    )


@route("/t/{path:path}", http_method=["GET", "POST"], include_in_schema=False)
async def posthog_proxy(
    path: FromPath[str],
    request: Request[Any, Any, State],
    settings: NamedDependency[Settings],
) -> Response[Any]:
    if not settings.analytics_on:
        raise NotFoundException()
    target = upstream_url(settings.posthog_host, path, request.url.query)
    headers = {
        name: value
        for name in FORWARDED_REQUEST_HEADERS
        if (value := request.headers.get(name)) is not None
    }
    body = await request.body() if request.method == "POST" else None
    try:
        async with httpx.AsyncClient(timeout=10) as http:
            upstream = await http.request(
                request.method,
                target,
                content=body,
                headers=headers,
            )
    except httpx.HTTPError:
        return Response({"detail": "Analytics upstream unavailable"}, status_code=502)
    response_headers: dict[str, str] = {}
    if cache_control := upstream.headers.get("cache-control"):
        response_headers["cache-control"] = cache_control
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type"),
        headers=response_headers,
    )
