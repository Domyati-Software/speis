import json
from datetime import date
from pathlib import Path
from typing import Any

import msgspec
import pytest

from speis.stock.drift import (
    DriftFood,
    DriftLot,
    assess_stock,
    expected_counted_left,
    needs_check,
    replaced_by,
)

FIXTURE = json.loads((Path(__file__).parents[2] / "shared" / "drift-cases.json").read_text())


def _build_food(raw: dict[str, Any]) -> DriftFood:
    return DriftFood(
        id=raw["id"],
        cadence_days=raw.get("cadence_days"),
        pack_size=raw.get("pack_size"),
        variant_pack_sizes=raw.get("variant_pack_sizes", {}),
        min_quantity=raw.get("min_quantity", 0),
        kind_days=raw.get("kind_days", {}),
    )


def _build_lot(raw: dict[str, Any]) -> DriftLot:
    return DriftLot(
        id=raw["id"],
        food_id=raw["food_id"],
        location_kind=raw.get("location_kind", "fridge"),
        confirmed_on=date.fromisoformat(raw["confirmed_on"]),
        added_on=date.fromisoformat(raw["added_on"]),
        level=raw.get("level", "full"),
        units=raw.get("units", 1),
        counted=raw.get("counted", False),
        expires_on=date.fromisoformat(raw["expires_on"]) if raw.get("expires_on") else None,
        estimated=raw.get("estimated", False),
        opened_on=date.fromisoformat(raw["opened_on"]) if raw.get("opened_on") else None,
        opened_days=raw.get("opened_days"),
        needs_review=raw.get("needs_review", False),
        needs_variant=raw.get("needs_variant", False),
        variant=raw.get("variant"),
        predicted_days=raw.get("predicted_days"),
    )


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
def test_shared_drift_cases(case: dict[str, Any]) -> None:
    today = date.fromisoformat(case.get("today", FIXTURE["today"]))
    foods = {f["id"]: _build_food(f) for f in case.get("foods", [])}
    stock = [_build_lot(lot) for lot in case["stock"]]
    target_id = case.get("target", stock[0].id)

    entries = {entry.lot.id: entry for entry in assess_stock(stock, foods, today)}
    entry = entries[target_id]
    expected = case["expected"]

    assert entry.assessment.horizon == pytest.approx(expected["horizon"], abs=1e-4)
    assert entry.assessment.seen_days == expected["seen_days"]
    assert entry.assessment.drift == pytest.approx(expected["drift"], abs=1e-4)
    assert entry.assessment.unsure is expected["unsure"]
    assert entry.assessment.eligible is expected["eligible"]
    assert msgspec.to_builtins(entry.assessment.reason) == expected["reason"]

    if "asked" in expected:
        assert needs_check(entry, today) is expected["asked"]

    if "replaced" in expected:
        assert (
            replaced_by(entry.lot, foods.get(entry.lot.food_id), case["bought"]["variant"], today)
            is expected["replaced"]
        )

    if "expected_left" in expected:
        left = expected_counted_left(entry.lot, foods.get(entry.lot.food_id), today)
        assert left == expected["expected_left"]
