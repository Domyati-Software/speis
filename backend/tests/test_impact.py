import asyncio
from datetime import datetime, time, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.config import Settings
from speis.db.models import FoodReferencePrice, HouseholdImpactSettings
from speis.foods.catalog import built_in_food_id
from speis.receipts.kaufland import parse_kaufland
from speis.receipts.rewe import parse_rewe
from speis.stock.apply import Lot
from speis.stock.commands import LotKey
from speis.stock.routes import spoiled_early_in
from speis.stock.state import StoredState
from tests.stock_helpers import CREAM, MILK, NOW, SALT, Home, command

EGGS = str(built_in_food_id("eggs"))


def at(when: datetime, cmd: dict[str, Any]) -> dict[str, Any]:
    return cmd | {"occurred_at": when.isoformat()}


async def test_impact_counts_rescued_near_expiry_and_excludes_far_and_undone(
    anna: Home,
) -> None:
    now = datetime.now().astimezone()
    soon = (now + timedelta(days=2)).date().isoformat()
    far = (now + timedelta(days=20)).date().isoformat()

    await anna.send(
        at(now, anna.add(food_id=MILK, units=2, expires_on=soon)),
        at(now, anna.add(food_id=MILK, units=1, expires_on=far)),
        at(now, anna.add(food_id=CREAM, units=1, expires_on=soon, date_kind="use_by")),
    )
    undone = at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=soon)))
    await anna.send(
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=soon))),
        undone,
        at(now, command("undo", event_id=undone["id"])),
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=far))),
        at(now, command("discard", lot=anna.key(food_id=CREAM, expires_on=soon))),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact?range=month")).json()

    assert report["currency"] == "EUR"
    assert {"co2e_saved_g", "water_saved_l", "weight_saved_g", "categories"}.isdisjoint(report)
    # Only the 1 milk rescued near expiry counts as saved (DE catalog price: 115 cents)
    assert report["rescued_items"] == 1
    assert report["rescued_cents"] == 115
    assert report["estimated_count"] == 1
    assert report["exact_count"] == 0
    # 1 cream discarded (DE catalog price: 119 cents)
    assert report["wasted_cents"] == 119
    assert report["tally"] == {"eaten": 2, "frozen": 0, "thrown_away": 1}
    assert len(report["biggest_saves"]) == 1
    assert report["biggest_saves"][0]["food_id"] == MILK

    stats = (await anna.client.get(f"/api/households/{anna.id}/stats")).json()
    assert stats["rescued_cents_this_month"] == 115


async def test_rescued_foods_add_up_by_food_and_variety_without_skipped_purchases(
    anna: Home,
) -> None:
    now = datetime.now(ZoneInfo("Europe/Berlin"))
    soon = (now + timedelta(days=2)).date().isoformat()
    far = (now + timedelta(days=20)).date().isoformat()
    bio = anna.key(food_id=MILK, expires_on=soon, variant="Bio")
    cream = anna.key(food_id=CREAM, expires_on=soon)
    undone = at(now, command("use_up", lot=cream))
    await anna.send(
        at(now, anna.add(MILK, units=4, expires_on=soon, variant="Bio")),
        at(now, anna.add(MILK, units=1, expires_on=far)),
        at(now, anna.add(CREAM, units=3, expires_on=soon)),
        at(now, command("use_up", lot=bio)),
        at(now, command("use_up", lot=bio)),
        at(now, command("freeze", lot=bio, to_location_id=anna.freezer, expires_on=far)),
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=far))),
        at(now, command("use_up", lot=cream)),
        undone,
        at(now, command("undo", event_id=undone["id"])),
        at(now, command("discard", lot=cream)),
        at(now, command("avoid_duplicate", food_id=MILK, variant="Bio", units=2)),
        at(month_start() - timedelta(days=1), command("avoid_duplicate", food_id=CREAM)),
    )

    report = await anna.get_json("impact")

    assert report["rescued_foods"] == [
        {"food_id": MILK, "variant": "Bio", "eaten": 2, "frozen": 2},
        {"food_id": CREAM, "variant": None, "eaten": 1, "frozen": 0},
    ]
    assert report["avoided_items"] == 2
    assert report["rescued_items"] == 4 + 1 + 2
    assert (await anna.get_json("impact?range=3m"))["avoided_items"] == 3


