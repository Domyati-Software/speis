"""Transactional invalidations. A fresh snapshot after LISTEN closes every reconnect gap."""

import asyncio
from collections import defaultdict
from collections.abc import AsyncGenerator
from contextlib import suppress
from uuid import UUID

import asyncpg
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Membership, UserSession
from speis.notifications.push import Sessions

CHANNEL = "speis_stock"


async def notify_stock(db: AsyncSession, household_id: UUID) -> None:
    # Postgres folds identical notifications in a transaction and discards rolled-back ones.
    await db.execute(select(func.pg_notify(CHANNEL, str(household_id))))


class StockEvents:
    """One lazy PostgreSQL listener per worker, shared by all visible shopping tabs."""

    def __init__(self, url: str, sessions: Sessions) -> None:
        self.url = url.replace("postgresql+asyncpg:", "postgresql:")
        self.sessions = sessions
        self.lock = asyncio.Lock()
        self.connection: asyncpg.Connection | None = None
        self.watchers: dict[str, set[asyncio.Event]] = defaultdict(set)

    def _notify(self, _: asyncpg.Connection, pid: int, channel: str, payload: str) -> None:
        for event in self.watchers.get(payload, ()):
            event.set()

    async def _listen(self) -> asyncpg.Connection:
        async with self.lock:
            if self.connection is not None and not self.connection.is_closed():
                return self.connection
            connection = await asyncpg.connect(self.url, timeout=5)
            try:
                await connection.add_listener(CHANNEL, self._notify)
            except BaseException:
                connection.terminate()
                raise
            self.connection = connection
            return connection

    async def stream(self, household_id: UUID, token_hash: bytes) -> AsyncGenerator[str]:
        key = str(household_id)
        changed = asyncio.Event()
        connection = await self._listen()
        self.watchers[key].add(changed)
        try:
            yield "data: ready\n\n"
            while True:
                with suppress(TimeoutError):
                    await asyncio.wait_for(changed.wait(), timeout=20)
                if connection.is_closed():
                    return
                # A tab can outlive its session or its membership. Release the pooled
                # connection before yielding, including when a client stops reading.
                async with self.sessions() as db:
                    if not await db.scalar(
                        select(Membership.user_id)
                        .join(UserSession, UserSession.user_id == Membership.user_id)
                        .where(
                            Membership.household_id == household_id,
                            UserSession.token_hash == token_hash,
                            UserSession.expires_at > func.now(),
                        )
                    ):
                        return
                if changed.is_set():
                    changed.clear()
                    yield "data: changed\n\n"
                else:
                    yield ": heartbeat\n\n"
        finally:
            self.watchers[key].remove(changed)
            if not self.watchers[key]:
                del self.watchers[key]
            if not self.watchers and self.connection is not None:
                self.connection.terminate()
                self.connection = None
