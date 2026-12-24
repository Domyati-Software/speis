from typing import Any

import pytest

from tests.stock_helpers import CREAM, MILK, SALT, Home, command


def layers(
    fixed: int | None = None, learned: tuple[int, int] | None = None, built_in: int | None = 7
) -> dict[str, Any]:
    """A place's prediction; cream keeps 7 days in the fridge by the catalog."""
    days = None if learned is None else {"days": learned[0], "count": learned[1]}
    return {"fixed": fixed, "learned": days, "built_in": built_in}


def fix(home: Home, days: int | None) -> dict[str, Any]:
    return command("set_shelf_life", food_id=CREAM, location_id=home.fridge, days=days)


async def test_adds_teach_the_add_grid_and_the_prediction(anna: Home) -> None:
    await anna.send(
        anna.add(food_id=CREAM, expires_on="2026-12-08", date_kind="use_by"),
        anna.add(food_id=CREAM, expires_on="2026-12-10", date_kind="use_by"),
        anna.add(food_id=CREAM, expires_on="2026-12-09", date_kind="use_by"),
        anna.add(food_id=MILK, location_id=anna.pantry, expires_on="2026-12-30"),
    )

    body = await anna.foods()
    cream = next(f for f in body["foods"] if f["id"] == CREAM)
    milk = next(f for f in body["foods"] if f["id"] == MILK)
    assert body["frequent"][:2] == [CREAM, MILK]
    assert cream["add_count"] == 3
    assert cream["predictions"][anna.fridge] == layers(learned=(5, 3))
    assert milk["default_location_id"] == anna.pantry
    assert milk["predictions"][anna.pantry]["learned"] == {"days": 26, "count": 1}
    assert milk["predictions"][anna.fridge]["learned"] is None


async def test_estimates_do_not_teach_the_prediction_but_a_typed_date_does(anna: Home) -> None:
    await anna.send(
        anna.add(food_id=CREAM, expires_on="2026-12-11", date_kind="use_by", estimated=True),
    )
    await anna.send(
        command(
            "set_expiry",
            lot=anna.key(food_id=CREAM, expires_on="2026-12-11"),
            expires_on="2026-12-13",
            date_kind="use_by",
        )
    )

    [lot] = await anna.lots()
    assert lot["estimated"] is False
    assert await anna.prediction_at(CREAM, anna.fridge) == layers(learned=(9, 1))


async def test_a_date_typed_after_midnight_counts_from_the_local_day_of_the_add(
    anna: Home,
) -> None:
    # 00:30 in Berlin on 17 December is still the 16th in UTC.
    await anna.send(
        anna.add(
            food_id=CREAM,
            expires_on="2026-12-20",
            estimated=True,
            occurred_at="2026-12-17T00:30:00+01:00",
        )
    )
    await anna.send(
        command(
            "set_expiry",
            lot=anna.key(food_id=CREAM, expires_on="2026-12-20"),
            expires_on="2026-12-24",
            date_kind="use_by",
            occurred_at="2026-12-17T00:40:00+01:00",
        )
    )

    assert await anna.prediction_at(CREAM, anna.fridge) == layers(learned=(7, 1))


async def test_an_estimated_correction_teaches_nothing(anna: Home) -> None:
    await anna.send(anna.add(food_id=CREAM, expires_on="2026-12-11", estimated=True))
    await anna.send(
        command(
            "set_expiry",
            lot=anna.key(food_id=CREAM, expires_on="2026-12-11"),
            expires_on="2026-12-06",
            date_kind="best_before",
            estimated=True,
        )
    )

    assert await anna.prediction_at(CREAM, anna.fridge) == layers()
    assert (await anna.lots())[0]["estimated"] is True


async def test_forgetting_a_shelf_life_brings_back_the_built_in_estimate_until_undone(
    anna: Home,
) -> None:
    await anna.send(
        anna.add(food_id=CREAM, expires_on="2026-12-08", date_kind="use_by"),
        anna.add(food_id=CREAM, expires_on="2026-12-10", date_kind="use_by"),
    )
    forget = command("forget_shelf_life", food_id=CREAM, location_id=anna.fridge)
    await anna.send(forget)
    forgotten = await anna.prediction_at(CREAM, anna.fridge)
    await anna.send(command("forget_shelf_life", food_id=CREAM, location_id=anna.fridge))
    again = await anna.prediction_at(CREAM, anna.fridge)
    await anna.send(command("undo", event_id=forget["id"]))

    assert forgotten == again == layers()
    assert await anna.prediction_at(CREAM, anna.fridge) == layers(learned=(4, 2))


