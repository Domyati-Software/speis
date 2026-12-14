"""Run Locust against a disposable, loopback-only Speis instance."""

import argparse
import asyncio
import logging
import secrets
import socket
import sys
from contextlib import nullcontext
from unittest.mock import patch
from uuid import UUID

import uvicorn
from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import AsyncSession

from speis.app import create_app
from speis.cli import run_sync_foods
from speis.config import Settings
from speis.households import service as households
from speis.stock import service
from tests.database import local_database

ORIGIN = "http://localhost:5173"


async def _unlocked(db: AsyncSession, home: UUID, *, resource: str | None = None) -> None:
    pass


async def _coarse(db: AsyncSession, home: UUID, *, resource: str | None = None) -> None:
    await households.lock_household(db, home)


async def run(url: str, args: list[str]) -> int:
    await run_sync_foods(url)
    settings = Settings(
        database_url=url,
        public_url=ORIGIN,
        dev_login=True,
        log_format="text",
        google_client_id="local",
        google_client_secret="local",
        cookie_secret=secrets.token_bytes(32),
    )
    server = uvicorn.Server(uvicorn.Config(create_app(settings), log_config=None, access_log=False))
    logging.disable(logging.INFO)
    # asyncio checks the socket protocol before disabling Nagle for small HTTP responses.
    with socket.socket(proto=socket.IPPROTO_TCP) as sock:
        sock.bind(("127.0.0.1", 0))
        host = f"http://127.0.0.1:{sock.getsockname()[1]}"
        serving = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            while not server.started:
                if serving.done():
                    await serving
                    raise RuntimeError("Benchmark server failed to start")
                await asyncio.sleep(0.02)
            locust = await asyncio.create_subprocess_exec(
                sys.executable,
                "-m",
                "locust",
                "--headless",
                "--only-summary",
                *args,
                "--host",
                host,
                "--public-url",
                ORIGIN,
            )
            return await locust.wait()
        finally:
            server.should_exit = True
            await serving


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mixed", action="store_true", help="Run the four weighted personas")
    parser.add_argument("--policy", choices=("current", "coarse", "unlocked"), default="current")
    options, extra = parser.parse_known_args()
    args = ["-f", "loadtest/household.py", "-u", "1", "-r", "1"]
    if options.mixed:
        args = ["-f", "loadtest/locustfile.py", "-u", "12", "-r", "4", "-t", "30s"]
    # Controls change only this disposable server's command handler. Never change app settings.
    controls = {"coarse": _coarse, "unlocked": _unlocked}
    if options.policy != "current" and (options.mixed or "--controls" not in extra):
        parser.error("Use --controls with lock comparisons on existing rows")
    override = controls.get(options.policy)
    with local_database() as url:
        config = Config("alembic.ini")
        config.attributes["database_url"] = url
        config.attributes["configure_logging"] = False
        command.upgrade(config, "head")
        with (
            # Keep retail barcode lookups local, including products missing from the catalog.
            patch("speis.barcodes.routes.fetch_product", return_value=None),
            patch.object(service, "lock_household", override) if override else nullcontext(),
        ):
            return asyncio.run(run(url, [*args, *extra]))


if __name__ == "__main__":
    sys.exit(main())
