import logging

from litestar.datastructures import Headers
from litestar.types import Message, Scope

logger = logging.getLogger(__name__)

# The container healthcheck calls this every 30 seconds, and its lines would bury the real ones.
QUIET_PATHS = frozenset({"/api/health"})


def client_ip(headers: Headers, peer: str | None) -> str:
    """The visitor's address. Requests reach the app through Cloudflare and Traefik, so the
    socket peer is the proxy, and Cloudflare names the visitor in `CF-Connecting-IP`."""
    if forwarded := headers.get("cf-connecting-ip"):
        return forwarded
    if forwarded := headers.get("x-forwarded-for"):
        return forwarded.split(",")[0].strip()
    return peer or "-"


def _sanitize(value: str) -> str:
    """Replaces control characters such as CR/LF so untrusted headers cannot forge log lines."""
    return "".join(ch if ch >= " " and ch != "\x7f" else " " for ch in value)


def route_label(scope: Scope) -> str:
    # Only the router's template is safe. Parameters and queries can carry credentials.
    return scope.get("path_template") or "<unmatched>"


async def log_access(message: Message, scope: Scope) -> None:
    """Logs one line per HTTP response with the visitor's address, country and user agent, which
    uvicorn's access log leaves out. A `before_send` hook, unlike middleware, also sees the 404s
    and 405s of paths that match no route, which is most of what scanners send."""
    if message["type"] != "http.response.start" or scope["path"] in QUIET_PATHS:
        return
    headers = Headers.from_scope(scope)
    peer = scope.get("client")
    fields = {
        "client_ip": _sanitize(client_ip(headers, peer[0] if peer else None)),
        "country": _sanitize(headers.get("cf-ipcountry", "-")),
        "method": _sanitize(scope.get("method", "-")),
        "path": route_label(scope),
        "status": message["status"],
        "user_agent": _sanitize(headers.get("user-agent", "-")),
    }
    logger.info(
        '%(client_ip)s %(country)s "%(method)s %(path)s" %(status)d "%(user_agent)s"',
        fields,
        extra=fields,
    )
