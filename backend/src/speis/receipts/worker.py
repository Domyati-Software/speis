"""Runs a job in an AnyIO worker process and limits the job's own time, not the process's start.

`to_process.run_sync` takes an idle worker or starts one, and does not tell which. A new worker
also imports the job's modules, which takes seconds on a busy machine. So the worker says when it
begins the job, and only from then on does the job's time run."""

import asyncio
import logging
import os
from collections.abc import Callable
from tempfile import TemporaryDirectory

import anyio
from anyio import BrokenWorkerProcess, to_process

logger = logging.getLogger(__name__)

# The longest wait for a free worker slot, and then for the worker to start and import the job.
# Keep it above the 20 s that AnyIO itself waits for a new process: AnyIO kills a process that
# takes longer, but leaves one running that is cancelled before that.
START_SECONDS = 30


class WorkerUnavailable(Exception):
    """No worker process began the job. It says nothing about the job."""


class WorkTime:
    """The seconds that the jobs of one read may still run, all together."""

    def __init__(self, seconds: float) -> None:
        self.left = seconds


def _announced[T](fifo: str, job: Callable[[], T]) -> T:
    # Unpickling `job` has imported its modules by now. Without a reader this raises, not blocks.
    signal = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK)
    os.write(signal, b"1")
    os.close(signal)
    return job()


async def run_timed[T](job: Callable[[], T], time: WorkTime) -> T:
    """Raises TimeoutError when the job runs longer than `time` has left, and kills its worker.
    Raises WorkerUnavailable when no worker began the job within START_SECONDS."""
    loop = asyncio.get_running_loop()
    began: float | None = None
    with TemporaryDirectory(prefix="speis-worker-") as folder:
        fifo = os.path.join(folder, "began")
        os.mkfifo(fifo)
        signal = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)

        def begin() -> None:
            nonlocal began
            loop.remove_reader(signal)
            began = loop.time()
            scope.deadline = began + time.left

        loop.add_reader(signal, begin)
        try:
            with anyio.CancelScope(deadline=loop.time() + START_SECONDS) as scope:
                async with to_process.current_default_process_limiter():
                    scope.deadline = loop.time() + START_SECONDS
                    # This read holds its slot already.
                    own_slot = anyio.CapacityLimiter(1)
                    return await to_process.run_sync(
                        _announced, fifo, job, cancellable=True, limiter=own_slot
                    )
        except (BrokenWorkerProcess, OSError) as error:
            # OSError: no process could start, or it was gone before AnyIO could kill it.
            if began is not None:
                raise
            logger.error("A receipt worker did not start")
            raise WorkerUnavailable from error
        finally:
            loop.remove_reader(signal)
            os.close(signal)
            if began is not None:
                time.left -= loop.time() - began
    if began is None:
        logger.error("No receipt worker was ready within %d s", START_SECONDS)
        raise WorkerUnavailable
    raise TimeoutError
