from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from litestar.testing import AsyncTestClient

from speis.app import create_app
from speis.config import Settings
from tests.conftest import PUBLIC_URL

INDEX = "<!doctype html><title>Speis</title>"


@pytest.fixture
def clean_database(migrated_database: str) -> str:
    """No reset here: static files read no data."""
    return migrated_database


@pytest.fixture
async def site(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[AsyncTestClient]:
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "app.html").write_text(INDEX)
    (static / "en").mkdir()
    for page in ("index", "impressum", "datenschutz", "en", "en/impressum", "en/datenschutz"):
        (static / f"{page}.html").write_text(f"<h1>{page}</h1>")
    (static / "sw.js").write_text("self.addEventListener('install', () => {})")
    (static / "manifest.webmanifest").write_text('{"name": "Speis"}')
    (static / "assets" / "index-Bx7f3k2a.js").write_text("console.log('app')")
    monkeypatch.chdir(tmp_path)
    async with AsyncTestClient(app=create_app(settings), base_url=PUBLIC_URL) as client:
        yield client


@pytest.mark.parametrize(
    "path", ["/", "/impressum", "/datenschutz", "/en", "/en/impressum", "/en/datenschutz"]
)
async def test_public_pages_get_static_html(site: AsyncTestClient, path: str) -> None:
    response = await site.get(path)

    assert response.status_code == 200
    assert response.text == f"<h1>{path.strip('/') or 'index'}</h1>"
    assert response.headers["content-type"].startswith("text/html")


@pytest.mark.parametrize("path", ["/login", "/scanner-test", "/h/123/add"])
async def test_client_routes_get_the_app_shell(site: AsyncTestClient, path: str) -> None:
    response = await site.get(path)

    assert response.status_code == 200
    assert response.text == INDEX
    assert response.headers["cache-control"] == "no-cache"


async def test_service_worker_is_never_cached(site: AsyncTestClient) -> None:
    response = await site.get("/sw.js")

    assert response.status_code == 200
    assert "addEventListener" in response.text
    assert response.headers["cache-control"] == "no-cache"


async def test_manifest_has_its_media_type(site: AsyncTestClient) -> None:
    response = await site.get("/manifest.webmanifest")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/manifest+json")


async def test_hashed_assets_are_immutable(site: AsyncTestClient) -> None:
    response = await site.get("/assets/index-Bx7f3k2a.js")

    assert response.status_code == 200
    assert "immutable" in response.headers["cache-control"]


@pytest.mark.parametrize("path", ["/api", "/api/unknown", "/api/auth/unknown"])
async def test_unknown_api_paths_are_not_the_app_shell(site: AsyncTestClient, path: str) -> None:
    response = await site.get(path)

    assert response.status_code == 404
    assert response.text != INDEX


@pytest.mark.parametrize("path", ["/.env", "/.git/config", "/h/123/.env", "/.well-known/x"])
async def test_dotfiles_are_not_the_app_shell(site: AsyncTestClient, path: str) -> None:
    response = await site.get(path)

    assert response.status_code == 404
    assert response.text != INDEX


async def test_responses_carry_security_headers(site: AsyncTestClient) -> None:
    response = await site.get("/")

    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert "max-age=" in response.headers["strict-transport-security"]


@pytest.mark.parametrize("path", ["/assets/waste-Dsc_Eta1.js", "/.env"])
async def test_missing_files_are_never_stored(site: AsyncTestClient, path: str) -> None:
    response = await site.get(path)

    assert response.status_code == 404
    assert response.headers["cache-control"] == "no-store"
