"""Transactional invalidations. A fresh snapshot after LISTEN closes every reconnect gap."""

import asyncio
import contextlib
from collections.abc import AsyncGenerator
from uuid import UUID

import asyncpg
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession


def channel(household_id: UUID) -> str:
    return f"stock_{household_id.hex}"


async def notify_stock(db: AsyncSession, household_id: UUID) -> None:
    # Postgres folds identical notifications in a transaction and discards rolled-back ones.
    await db.execute(select(func.pg_notify(channel(household_id), "")))


async def stock_events(url: str, household_id: UUID, user_id: UUID) -> AsyncGenerator[str]:
    # LISTEN is connection-local. Leave the request pool free for commands and snapshots.
    connection = await asyncpg.connect(url.replace("postgresql+asyncpg:", "postgresql:"), timeout=5)
    changed = asyncio.Event()
    try:
        await connection.add_listener(channel(household_id), lambda *_: changed.set())
        yield "data: ready\n\n"
        while True:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(changed.wait(), timeout=20)
            if not await connection.fetchval(
                "SELECT 1 FROM memberships WHERE household_id=$1 AND user_id=$2",
                household_id,
                user_id,
            ):
                return
            if changed.is_set():
                changed.clear()
                yield "data: changed\n\n"
            else:
                yield ": heartbeat\n\n"
    finally:
        # Litestar cancels the iterator on disconnect, including awaits in cleanup.
        connection.terminate()
