"""Command payloads and response checks shared by the Locust workloads."""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

type Command = dict[str, Any]


def command(kind: str, **fields: Any) -> Command:
    return {
        "type": kind,
        "id": str(uuid4()),
        "occurred_at": datetime.now(UTC).isoformat(),
        **fields,
    }


def result_error(
    commands: list[Command], results: Any, *, rejection: str | None = None
) -> str | None:
    """A 200 can still mean the server rejected or skipped part of a purchase."""
    if not isinstance(results, list) or len(results) != len(commands):
        return "Expected one result per command"
    for sent, result in zip(commands, results, strict=True):
        if not isinstance(result, dict) or result.get("id") != sent["id"]:
            return "Unexpected command ID or result order"
        expected = "rejected" if rejection else "applied"
        if result.get("status") != expected or result.get("reason") != rejection:
            actual = f"{result.get('status')} ({result.get('reason')})"
            return f"{sent['type']}: expected {expected}, got {actual}"
    return None
