from collections.abc import AsyncIterator, Callable

from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar.datastructures import State
from litestar.types import Scope
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics.client import request_analytics


def committing_session(
    alchemy: SQLAlchemyAsyncConfig,
) -> Callable[[State, Scope], AsyncIterator[AsyncSession]]:
    """The request's session, committed once the handler returns and before the response goes
    out, so a failed commit answers 500 like any crash. advanced_alchemy's autocommit commits
    in `before_send` instead, where it can only log a failure and still send the success."""

    async def provide(state: State, scope: Scope) -> AsyncIterator[AsyncSession]:
        session = alchemy.provide_session(state, scope)
        pending = request_analytics(state, scope) if hasattr(state, "analytics") else None
        if pending is not None:
            session.info["analytics"] = pending
        try:
            yield session
            await session.commit()
        except Exception:
            if pending is not None:
                pending.discard()
            await session.rollback()
            raise
        if pending is not None:
            pending.flush()

    return provide
