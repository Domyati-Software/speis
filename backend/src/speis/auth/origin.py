from litestar.datastructures import Headers
from litestar.exceptions import PermissionDeniedException
from litestar.middleware import ASGIMiddleware
from litestar.types import ASGIApp, Receive, Scope, Send

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# A route with this in its `opt` proves itself another way, such as a secret.
SKIP_ORIGIN_CHECK = "skip_origin_check"


def is_origin_allowed(method: str, path: str, origin: str | None, public_url: str) -> bool:
    """Unsafe requests must come from the app's own origin. Amazon signs Alexa requests."""
    if method in SAFE_METHODS or path == "/api/alexa" or path.startswith("/api/alexa/"):
        return True
    return origin == public_url


class OriginCheck(ASGIMiddleware):
    exclude_opt_key = SKIP_ORIGIN_CHECK

    def __init__(self, public_url: str) -> None:
        self.public_url = public_url

    async def handle(self, scope: Scope, receive: Receive, send: Send, next_app: ASGIApp) -> None:
        origin = Headers.from_scope(scope).get("origin")
        if not is_origin_allowed(
            scope.get("method", "GET"), scope["path"], origin, self.public_url
        ):
            raise PermissionDeniedException("Cross-origin request rejected")
        await next_app(scope, receive, send)
