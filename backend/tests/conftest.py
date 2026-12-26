import logging
import os
import pickle
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import AsyncExitStack
from datetime import datetime, tzinfo
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

import anyio
import anyio.to_process
import anyio.to_thread
import pytest
import pytest_asyncio
import respx
from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from alembic import command
from alembic.config import Config
from anyio.from_thread import BlockingPortal
from httpx import Response
from joserfc import jwt
from joserfc.jwk import KeySet, RSAKey
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from speis.app import create_app
from speis.auth.google import JWKS_URI, TOKEN_ENDPOINT
from speis.barcodes import off
from speis.cli import run_sync_foods
from speis.config import Settings
from speis.db.models import PushSubscription
from speis.notifications.push import Push, PushResult
from speis.receipts.identifying import Identifier
from tests.database import local_database
from tests.mcp_helpers import create_mcp_token
from tests.stock_helpers import Home

PUBLIC_URL = "https://speis.test"
EMAIL_INGEST_SECRET = "test-inbound-secret-with-32-bytes"
EMAIL_INGEST_MAIL_DOMAIN = "bon.speis.test"
VAPID_PUBLIC_KEY = (
    "BFjRzAdWVt5dQ7-rp1XZvCATQPaJ9vlP4dtIbuMyaaVXx4wyUR4hl9ZSrm5vSkE047zSPVWlvtUBGzYptEEko8U"
)
VAPID_PRIVATE_KEY = "DSPiyVvdSK_YK4AtmsomRE5WaYVM7oKILVf89acLPyE"


@pytest.fixture
def settings(clean_database: str) -> Settings:
    return Settings(
        database_url=clean_database,
        public_url=PUBLIC_URL,
        google_client_id="test-client-id",
        google_client_secret="test-client-secret",
        cookie_secret=b"test-cookie-secret-with-32-bytes",
        email_ingest_secret=EMAIL_INGEST_SECRET,
        email_ingest_mail_domain=EMAIL_INGEST_MAIL_DOMAIN,
        vapid_public_key=VAPID_PUBLIC_KEY,
        vapid_private_key=VAPID_PRIVATE_KEY,
    )


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        action="store",
        default=None,
        help="Run only shard I of N (1-based, e.g. --shard=1/3).",
    )


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    shard = config.getoption("--shard")
    if not shard:
        return
    try:
        index_s, total_s = shard.split("/", 1)
        index, total = int(index_s), int(total_s)
    except ValueError as exc:
        raise pytest.UsageError(f"Invalid --shard {shard!r}; expected I/N (e.g. 1/3).") from exc
    if not (1 <= index <= total):
        raise pytest.UsageError(f"Invalid --shard {shard!r}; require 1 <= I <= N.")
    items[:] = items[index - 1 :: total]


@pytest.fixture(scope="session")
def database_url() -> Iterator[str]:
    # CI supplies separate databases for its two suites. Respect explicit overrides too.
    url = os.environ.get("TEST_DATABASE_URL")
    # Shells opened before worktree isolation can still export the old shared default.
    if url and (
        os.environ.get("CI_TEST_POSTGRES")
        or url != "postgresql+asyncpg://speis:speis@localhost:54329/speis_test"
    ):
        yield url
    else:
        with local_database() as url:
            yield url


@pytest.fixture(scope="session")
def migrated_database(database_url: str) -> str:
    config = Config(Path(__file__).parents[1] / "alembic.ini")
    config.attributes["database_url"] = database_url
    config.attributes["configure_logging"] = False
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    return database_url


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def reset_engine(migrated_database: str) -> AsyncIterator[AsyncEngine]:
    await run_sync_foods(migrated_database)
    engine = create_async_engine(migrated_database)
    try:
        async with engine.begin() as connection:
            await connection.execute(text("drop schema if exists snapshot cascade"))
            await connection.execute(text("create schema snapshot"))
            await connection.execute(text("create table snapshot.foods as table foods"))
            await connection.execute(text("create table snapshot.food_terms as table food_terms"))
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture(loop_scope="session")
async def clean_database(migrated_database: str, reset_engine: AsyncEngine) -> str:
    """All database users, including app clients, take settings. Pure tests need no reset.

    Only the reset engine lives on the session loop. Each test still gets its own
    transaction for the reset and creates its own application connections.
    """
    async with reset_engine.begin() as connection:
        tables = await connection.scalars(
            text(
                "select tablename from pg_tables"
                " where schemaname = 'public'"
                " and tablename not in ('alembic_version', 'retail_barcodes')"
            )
        )
        await connection.execute(text(f"truncate {', '.join(tables)} cascade"))
        await connection.execute(text("insert into foods select * from snapshot.foods"))
        await connection.execute(text("insert into food_terms select * from snapshot.food_terms"))
    return migrated_database