async def test_undoing_a_forget_keeps_the_dates_typed_since(anna: Home) -> None:
    def typed(day: int) -> dict[str, Any]:
        return anna.add(food_id=CREAM, expires_on=f"2026-12-{day:02d}", date_kind="use_by")

    # Typed 1, 2, 3 and 4 days out, forgotten, then 20 and 21 days out.
    await anna.send(typed(5), typed(6), typed(7), typed(8))
    forget = command("forget_shelf_life", food_id=CREAM, location_id=anna.fridge)
    await anna.send(forget, typed(24), typed(25))
    await anna.send(command("undo", event_id=forget["id"]))

    # The last five, oldest first: 2, 3, 4, 20, 21. Their lower median is 4.
    assert await anna.prediction_at(CREAM, anna.fridge) == layers(learned=(4, 5))


async def test_a_fixed_shelf_life_wins_while_typed_dates_keep_teaching_underneath(
    anna: Home,
) -> None:
    first, second = fix(anna, 10), fix(anna, 12)
    await anna.send(first)
    fixed = await anna.prediction_at(CREAM, anna.fridge)
    await anna.send(anna.add(food_id=CREAM, expires_on="2026-12-08", date_kind="use_by"))
    still_fixed = await anna.prediction_at(CREAM, anna.fridge)
    await anna.send(second, fix(anna, 12))
    await anna.send(command("undo", event_id=second["id"]))
    undone = await anna.prediction_at(CREAM, anna.fridge)
    await anna.send(fix(anna, None))

    assert fixed == layers(fixed=10)
    assert still_fixed == undone == layers(fixed=10, learned=(4, 1))
    assert await anna.prediction_at(CREAM, anna.fridge) == layers(learned=(4, 1))


async def test_an_older_fixed_shelf_life_is_not_undone_over_a_newer_one(anna: Home) -> None:
    older = fix(anna, 10)
    await anna.send(older, fix(anna, 12))

    [result] = await anna.send(command("undo", event_id=older["id"]))

    assert result["reason"] == "stock_changed"
    assert await anna.prediction_at(CREAM, anna.fridge) == layers(fixed=12)


@pytest.mark.parametrize("days", [0, 3651])
async def test_a_fixed_shelf_life_out_of_range_is_refused(anna: Home, days: int) -> None:
    url = f"/api/households/{anna.id}/commands"
    response = await anna.client.post(url, json=[fix(anna, days)])
    assert response.status_code == 400


async def test_an_add_without_date_or_prediction_needs_review(anna: Home) -> None:
    await anna.send(
        anna.add(food_id=SALT, location_id=anna.fridge, expires_on=None),
        anna.add(food_id=MILK, expires_on=None),
    )

    review = {lot["food_id"]: lot["needs_review"] for lot in await anna.lots()}

    assert review == {SALT: True, MILK: False}


async def test_an_add_without_a_date_needs_no_review_where_a_shelf_life_is_fixed(
    anna: Home,
) -> None:
    category = command("create_category", name="Vom Markt")
    created = command(
        "create_food", name="Feldsalat", category=category["id"], location_kind="fridge"
    )
    await anna.send(
        category,
        created,
        command("set_shelf_life", food_id=created["id"], location_id=anna.pantry, days=5),
        anna.add(food_id=created["id"], location_id=anna.fridge, expires_on=None),
        anna.add(food_id=created["id"], location_id=anna.pantry, expires_on=None),
    )
    review = {lot["location_id"]: lot["needs_review"] for lot in await anna.lots()}
    assert review == {anna.fridge: True, anna.pantry: False}


async def test_a_place_where_nothing_sets_a_shelf_life_is_left_out(anna: Home) -> None:
    category = command("create_category", name="Vom Markt")
    created = command(
        "create_food", name="Feldsalat", category=category["id"], location_kind="fridge"
    )
    await anna.send(category, created)

    assert await anna.prediction_at(created["id"], anna.fridge) is None


