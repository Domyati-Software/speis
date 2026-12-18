"""Disposable databases for local test runs sharing one Compose server."""

import asyncio
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import asyncpg

SERVER = "speis:speis@127.0.0.1:54329"


async def _execute(sql: str) -> None:
    admin = await asyncpg.connect(f"postgresql://{SERVER}/postgres")
    try:
        await admin.execute(sql)
    finally:
        await admin.close()


@contextmanager
def local_database() -> Iterator[str]:
    # Only generated, lowercase ASCII identifiers go into SQL. Stay below 63 bytes.
    root = Path(__file__).resolve().parents[2]
    worktree = re.sub("[^a-z0-9]+", "_", root.name.lower())[:18]
    name = f"speis_test_{worktree}_{uuid4().hex}"
    asyncio.run(_execute(f"CREATE DATABASE {name}"))
    try:
        yield f"postgresql+asyncpg://{SERVER}/{name}"
    finally:
        asyncio.run(_execute(f"DROP DATABASE {name} WITH (FORCE)"))
