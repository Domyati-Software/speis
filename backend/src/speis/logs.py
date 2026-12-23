import logging
import traceback
from datetime import UTC, datetime
from typing import Any, Literal

import msgspec
from litestar import Request, Response
from litestar.exceptions import HTTPException, InternalServerException
from litestar.exceptions.responses import create_exception_response
from litestar.logging import LoggingConfig

from speis.access_log import route_label

LogFormat = Literal["json", "text"]

# The attributes every LogRecord has, and uvicorn's copy of its message with terminal colours.
# Anything else came in through `extra=` and is logged as a field of its own.
STANDARD_ATTRIBUTES = frozenset(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message",
    "asctime",
    "taskName",
    "color_message",
}


class JsonFormatter(logging.Formatter):
    """One JSON object per line, so the log drain keeps an exception and its traceback in one
    event and the fields of `extra=` can be queried."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        entry.update(
            (key, value) for key, value in vars(record).items() if key not in STANDARD_ATTRIBUTES
        )
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        if record.stack_info:
            entry["stack"] = self.formatStack(record.stack_info)
        return msgspec.json.encode(entry, enc_hook=str).decode()


def logging_config(log_format: LogFormat) -> LoggingConfig:
    """The app's logging. Uvicorn's server messages go through the same handler, so they share
    the format. Its access log stays quiet: `log_access` replaces it, because uvicorn only knows
    the proxy's address.

    Records go straight to the console handler. Litestar's default queue handler formats each
    record before queueing it, which folds the traceback into the message."""
    formatters = {"standard": {"()": JsonFormatter}} if log_format == "json" else {}
    console = {"level": "INFO", "handlers": ["console"], "propagate": False}
    return LoggingConfig(
        formatters=formatters,
        root={"level": "INFO", "handlers": ["console"]},
        loggers={
            "litestar": console,
            "uvicorn.error": console,
            "uvicorn.access": {"level": "WARNING"},
        },
    )


errors = logging.getLogger("speis.errors")


def log_server_error(request: Request[Any, Any, Any], exc: Exception) -> Response[Any]:
    """Logs a crash with its traceback, which Litestar does only in debug mode, and answers 500."""
    # An HTTPException is an answer the code chose, even Litestar's 500 for a client that left.
    if isinstance(exc, HTTPException):
        return create_exception_response(request, exc)
    # Preserve stack locations, omitting exception arguments and chained provider responses.
    errors.error(
        "%s %s failed (%s)\n%s",
        request.method,
        route_label(request.scope),
        type(exc).__name__,
        "".join(
            f"{frame.filename}:{frame.lineno} in {frame.name}\n"
            for frame in traceback.extract_tb(exc.__traceback__)
        ),
    )
    analytics = getattr(request.app.state, "analytics", None)
    distinct_id = request.scope.get("state", {}).get("actor_id")
    if analytics is not None and isinstance(distinct_id, str) and distinct_id:
        try:
            analytics.capture_exception(
                exc,
                distinct_id=distinct_id,
                properties={"route": route_label(request.scope), "method": request.method},
            )
        except Exception:
            errors.warning("Failed to report server error to analytics", exc_info=True)
    return create_exception_response(request, InternalServerException())