async def test_a_custom_food_gets_its_categorys_estimate_and_no_icon(anna: Home) -> None:
    created = command(
        "create_food", name="Feldsalat vom Markt", category="vegetables", location_kind="fridge"
    )
    await anna.send(created)

    body = await anna.foods()
    salad = next(f for f in body["foods"] if f["id"] == created["id"])
    vegetables = next(c for c in body["categories"] if c["key"] == "vegetables")
    assert salad["predictions"] == {
        anna.fridge: layers(built_in=4),
        anna.freezer: layers(built_in=180),
        anna.pantry: layers(built_in=3),
    }
    assert vegetables["shelf_life_days"] == {"fridge": 4, "freezer": 180, "pantry": 3}
    assert vegetables["date_kind"] == "best_before"
    assert (salad["icon"], vegetables["icon"]) == (None, "salad")


@pytest.mark.parametrize(
    ("category", "expected"),
    [
        pytest.param("dairy", 3, id="its-categorys-days"),
        pytest.param("vegetables", None, id="none-where-the-category-has-none"),
    ],
)
async def test_a_custom_food_keeps_as_long_once_opened_as_its_category(
    anna: Home, category: str, expected: int | None
) -> None:
    created = command("create_food", name="Vom Markt", category=category, location_kind="fridge")
    await anna.send(created)

    food = next(f for f in (await anna.foods())["foods"] if f["id"] == created["id"])

    assert food["opened_days"] == expected


async def test_a_catalog_food_without_opened_days_does_not_take_its_categorys(
    anna: Home,
) -> None:
    body = await anna.foods()
    butter = next(f for f in body["foods"] if f["key"] == "butter")
    dairy = next(c for c in body["categories"] if c["key"] == "dairy")

    # Butter keeps for weeks once open. Milk, in the same category, keeps three days.
    assert (butter["category"], dairy["opened_days"], butter["opened_days"]) == ("dairy", 3, None)


async def opened_cream(home: Home) -> str:
    """Cream opened on 4 December, in a lot of its own. Returns the lot's date."""
    await home.send(
        home.add(food_id=CREAM, expires_on="2026-12-20", estimated=True),
        command(
            "open",
            lot=home.key(food_id=CREAM, expires_on="2026-12-20"),
            opened_expires_on="2026-12-07",
        ),
    )
    return "2026-12-07"


async def typed(home: Home, lot_date: str, expires_on: str, **fields: Any) -> None:
    lot = home.key(food_id=CREAM, expires_on=lot_date)
    await home.send(command("set_expiry", lot=lot, expires_on=expires_on, **fields))


async def cream(home: Home) -> dict[str, Any]:
    return next(f for f in (await home.foods())["foods"] if f["id"] == CREAM)


async def test_a_date_typed_for_an_opened_lot_teaches_how_long_the_food_keeps_once_open(
    anna: Home,
) -> None:
    lot_date = await opened_cream(anna)
    assert (await cream(anna))["opened_days"] == 3

    await typed(anna, lot_date, "2026-12-10", date_kind="best_before")

    food = await cream(anna)
    assert food["opened_days"] == 6
    # It says nothing about a sealed pack.
    assert food["predictions"][anna.fridge] == layers()


async def test_opened_days_are_the_lower_median_of_the_typed_dates(anna: Home) -> None:
    lot_date = await opened_cream(anna)

    await typed(anna, lot_date, "2026-12-10", date_kind="best_before")
    await typed(anna, "2026-12-10", "2026-12-06", date_kind="best_before")

    assert (await cream(anna))["opened_days"] == 2


@pytest.mark.parametrize(
    ("expires_on", "fields"),
    [
        pytest.param(
            "2026-12-10",
            {"estimated": True, "confirm_date_kind": True},
            id="a-new-guess-that-confirms-the-label",
        ),
        pytest.param("2026-12-03", {}, id="a-date-before-it-was-opened"),
    ],
)
async def test_an_opened_lot_teaches_nothing_from(
    anna: Home, expires_on: str, fields: dict[str, Any]
) -> None:
    lot_date = await opened_cream(anna)

    await typed(anna, lot_date, expires_on, date_kind="best_before", **fields)

    assert (await cream(anna))["opened_days"] == 3


async def test_splitting_sealed_units_off_an_opened_lot_does_not_teach_opened_days(
    anna: Home,
) -> None:
    await anna.send(
        anna.add(food_id=CREAM, expires_on="2026-12-10", units=2, estimated=True),
        command("open", lot=anna.key(food_id=CREAM, expires_on="2026-12-10")),
    )

    await typed(anna, "2026-12-10", "2026-12-20", date_kind="best_before", units=1)

    assert (await cream(anna))["opened_days"] == 3