async def test_receipt_price_is_exact_and_teaches_household_price_habit(anna: Home) -> None:
    now = datetime.now().astimezone()
    soon = (now + timedelta(days=1)).date().isoformat()
    later = (now + timedelta(days=2)).date().isoformat()

    # First milk added with exact eBon price of €1.89
    add_ebon = anna.add(food_id=MILK, units=1, expires_on=soon) | {"unit_price_cents": 189}
    # Second milk added later without a price (e.g. barcode scan) -> learns €1.89 habit!
    add_scan = anna.add(food_id=MILK, units=1, expires_on=later)

    await anna.send(
        at(now, add_ebon),
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=soon))),
        at(now, add_scan),
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=later))),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact")).json()

    assert report["rescued_items"] == 2
    assert report["rescued_cents"] == 189 + 189
    assert report["exact_count"] == 1
    assert report["estimated_count"] == 1


async def test_piece_counted_food_prorates_pack_price(anna: Home) -> None:
    now = datetime.now().astimezone()
    soon = (now + timedelta(days=1)).date().isoformat()

    # 10-pack of eggs (catalog: 299 cents). Eating 2 eggs = 20% of pack.
    await anna.send(
        at(now, anna.add(food_id=EGGS, units=10, expires_on=soon) | {"pack_size": 10}),
        at(now, command("use_up", lot=anna.key(food_id=EGGS, expires_on=soon), units=2)),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact")).json()

    assert report["rescued_items"] == report["estimated_count"] == 2
    assert report["rescued_cents"] == round(299 * 0.2)


async def test_austria_country_override_and_de_fallback(anna: Home, settings: Settings) -> None:
    now = datetime.now().astimezone()
    soon = (now + timedelta(days=1)).date().isoformat()

    engine = create_async_engine(settings.database_url)
    try:
        async with AsyncSession(engine) as session:
            session.add(
                HouseholdImpactSettings(household_id=UUID(anna.id), country="AT", currency="EUR")
            )
            session.add(
                FoodReferencePrice(
                    food_id=UUID(MILK),
                    country="AT",
                    currency="EUR",
                    unit_price_cents=159,
                    source="catalog",
                )
            )
            await session.commit()
    finally:
        await engine.dispose()

    await anna.send(
        at(now, anna.add(food_id=MILK, units=1, expires_on=soon)),
        at(now, anna.add(food_id=CREAM, units=1, expires_on=soon, date_kind="use_by")),
        at(now, command("use_up", lot=anna.key(food_id=MILK, expires_on=soon))),
        at(now, command("use_up", lot=anna.key(food_id=CREAM, expires_on=soon))),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact")).json()
    # MILK uses AT override (159c), CREAM falls back cleanly to DE (119c)
    assert report["rescued_cents"] == 159 + 119


def test_pdf_parsers_extract_unit_price_cents() -> None:
    rewe = parse_rewe("REWE Markt\nEUR\nJA! VOLLMILCH 3,5% 3,78 B\n2 Stk x 1,89\nSUMME EUR 3,78\n")
    assert rewe.lines[0].units == 2
    assert rewe.lines[0].unit_price_cents == 189

    kaufland = parse_kaufland("Preis EUR\nK-Classic Milch 2 * 1,15 2,30 B\nSumme 2,30\n")
    assert kaufland.lines[0].units == 2
    assert kaufland.lines[0].unit_price_cents == 115


async def test_ebon_lot_price_survives_set_expiry_move_variant_and_food_changes(
    anna: Home,
) -> None:
    now = datetime.now().astimezone()
    initial_date = (now + timedelta(days=7)).date().isoformat()
    soon = (now + timedelta(days=1)).date().isoformat()

    # Add 2 units from an eBon at €1.89 each, then SetExpiry -> Move -> SetVariant -> SetFood,
    # then eat 1 (rescued) and discard 1 (wasted) — both must remain exact!
    await anna.send(
        at(
            now,
            anna.add(food_id=MILK, units=2, expires_on=initial_date) | {"unit_price_cents": 189},
        ),
        at(
            now,
            command(
                "set_expiry",
                lot=anna.key(food_id=MILK, expires_on=initial_date),
                expires_on=soon,
                date_kind="best_before",
            ),
        ),
        at(
            now,
            command(
                "move",
                lot=anna.key(food_id=MILK, expires_on=soon),
                to_location_id=anna.pantry,
            ),
        ),
        at(
            now,
            command(
                "set_variant",
                lot=anna.key(food_id=MILK, location_id=anna.pantry, expires_on=soon),
                variant="Bio 3,8%",
            ),
        ),
        at(
            now,
            command(
                "set_food",
                lot=anna.key(
                    food_id=MILK,
                    location_id=anna.pantry,
                    expires_on=soon,
                    variant="Bio 3,8%",
                ),
                food_id=CREAM,
            ),
        ),
        at(
            now,
            command(
                "use_up",
                lot=anna.key(
                    food_id=CREAM,
                    location_id=anna.pantry,
                    expires_on=soon,
                    variant="Bio 3,8%",
                ),
            ),
        ),
        at(
            now,
            command(
                "discard",
                lot=anna.key(
                    food_id=CREAM,
                    location_id=anna.pantry,
                    expires_on=soon,
                    variant="Bio 3,8%",
                ),
            ),
        ),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact")).json()
    assert report["rescued_cents"] == 189
    assert report["exact_count"] == 1
    assert report["estimated_count"] == 0
    assert report["biggest_saves"][0]["exact"] is True
    assert report["wasted_cents"] == 189
    assert report["entries"][0]["exact"] is True
    assert report["top_wasted"][0]["exact"] is True


async def test_reusing_empty_lot_key_does_not_reuse_receipt(anna: Home) -> None:
    soon = datetime.fromisoformat(NOW).date().isoformat()
    key = anna.key(food_id=MILK, expires_on=soon)
    add = anna.add(food_id=MILK, units=1, expires_on=soon)
    await anna.send(
        add | {"unit_price_cents": 189},
        command("use_up", lot=key),
        anna.add(food_id=MILK, units=1, expires_on=soon),
        command("discard", lot=key),
    )
    report = (await anna.client.get(f"/api/households/{anna.id}/impact?month=2026-12-01")).json()
    assert report["entries"][0]["wasted_cents"] == 189
    assert report["entries"][0]["exact"] is False


async def test_undo_restores_price_on_original_lot(anna: Home) -> None:
    soon = datetime.fromisoformat(NOW).date().isoformat()
    key = anna.key(food_id=MILK, expires_on=soon)
    move = command("move", lot=key, to_location_id=anna.pantry)
    discard = command("discard", lot=key)
    await anna.send(
        anna.add(food_id=MILK, units=1, expires_on=soon) | {"unit_price_cents": 189},
        move,
        command("undo", event_id=move["id"]),
        discard,
        command("undo", event_id=discard["id"]),
        command("use_up", lot=key),
    )
    report = (await anna.client.get(f"/api/households/{anna.id}/impact?month=2026-12-01")).json()
    assert report["exact_count"] == 1
    assert report["rescued_cents"] == 189


def test_unusable_price_does_not_invalidate_stock_command() -> None:
    rewe = parse_rewe("REWE Markt\nEUR\nMILCH 1234,56 B\nSUMME EUR 1234,56\n")
    assert rewe.lines[0].unit_price_cents is None


async def test_mixed_receipt_prices_are_estimated(anna: Home) -> None:
    key = anna.key(food_id=MILK, expires_on="2026-12-05")
    await anna.send(
        anna.add(food_id=MILK, units=1, expires_on="2026-12-05") | {"unit_price_cents": 189},
        anna.add(food_id=MILK, units=1, expires_on="2026-12-05") | {"unit_price_cents": 129},
        command("use_up", lot=key, units=2),
        command("discard", lot=key),
    )
    report = (await anna.client.get(f"/api/households/{anna.id}/impact?month=2026-12-01")).json()
    assert report["estimated_count"] == 2
    assert report["entries"] == []


async def test_avoided_packs_count_as_savings_without_changing_stock_or_usage(anna: Home) -> None:
    now = datetime.now().astimezone()
    await anna.send(
        at(now, anna.add(EGGS, units=10, pack_size=10, variant="Bio", unit_price_cents=349))
    )
    before = await anna.stock()
    skip = at(now, command("avoid_duplicate", food_id=EGGS, variant=" Bio ", units=2))
    await anna.send(skip, at(now, command("avoid_duplicate", food_id=EGGS, variant="Bio")))
    assert await anna.stock() == before

    url = f"/api/households/{anna.id}"
    report = (await anna.client.get(f"{url}/impact")).json()
    stats = (await anna.client.get(f"{url}/stats")).json()
    assert report["rescued_items"] == report["exact_count"] == 2
    assert report["rescued_cents"] == report["months"][-1]["saved_cents"] == 698
    assert stats["rescued_cents_this_month"] == 698
    assert report["tally"] == stats["this_month"] == {"eaten": 0, "frozen": 0, "thrown_away": 0}
    [save] = report["biggest_saves"]
    assert save["id"] == skip["id"]
    assert (save["kind"], save["variant"], save["units"]) == ("avoid_duplicate", "Bio", 2)

    await anna.send(at(now, command("undo", event_id=skip["id"])))
    report = (await anna.client.get(f"{url}/impact")).json()
    assert report["rescued_cents"] == report["months"][-1]["saved_cents"] == 0
    assert report["biggest_saves"] == []
    await anna.send(at(now, command("avoid_duplicate", food_id=EGGS, variant="Bio")))
    stats = (await anna.client.get(f"{url}/stats")).json()
    assert stats["rescued_cents_this_month"] == 349


async def test_skipped_purchases_deduplicate_by_household_day_food_and_variant(anna: Home) -> None:
    await anna.send(anna.add(MILK, variant="Bio"), anna.add(CREAM))
    # Midnight in Berlin falls between the first two events, both on Dec 4 in UTC.
    await anna.send(
        command("avoid_duplicate", food_id=MILK, occurred_at="2026-12-04T22:59:00Z"),
        command("avoid_duplicate", food_id=MILK, occurred_at="2026-12-04T23:01:00Z"),
        command("avoid_duplicate", food_id=MILK, occurred_at="2026-12-05T07:00:00Z"),
        command("avoid_duplicate", food_id=MILK, variant="Bio"),
        command("avoid_duplicate", food_id=CREAM),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact?month=2026-12-01")).json()
    assert report["rescued_items"] == report["estimated_count"] == 4
    assert report["rescued_cents"] == 3 * 115 + 119


async def test_concurrent_skips_only_save_once(anna: Home) -> None:
    await anna.send(anna.add(MILK, variant="Bio"))
    await asyncio.gather(
        anna.send(command("avoid_duplicate", food_id=MILK, variant="Bio")),
        anna.send(command("avoid_duplicate", food_id=MILK, variant="bio")),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact?month=2026-12-01")).json()
    assert report["rescued_items"] == 1
    assert report["rescued_cents"] == 115


BANANAS = str(built_in_food_id("bananas"))
BERLIN = ZoneInfo("Europe/Berlin")


def month_start(months_ago: int = 0) -> datetime:
    """Midnight on the first of a month, on the household's clock."""
    day = datetime.now(BERLIN).date().replace(day=1)
    for _ in range(months_ago):
        day = (day - timedelta(days=1)).replace(day=1)
    return datetime.combine(day, time(), BERLIN)


async def spending(home: Home, period: str = "month") -> list[dict[str, Any]]:
    report = await home.get_json(f"impact?range={period}")
    return report["spending"]


async def test_spending_sums_receipt_prices_by_month_and_category(anna: Home) -> None:
    now = datetime.now(BERLIN)
    undone = at(now, anna.add(CREAM, expires_on="2027-01-01", unit_price_cents=500))
    await anna.send(
        at(now, anna.add(MILK, units=2, unit_price_cents=189)),
        at(now, anna.add(BANANAS, expires_on=None, unit_price_cents=129)),
        # Ten eggs are one pack, and the receipt prints the pack's price.
        at(now, anna.add(EGGS, units=10, pack_size=10, unit_price_cents=349)),
        # Typed in by hand: nobody said what it cost.
        at(now, anna.add(SALT, expires_on=None)),
        undone,
        at(now, command("undo", event_id=undone["id"])),
        at(month_start() - timedelta(days=1), anna.add(MILK, expires_on="2026-11-30"))
        | {"unit_price_cents": 99},
    )

    months = await spending(anna)

    assert [entry["month"] for entry in months] == sorted(entry["month"] for entry in months)
    assert len(months) == 6
    assert months[-1] == {
        "month": month_start().date().isoformat(),
        "cents": 2 * 189 + 349 + 129,
        "categories": [
            {"category": "dairy", "cents": 2 * 189 + 349},
            {"category": "fruit", "cents": 129},
        ],
    }
    assert months[-2]["cents"] == 99
    assert months[-3] == {"month": months[-3]["month"], "cents": 0, "categories": []}
    # The months shown do not depend on the timeframe of the rest of the report.
    assert await spending(anna, "year") == months


async def test_spending_counts_a_month_on_the_household_clock(anna: Home) -> None:
    # Half past midnight on the first in Berlin is still the month before in UTC.
    await anna.send(
        at(month_start(1) + timedelta(minutes=30), anna.add(MILK, unit_price_cents=189))
    )

    months = await spending(anna)

    assert [entry["cents"] for entry in months[-3:]] == [0, 189, 0]


@pytest.mark.parametrize(
    ("throws", "expected"),
    [
        pytest.param([("fridge", 3)], "fridge", id="before-its-date"),
        pytest.param([("fridge", 0)], None, id="on-its-date"),
        pytest.param([("fridge", -2)], None, id="after-its-date"),
        pytest.param([("fridge", None)], "fridge", id="without-a-date"),
        pytest.param([("fridge", 3), ("fridge", -1)], "fridge", id="half-of-them-early"),
        pytest.param([("fridge", 3), ("fridge", -1), ("fridge", -2)], None, id="most-of-them-late"),
        pytest.param(
            [("pantry", 3), ("pantry", 4), ("fridge", 5)], "pantry", id="where-most-were-kept"
        ),
    ],
)
def test_spoiled_early_in_picks_place_when_half_or_more_spoiled_early(
    throws: list[tuple[str, int | None]], expected: str | None
) -> None:
    """Each throw is the place a pack was kept and the days it still had when thrown away."""
    zone = ZoneInfo("Europe/Berlin")
    now = datetime(2026, 12, 10, 12, 0, tzinfo=zone)
    places = {
        "fridge": UUID("00000000-0000-0000-0000-000000000001"),
        "pantry": UUID("00000000-0000-0000-0000-000000000002"),
    }
    food_id = UUID(MILK)
    rows: list[tuple[datetime, StoredState]] = []
    for place, days_left in throws:
        expires_on = None if days_left is None else (now + timedelta(days=days_left)).date()
        loc = places[place]
        key = LotKey(food_id=food_id, location_id=loc, expires_on=expires_on)
        lot = Lot(
            food_id=food_id,
            location_id=loc,
            expires_on=expires_on,
            units=1,
            level="full",
            date_kind="best_before",
            opened_on=None,
            needs_review=False,
            estimated=False,
            added_by=None,
            added_at=now - timedelta(days=4),
            last_confirmed_at=now - timedelta(days=4),
            last_confirmed_by=None,
        )
        rows.append((now, StoredState(lots=[(key, lot)])))

    assert spoiled_early_in(rows, zone) == (places[expected] if expected else None)


async def test_impact_reports_early_location_id(anna: Home) -> None:
    now = datetime.now(ZoneInfo("Europe/Berlin"))
    lot = {
        "location_id": anna.fridge,
        "expires_on": (now + timedelta(days=3)).date().isoformat(),
    }
    await anna.send(
        at(now - timedelta(days=4), anna.add(**lot)),
        at(now, command("discard", lot=anna.key(**lot))),
    )

    report = (await anna.client.get(f"/api/households/{anna.id}/impact")).json()

    [milk] = report["top_wasted"]
    assert milk["early_location_id"] == anna.fridge