@pytest.fixture(autouse=True)
def isolated_alchemy_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    # These process-wide registries outlive disposed test apps. Keep names unique
    # within each test without accumulating thousands of names across the suite.
    for name in (
        "_SESSION_SCOPE_KEY_REGISTRY",
        "_ENGINE_APP_STATE_KEY_REGISTRY",
        "_SESSIONMAKER_APP_STATE_KEY_REGISTRY",
    ):
        monkeypatch.setattr(SQLAlchemyAsyncConfig, name, set())


@pytest.fixture(autouse=True)
def unhurried_pdf_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    # A PDF is read in a worker process. On a busy machine its start alone can take the seconds
    # a user waits, and a model's answer then replaces the parser's. A test of that limit sets
    # its own.
    monkeypatch.setattr("speis.receipts.routes.READ_SECONDS", 60)


@pytest.fixture(autouse=True)
def forget_open_food_facts() -> None:
    off._cache.clear()


def _pickled[T](job: Callable[..., T], args: tuple[Any, ...]) -> T:
    """Runs `job` with everything pickled both ways, as on its way to a worker process and back."""
    job, args = pickle.loads(pickle.dumps((job, args)))
    try:
        return pickle.loads(pickle.dumps(job(*args)))
    except Exception as error:
        raise pickle.loads(pickle.dumps(error)) from error


async def _in_thread[T](
    job: Callable[..., T],
    *args: Any,
    cancellable: bool = False,
    limiter: anyio.CapacityLimiter | None = None,
) -> T:
    return await anyio.to_thread.run_sync(
        _pickled, job, args, abandon_on_cancel=cancellable, limiter=limiter
    )


