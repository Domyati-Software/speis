from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food, FoodHabit, Location, LotRow


def infer_category_default_locations(
    locations: Sequence[Location],
    stock_rows: Sequence[tuple[UUID, str, str, UUID, int]],
    habit_rows: Sequence[tuple[UUID, str, str, UUID]],
) -> dict[tuple[str, str], UUID]:
    locations_by_id = {loc.id: loc for loc in locations}
    if not locations_by_id:
        return {}

    def pick_winner(counts: Mapping[UUID, int]) -> tuple[UUID, int]:
        return min(
            counts.items(),
            key=lambda item: (-item[1], locations_by_id[item[0]].sort_order),
        )

    stock_by_food: dict[UUID, tuple[str, str, Counter[UUID]]] = {}
    for food_id, category, location_kind, location_id, total_units in stock_rows:
        if location_id not in locations_by_id or total_units <= 0:
            continue
        entry = stock_by_food.get(food_id)
        if entry is None:
            stock_by_food[food_id] = (category, location_kind, Counter({location_id: total_units}))
        else:
            entry[2][location_id] += total_units

    observed: dict[UUID, tuple[str, str, UUID]] = {
        food_id: (category, location_kind, pick_winner(by_loc)[0])
        for food_id, (category, location_kind, by_loc) in stock_by_food.items()
    }
    for food_id, category, location_kind, default_location_id in habit_rows:
        if food_id not in observed and default_location_id in locations_by_id:
            observed[food_id] = (category, location_kind, default_location_id)

    votes_by_bucket: dict[tuple[str, str], Counter[UUID]] = defaultdict(Counter)
    for category, location_kind, location_id in observed.values():
        votes_by_bucket[(category, location_kind)][location_id] += 1

    inferred: dict[tuple[str, str], UUID] = {}
    for (category, location_kind), votes in votes_by_bucket.items():
        winner, vote_count = pick_winner(votes)
        if locations_by_id[winner].kind in (location_kind, "other") or vote_count >= 2:
            inferred[(category, location_kind)] = winner
    return inferred


async def load_category_default_locations(
    db: AsyncSession, household_id: UUID, locations: Sequence[Location]
) -> dict[tuple[str, str], UUID]:
    if not locations:
        return {}
    stock_result = await db.execute(
        select(
            LotRow.food_id,
            Food.category,
            Food.location_kind,
            LotRow.location_id,
            func.sum(LotRow.units),
        )
        .join(Food, Food.id == LotRow.food_id)
        .where(LotRow.household_id == household_id, LotRow.units > 0)
        .group_by(LotRow.food_id, Food.category, Food.location_kind, LotRow.location_id)
    )
    stock_rows = [
        (food_id, category, location_kind, location_id, int(total_units))
        for food_id, category, location_kind, location_id, total_units in stock_result.all()
    ]
    habit_result = await db.execute(
        select(
            FoodHabit.food_id,
            Food.category,
            Food.location_kind,
            FoodHabit.default_location_id,
        )
        .join(Food, Food.id == FoodHabit.food_id)
        .where(
            FoodHabit.household_id == household_id,
            FoodHabit.default_location_id.is_not(None),
        )
    )
    habit_rows = [
        (food_id, category, location_kind, default_location_id)
        for food_id, category, location_kind, default_location_id in habit_result.all()
        if default_location_id is not None
    ]
    return infer_category_default_locations(locations, stock_rows, habit_rows)


def resolve_default_location(
    category: str,
    location_kind: str,
    locations: Sequence[Location],
    *,
    habit_location_id: UUID | None = None,
    category_defaults: Mapping[tuple[str, str], UUID] | None = None,
) -> UUID | None:
    if not locations:
        return None
    location_ids = {loc.id for loc in locations}
    if habit_location_id is not None and habit_location_id in location_ids:
        return habit_location_id
    if category_defaults is not None:
        inferred = category_defaults.get((category, location_kind))
        if inferred is not None and inferred in location_ids:
            return inferred
    return next((loc.id for loc in locations if loc.kind == location_kind), locations[0].id)


def default_location(
    food: Food,
    habit: FoodHabit | None,
    locations: Sequence[Location],
    category_defaults: Mapping[tuple[str, str], UUID] | None = None,
) -> UUID | None:
    return resolve_default_location(
        food.category,
        food.location_kind,
        locations,
        habit_location_id=habit.default_location_id if habit is not None else None,
        category_defaults=category_defaults,
    )
