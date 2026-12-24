import json
from pathlib import Path
from typing import Any
from uuid import UUID

import msgspec
import pytest

from speis.stock.apply import Lot, LotCommand, apply, learned_shelf_life
from speis.stock.shopping import counted_units, shortfall

CASES_FILE = Path(__file__).parents[2] / "shared" / "stock-cases.json"
SUITE = json.loads(CASES_FILE.read_text())


def lot(fields: dict[str, Any]) -> Lot:
    return msgspec.convert({**SUITE["lot_defaults"], **fields}, Lot)


def as_set(lots: list[Lot]) -> list[bytes]:
    return sorted(msgspec.json.encode(each) for each in lots)


@pytest.mark.parametrize("case", SUITE["cases"], ids=[case["name"] for case in SUITE["cases"]])
def test_shared_stock_case(case: dict[str, Any]) -> None:
    command: Any = msgspec.convert(case["command"], LotCommand)
    actor = UUID(SUITE["actors"][case.get("actor", "anna")])
    target = case["command"].get("to_location_id", case["command"].get("location_id"))

    outcome = apply(
        [lot(fields) for fields in case["stock"]],
        command,
        actor,
        needs_review=case.get("needs_review", False),
        into_freezer=target in SUITE["freezers"],
    )

    assert as_set(outcome.stock) == as_set([lot(fields) for fields in case["expected"]])
    assert outcome.units == case["units"]


@pytest.mark.parametrize(
    "case", SUITE["shortfall_cases"], ids=[case["name"] for case in SUITE["shortfall_cases"]]
)
def test_shared_shortfall_case(case: dict[str, Any]) -> None:
    milk = UUID(SUITE["lot_defaults"]["food_id"])
    lots = [lot(fields) for fields in case["stock"]]

    left = sum(counted_units(each.units, each.level) for each in lots if each.food_id == milk)

    assert shortfall(case["min_quantity"], case["pack_size"] or 1, left) == case["packs"]


@pytest.mark.parametrize(
    "case", SUITE["learned_cases"], ids=[case["name"] for case in SUITE["learned_cases"]]
)
def test_shared_learned_case(case: dict[str, Any]) -> None:
    command: Any = msgspec.convert(case["command"], LotCommand)
    before = lot(case["lot"]) if "lot" in case else None

    assert learned_shelf_life(command, before) == case["learned"]
