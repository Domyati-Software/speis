import mimetypes
from pathlib import Path

from litestar import Request, Response, Router, get
from litestar.datastructures import CacheControlHeader
from litestar.exceptions import NotFoundException
from litestar.params import FromPath
from litestar.response import File
from litestar.static_files import create_static_files_router

mimetypes.add_type("application/manifest+json", ".webmanifest")

STATIC_DIR = Path("static")
NO_CACHE = CacheControlHeader(no_cache=True)


def resolve_static_file(static_dir: Path, path: str) -> Path | None:
    """The built file at `path`, the SPA entry point for client routes, or None for API paths
    and dotfiles. Scanners probe for `/.env` and `/.git/config`, and the app shell would answer
    them with 200."""
    relative = path.strip("/")
    if relative == "api" or relative.startswith("api/"):
        return None
    if any(part.startswith(".") for part in relative.split("/")):
        return None
    root = static_dir.resolve()
    candidate = (root / relative).resolve()
    if relative and candidate.is_relative_to(root) and candidate.is_file():
        return candidate
    # Public pages have their own HTML. All other client routes use the noindex shell.
    if not relative:
        page = root / "index.html"
    elif relative in {"impressum", "datenschutz", "en", "en/impressum", "en/datenschutz"}:
        page = root / f"{relative}.html"
    else:
        page = root / "app.html"
    return page if page.is_file() else None


def frontend_file(path: str) -> File:
    file = resolve_static_file(STATIC_DIR, path)
    if file is None:
        raise NotFoundException()
    return File(file, filename=file.name, content_disposition_type="inline")


@get("/", include_in_schema=False, cache_control=NO_CACHE, sync_to_thread=False)
def serve_index() -> File:
    return frontend_file("")


@get("/{path:path}", include_in_schema=False, cache_control=NO_CACHE, sync_to_thread=False)
def serve_frontend(path: FromPath[str]) -> File:
    return frontend_file(path)


def not_found(_: Request, exc: NotFoundException) -> Response:
    """A 404 that nobody stores. During a rolling deploy the old container answers 404 for the
    new build's assets, and Cloudflare would keep that 404 at the edge and tell browsers to keep
    it for hours, so the service worker's install fails long after the deploy ends."""
    return Response(
        {"status_code": exc.status_code, "detail": exc.detail},
        status_code=exc.status_code,
        headers={"Cache-Control": "no-store"},
    )


def frontend_router() -> Router:
    assets = create_static_files_router(
        path="/assets",
        directories=[STATIC_DIR / "assets"],
        cache_control=CacheControlHeader(max_age=31_536_000, public=True, immutable=True),
    )
    return Router(
        path="/",
        route_handlers=[assets, serve_index, serve_frontend],
        exception_handlers={NotFoundException: not_found},
    )
