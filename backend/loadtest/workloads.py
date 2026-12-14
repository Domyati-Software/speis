"""Reproducible request waves for a household and its members' individual homes."""

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from loadtest.commands import Command, command

MAX_MEMBERS = 30
RECEIPT_LINES = 20
OFFLINE_BATCH = 500
FIRST_WRITES = {"first", "first_list"}
REJECTIONS = {"bad_time": "invalid_entry", "unknown": "food_not_found"}


@dataclass(frozen=True)
class Wave:
    case: str
    clients: int
    repeats: int
    warmup: bool = True


def workloads(size: int, *, controls: bool = False) -> Iterator[Wave]:
    if not 1 <= size <= MAX_MEMBERS:
        raise ValueError(f"Expected 1 to {MAX_MEMBERS} members")
    for n, reps in {1: 60, 2: 40, 4: 24}.items():
        if n <= size:
            yield Wave("add", n, reps)
    if size not in (1, 2, 4):
        yield Wave("add", size, 5)
    yield Wave("same", size, 4)
    if not controls:
        for case in ("first", "first_list"):
            yield Wave(case, size, 3, warmup=False)
    yield Wave("independent", size, 4)
    yield Wave("receipt", 1, 8)
    if size >= 2:
        yield Wave("receipt", 2, 5)
    if size > 2:
        yield Wave("receipt", size, 1)
    yield Wave("list", size, 4)
    yield Wave("discard", size, 3)
    if controls:
        return
    for case in (
        "minimum",
        "missing",
        "forget",
        "link",
        "barcode",
        "variant",
        "undo",
        "custom",
        "recipe",
        "stock",
        "waste",
        "impact",
        "location",
        "main",
        "start",
        "end",
        "order",
    ):
        yield Wave(case, size, 3)
    for case in ("long_food", "rename_food", "restore", "rename", "blank", "unknown", "bad_time"):
        yield Wave(case, 1, 20)
    yield Wave("backlog", 1, 3)
    if size > 1:
        yield Wave("reconnect", size, 3, warmup=False)
    yield Wave("new_location", size, 1, warmup=False)
    yield Wave("delete_location", size, 1, warmup=False)
    if size > 1:
        yield Wave("member", 1, 25)
        yield Wave("remove_member", 1, size - 1, warmup=False)


def purchase_batch(
    case: str, index: int, foods: list[str], fridge: str, marker: str | None = None
) -> list[Command]:
    """Each call generates fresh event IDs. Only the target key is shared within a burst."""
    food = foods[index]
    lot = {"food_id": food, "location_id": fridge, "expires_on": None}

    def add(i: int, **fields: Any) -> Command:
        return command(
            "add",
            food_id=foods[i],
            location_id=fridge,
            expires_on=None,
            date_kind="best_before",
            **fields,
        )

    match case:
        case "add" | "independent":
            return [add(index)]
        case "same":
            return [add(0)]
        case "first" | "first_list":
            if not marker:
                raise ValueError("First inserts require a fresh key")
            if case == "first":
                return [add(0, variant=marker)]
            return [command("shopping_add", text=marker)]
        case "receipt":
            return [
                add(i, receipt_text=f"SHOP {i}", unit_price_cents=125) for i in range(RECEIPT_LINES)
            ]
        case "backlog":
            return [add(i % RECEIPT_LINES) for i in range(OFFLINE_BATCH)]
        case "barcode":
            return [command("link_barcode", barcode="4006381333931", food_id=food)]
        case "link":
            return [command("link_receipt_text", text=f"SHOP {index}", food_id=food)]
        case "forget":
            return [command("forget_link", source="receipt_line", key=f"ABSENT {index}")]
        case "list":
            return [command("shopping_add", food_id=food)]
        case "variant":
            return [
                command("shopping_add", food_id=food),
                command("shopping_set_variant", food_id=food, new_variant="Mild"),
            ]
        case "minimum":
            return [command("set_min_quantity", food_id=food, min_quantity=2)]
        case "undo":
            added = add(index)
            return [added, command("undo", event_id=added["id"])]
        case "restore":
            gone = command("gone", lot=lot)
            return [add(index), gone, command("undo", event_id=gone["id"])]
        case "discard":
            return [add(index), command("discard", lot=lot)]
        case "custom" | "long_food" | "rename_food":
            long_name = "Soup " + "x" * 75
            custom = command(
                "create_food",
                name=long_name if case == "long_food" else f"Soup {index}",
                category="leftovers",
                location_kind="fridge",
            )
            if case == "rename_food":
                return [custom, command("rename_food", food_id=custom["id"], name=long_name)]
            return [custom]
        case "recipe":
            return [
                command(
                    "save_recipe",
                    recipe_id=str(uuid4()),
                    name="Soup",
                    servings=4,
                    ingredients=[{"food_id": food}],
                )
            ]
        case "missing":
            return [command("gone", lot={**lot, "variant": "missing"})]
        case "unknown":
            return [command("gone", lot={**lot, "food_id": str(uuid4())})]
        case "bad_time":
            return [{**add(index), "occurred_at": "2026-12-01T10:00:00"}]
        case _:
            raise ValueError(f"Unknown command workload {case}")


def stored_quantity(case: str, stock: dict[str, Any], marker: str) -> int:
    if case == "first":
        return sum(row["units"] for row in stock["lots"] if row.get("variant") == marker)
    if case == "first_list":
        return sum(row["quantity"] for row in stock["shopping"] if row.get("text") == marker)
    raise ValueError(f"No first-write check for {case}")