@pytest.fixture(autouse=True)
def reads_in_a_thread(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """AnyIO keeps its worker processes per event loop and each test has its own loop, so every
    test that reads a receipt would start a process and import the parsers again. OCR tests and
    `worker_process` tests keep the real one, as only a process can be killed at a deadline."""
    if not any(request.node.get_closest_marker(name) for name in ("ocr", "worker_process")):
        monkeypatch.setattr(anyio.to_process, "run_sync", _in_thread)


class FakePush:
    """A push service that keeps what it was sent. `answers` sets what a phone answers."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, Push]] = []
        self.answers: dict[str, PushResult] = {}

    async def __call__(self, subscription: PushSubscription, push: Push) -> PushResult:
        self.sent.append((subscription.endpoint, push))
        return self.answers.get(subscription.endpoint, "sent")


@pytest.fixture
async def sessions(settings: Settings) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """Database sessions outside a request, as the reminder loop opens them."""
    engine = create_async_engine(settings.database_url)
    yield async_sessionmaker(engine)
    await engine.dispose()


type Logged = Callable[[str], list[logging.LogRecord]]


@pytest.fixture
def logged() -> Iterator[Logged]:
    """`logged("speis.errors")` collects what that logger writes from then on. caplog misses it,
    as the app's logging config resets the root's handlers."""
    attached: list[tuple[logging.Logger, logging.Handler]] = []

    def watch(name: str) -> list[logging.LogRecord]:
        records: list[logging.LogRecord] = []
        handler = logging.Handler()
        handler.emit = records.append  # type: ignore[method-assign]
        logger = logging.getLogger(name)
        logger.addHandler(handler)
        attached.append((logger, handler))
        return records

    yield watch
    for logger, handler in attached:
        logger.removeHandler(handler)


@pytest.fixture
def pushes() -> FakePush:
    return FakePush()


@pytest.fixture
async def client(settings: Settings, pushes: FakePush) -> AsyncIterator[AsyncTestClient]:
    app = create_app(settings, push=pushes)
    async with AsyncTestClient(app=app, base_url=PUBLIC_URL) as client:
        client.follow_redirects = False
        yield client


class FakeGoogle:
    """Google's token endpoint and published keys, signing ID tokens with a local key."""

    def __init__(self, router: respx.Router, key: RSAKey) -> None:
        self.key = key
        router.get(JWKS_URI).respond(json=KeySet([self.key]).as_dict(private=False))
        self.token_endpoint = router.post(TOKEN_ENDPOINT)

    def returns_id_token(self, claims: dict[str, Any]) -> None:
        id_token = jwt.encode({"alg": "RS256", "kid": "test-key"}, claims, self.key)
        self.token_endpoint.respond(json={"id_token": id_token, "token_type": "Bearer"})


@pytest.fixture(scope="session")
def google_signing_key() -> RSAKey:
    return RSAKey.generate_key(2048, parameters={"kid": "test-key"})


@pytest.fixture
def fake_google(respx_mock: respx.Router, google_signing_key: RSAKey) -> FakeGoogle:
    return FakeGoogle(respx_mock, google_signing_key)


def google_claims(nonce: str, /, **overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    return {
        "iss": "https://accounts.google.com",
        "aud": "test-client-id",
        "sub": "google-sub-anna",
        "email": "anna@example.com",
        "email_verified": True,
        "name": "Anna Beispiel",
        "picture": "https://lh3.googleusercontent.com/anna",
        "nonce": nonce,
        "iat": now,
        "exp": now + 3600,
        **overrides,
    }


async def start_sign_in(
    client: AsyncTestClient, next_path: str = "/", locale: str | None = None
) -> dict[str, str]:
    params = {"next": next_path}
    if locale is not None:
        params["locale"] = locale
    response = await client.get("/api/auth/google/start", params=params)
    assert response.status_code == 302
    return {
        key: values[0]
        for key, values in parse_qs(urlsplit(response.headers["location"]).query).items()
    }


async def sign_in(
    client: AsyncTestClient,
    google: FakeGoogle,
    next_path: str = "/",
    locale: str | None = None,
    **claims: Any,
) -> Response:
    authorization = await start_sign_in(client, next_path, locale)
    google.returns_id_token(google_claims(authorization["nonce"], **claims))
    return await client.get(
        "/api/auth/google/callback",
        params={"code": "auth-code", "state": authorization["state"]},
    )


MakeUser = Callable[..., Awaitable[AsyncTestClient]]


@pytest.fixture
async def make_user(
    settings: Settings, fake_google: FakeGoogle, pushes: FakePush
) -> AsyncIterator[MakeUser]:
    """Signs in a new person with their own client, so several members can act at once."""
    async with AsyncExitStack() as stack:

        async def make(
            name: str,
            locale: str = "de",
            *,
            portal: BlockingPortal | None = None,
            identifier: Identifier | None = None,
        ) -> AsyncTestClient:
            app = create_app(settings, push=pushes, identifier=identifier)
            client = AsyncTestClient(app=app, base_url=PUBLIC_URL)
            if portal is not None:
                client.blocking_portal = portal
            await stack.enter_async_context(client)
            client.follow_redirects = False
            client.headers["origin"] = PUBLIC_URL
            client.headers["accept-language"] = locale
            slug = name.lower()
            response = await sign_in(
                client, fake_google, sub=f"sub-{slug}", email=f"{slug}@example.com", name=name
            )
            assert response.status_code == 302
            return client

        yield make


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


@pytest.fixture
def now(monkeypatch: pytest.MonkeyPatch) -> datetime:
    """The moment of a test, on a household's clock. The routes that count stock by week and month
    get the same moment, so midnight cannot fall between what a test records and what it reads."""
    moment = datetime.now(ZoneInfo("Europe/Berlin"))

    class ServerClock(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return moment.astimezone(tz)

    monkeypatch.setattr("speis.stock.routes.datetime", ServerClock)
    return moment


@pytest.fixture
async def mcp_token(anna: Home) -> str:
    """Lets an assistant act on Anna's household."""
    return (await create_mcp_token(anna.client, anna.id))["token"]
