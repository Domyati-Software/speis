"""Ensure the local development PostgreSQL database for this worktree exists."""

import asyncio
import os
import re
from urllib.parse import urlsplit

LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})
SAFE_DB_NAME = re.compile(r"^[a-z0-9_]{1,63}$")


def local_dev_db_target(database_url: str) -> tuple[str, str] | None:
    """Return (admin_dsn, db_name) when DATABASE_URL points at the local Compose Postgres."""
    parsed = urlsplit(database_url)
    if parsed.hostname not in LOCAL_HOSTS or parsed.port != 54329:
        return None
    db_name = parsed.path.lstrip("/")
    if not db_name or not SAFE_DB_NAME.fullmatch(db_name):
        raise ValueError(f"Unsupported local development database name: {db_name!r}")
    scheme = parsed.scheme.split("+", 1)[0]
    admin_dsn = f"{scheme}://{parsed.netloc}/postgres"
    return admin_dsn, db_name


async def ensure_database(database_url: str) -> bool:
    target = local_dev_db_target(database_url)
    if target is None:
        return False
    admin_dsn, db_name = target
    import asyncpg

    conn = await asyncpg.connect(admin_dsn)
    try:
        exists = await conn.fetchval(
            "SELECT 1 FROM pg_database WHERE datname = $1", db_name
        )
        if exists:
            return False
        try:
            await conn.execute(f"CREATE DATABASE {db_name}")
        except asyncpg.DuplicateDatabaseError:
            return False
        return True
    finally:
        await conn.close()


def main() -> int:
    database_url = os.environ.get("DATABASE_URL", "")
    if not database_url:
        raise SystemExit("DATABASE_URL is not set")
    created = asyncio.run(ensure_database(database_url))
    if created:
        db_name = urlsplit(database_url).path.lstrip("/")
        print(f"Created local development database {db_name}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
