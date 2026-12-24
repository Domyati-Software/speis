"""Sends what is due while the app runs."""

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime

import anyio
from litestar import Litestar

from speis.notifications.due_checks import send_due_checks
from speis.notifications.push import PushSender, Sessions
from speis.notifications.reminders import send_due_reminders
from speis.notifications.requested_checks import send_requested_checks

logger = logging.getLogger(__name__)

CHECK_SECONDS = 15 * 60


async def send_due(sessionmaker: Sessions, now: datetime, push: PushSender) -> int:
    """Sends what is due at `now` and answers how many. The fridge checks members asked for go
    first, so one that is due with a reminder takes the reminder into its own push."""
    requested = await send_requested_checks(sessionmaker, now, push)
    reminders = await send_due_reminders(sessionmaker, now, push)
    return requested + reminders + await send_due_checks(sessionmaker, now, push)


def send_every_quarter_hour(
    sessionmaker: Sessions, push: PushSender
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Runs send_due every CHECK_SECONDS while the app runs, the first time after one wait, so an
    app that starts and stops at once sends nothing. Every worker runs it, and the row lock lets
    one of them send each reminder. A failed run waits for the next."""

    async def run() -> None:
        while True:
            await anyio.sleep(CHECK_SECONDS)
            try:
                await send_due(sessionmaker, datetime.now().astimezone(), push)
            except Exception as error:
                logger.error("Sending the due reminders failed (%s)", type(error).__name__)

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run)
            yield
            tasks.cancel_scope.cancel()

    return lifespan
