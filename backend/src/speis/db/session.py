from collections.abc import AsyncIterator, Callable

from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar.datastructures import State
from litestar.types import Scope
from sqlalchemy.ext.asyncio import AsyncSession


def committing_session(
    alchemy: SQLAlchemyAsyncConfig,
) -> Callable[[State, Scope], AsyncIterator[AsyncSession]]:
    """The request's session, committed once the handler returns and before the response goes
    out, so a failed commit answers 500 like any crash. advanced_alchemy's autocommit commits
    in `before_send` instead, where it can only log a failure and still send the success."""

    async def provide(state: State, scope: Scope) -> AsyncIterator[AsyncSession]:
        session = alchemy.provide_session(state, scope)
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
        await session.commit()

    return provide
