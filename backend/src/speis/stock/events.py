"""Pure projection from applied stock commands to analytics event payloads."""

from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from speis.analytics.client import Analytics
from speis.domain import EventSource
from speis.stock.apply import Add, Discard, Freeze, UseUp
from speis.stock.commands import AvoidDuplicate, CheckStock, Command, CommandResult


@dataclass
class Total:
    count: int = 0
    units: int | None = 0

    def add(self, amount: int | None) -> None:
        self.count += 1
        self.units = None if self.units is None or amount is None else self.units + amount


def _facts(command: Command) -> Iterator[tuple[str, int | None]]:
    match command:
        case Add():
            yield "stock_added", command.units
            if command.receipt_text is not None:
                yield "receipt_unpacked", command.units
            if command.barcode is not None:
                yield "barcode_added", command.units
        case UseUp():
            yield "stock_consumed", command.units
        case Freeze():
            yield "stock_frozen", command.units
        case Discard():
            yield "stock_discarded", command.units
        case CheckStock():
            yield "fridge_check_completed", None
        case AvoidDuplicate():
            yield "duplicate_avoided", command.units


def command_events(
    commands: Sequence[Command], results: Sequence[CommandResult]
) -> dict[str, dict[str, int]]:
    totals: dict[str, Total] = defaultdict(Total)
    for command, result in zip(commands, results, strict=True):
        if result.status == "applied":
            for name, amount in _facts(command):
                totals[name].add(amount)
    return {
        name: {"count": total.count} | ({} if total.units is None else {"units": total.units})
        for name, total in totals.items()
    }


def capture_command_events(
    analytics: Analytics,
    user_id: UUID,
    household_id: UUID,
    commands: Sequence[Command],
    results: Sequence[CommandResult],
    *,
    source: EventSource = "app",
) -> None:
    distinct_id = str(user_id)
    home_id = str(household_id)
    for event_name, metrics in command_events(commands, results).items():
        props: dict[str, Any] = {"household_id": home_id, **metrics}
        if source != "app":
            props["source"] = source
        analytics.capture(distinct_id, event_name, props)
