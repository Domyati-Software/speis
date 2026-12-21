from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Annotated
from uuid import UUID

from litestar import Controller, get
from litestar.di import NamedDependency
from litestar.params import FromPath, QueryParameter
from msgspec import Struct, field
from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import (
    BarcodeAlias,
    Food,
    FoodCategory,
    FoodHabit,
    Location,
    LotRow,
    ReceiptAlias,
    RecipeIngredient,
    ShoppingEntryRow,
    pack_size,
)
from speis.domain import Category, DateKind, LocationKind, StockKind, TileHue
from speis.foods.catalog import (
    Names,
    ShelfLife,
    active_catalog_keys,
    catalog_match,
    food_icon,
    load_catalog,
)
from speis.foods.predict import ShelfLifeLayers, resolve, shelf_life_layers
from speis.foods.product_names import brand_food
from speis.foods.terms import search_foods

FREQUENT_COUNT = 24
SEARCH_LIMIT = 20


class CategoryOut(Struct):
    key: Category
    name: Names
    tile: TileHue
    icon: str | None
    """An icon name, for a tile that stands for the whole category."""
    shelf_life_days: ShelfLife
    date_kind: DateKind
    location_kind: StockKind


class FoodOut(Struct):
    id: UUID
    key: str | None
    custom: bool
    name: Names
    short: Names
    icon: str | None
    """The food's resolved icon name (household override, catalog icon, or spice default). None for
    other custom foods, whose tile shows their letters."""
    default_icon: str | None
    """The food's built-in or category default icon before any household override."""
    aliases: list[str]
    category: Category
    location_kind: LocationKind
    shelf_life_days: ShelfLife
    opened_days: int | None
    date_kind: DateKind
    add_count: int
    min_quantity: int
    """The units the household always wants at home: pieces for a food counted by the piece."""
    default_location_id: UUID | None
    predictions: dict[UUID, ShelfLifeLayers]
    """What sets the shelf life by location id. A place where nothing does is left out."""
    variants: list[str]
    """Varieties the catalog suggests, such as a flour's type."""
    needs_variant: bool
    """The variety is what tells two of this food apart, as with spices: the add sheet asks."""
    pack_size: int | None
    """Set for a food counted by the piece: the pieces in the pack the household adds."""
    default_pack_size: int | None = None
    """Remembered or catalog pack size, even while tracking whole packs."""
    variant_pack_sizes: dict[str, int] = field(default_factory=dict)
    """Remembered pack sizes by variant name, such as Still -> 6 and Sprudel -> 12."""
    catalog_match_id: UUID | None = None


class FoodCatalog(Struct):
    categories: list[CategoryOut]
    foods: list[FoodOut]
    frequent: list[UUID]


def infer_category_default_locations(
    locations: Sequence[Location],
    stock_rows: Sequence[tuple[UUID, str, str, UUID, int]],
    habit_rows: Sequence[tuple[UUID, str, str, UUID]],
) -> dict[tuple[str, str], UUID]:
    locations_by_id = {loc.id: loc for loc in locations}
    if not locations_by_id:
        return {}

    stock_by_food: dict[UUID, tuple[str, str, dict[UUID, int]]] = {}
    for food_id, category, location_kind, location_id, total_units in stock_rows:
        if location_id not in locations_by_id or total_units <= 0:
            continue
        entry = stock_by_food.get(food_id)
        if entry is None:
            stock_by_food[food_id] = (category, location_kind, {location_id: total_units})
        else:
            entry[2][location_id] = entry[2].get(location_id, 0) + total_units

    observed: dict[UUID, tuple[str, str, UUID]] = {}
    for food_id, (category, location_kind, by_loc) in stock_by_food.items():
        winner_loc, _ = min(
            by_loc.items(),
            key=lambda item: (-item[1], locations_by_id[item[0]].sort_order),
        )
        observed[food_id] = (category, location_kind, winner_loc)

    for food_id, category, location_kind, default_location_id in habit_rows:
        if food_id in observed or default_location_id not in locations_by_id:
            continue
        observed[food_id] = (category, location_kind, default_location_id)

    votes_by_bucket: dict[tuple[str, str], dict[UUID, int]] = defaultdict(dict)
    for category, location_kind, location_id in observed.values():
        bucket = votes_by_bucket[(category, location_kind)]
        bucket[location_id] = bucket.get(location_id, 0) + 1

    inferred: dict[tuple[str, str], UUID] = {}
    for (category, location_kind), votes in votes_by_bucket.items():
        winner, vote_count = min(
            votes.items(),
            key=lambda item: (-item[1], locations_by_id[item[0]].sort_order),
        )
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


def default_location(
    food: Food,
    habit: FoodHabit | None,
    locations: Sequence[Location],
    category_defaults: Mapping[tuple[str, str], UUID] | None = None,
) -> UUID | None:
    location_ids = {loc.id for loc in locations}
    if (
        habit is not None
        and habit.default_location_id is not None
        and habit.default_location_id in location_ids
    ):
        return habit.default_location_id
    if category_defaults is not None:
        inferred = category_defaults.get((food.category, food.location_kind))
        if inferred is not None and inferred in location_ids:
            return inferred
    same_kind = [loc for loc in locations if loc.kind == food.location_kind]
    chosen = same_kind or list(locations)
    return chosen[0].id if chosen else None


def food_out(
    food: Food,
    habit: FoodHabit | None,
    locations: Sequence[Location],
    category_defaults: Mapping[tuple[str, str], UUID] | None = None,
) -> FoodOut:
    layers = {loc.id: shelf_life_layers(food, habit, loc) for loc in locations}
    predictions = {loc: place for loc, place in layers.items() if resolve(place) is not None}
    default_icon = food_icon(food.key, food.category)
    return FoodOut(
        id=food.id,
        key=food.key,
        custom=food.key is None,
        name=Names(de=food.name_de, en=food.name_en),
        short=Names(de=food.short_de, en=food.short_en),
        icon=habit.icon if habit and habit.icon is not None else default_icon,
        default_icon=default_icon,
        aliases=food.aliases,
        category=food.category,
        location_kind=food.location_kind,
        shelf_life_days=ShelfLife(**food.shelf_life_days),
        opened_days=food.opened_days,
        date_kind=habit.date_kind if habit and habit.date_kind is not None else food.date_kind,
        add_count=habit.add_count if habit else 0,
        min_quantity=habit.min_quantity if habit else 1,
        default_location_id=default_location(food, habit, locations, category_defaults),
        predictions=predictions,
        variants=food.variants,
        needs_variant=food.needs_variant,
        pack_size=pack_size(food, habit),
        default_pack_size=(habit.pack_size if habit else None) or food.pack_size,
        variant_pack_sizes=dict(habit.variant_pack_sizes) if habit else {},
        catalog_match_id=catalog_match(food.name_de) if food.key is None else None,
    )


async def household_foods(
    db: AsyncSession, household_id: UUID, only: Sequence[UUID] | None = None
) -> list[tuple[Food, FoodHabit | None]]:
    statement = (
        select(Food, FoodHabit)
        .outerjoin(
            FoodHabit, and_(FoodHabit.food_id == Food.id, FoodHabit.household_id == household_id)
        )
        .where(Food.visible_to(household_id))
        .order_by(Food.name_de)
    )
    if only is not None:
        statement = statement.where(Food.id.in_(only))
    else:
        # Known scans and receipt matches need their food even after the last lot is gone.
        references = (LotRow, ShoppingEntryRow, RecipeIngredient, BarcodeAlias, ReceiptAlias)
        statement = statement.where(
            or_(
                Food.key.is_(None),
                Food.key.in_(active_catalog_keys()),
                *(
                    exists(
                        select(1).where(
                            model.household_id == household_id, model.food_id == Food.id
                        )
                    )
                    for model in references
                ),
            )
        )
    return [(food, habit) for food, habit in (await db.execute(statement)).all()]


async def household_locations(db: AsyncSession, household_id: UUID) -> list[Location]:
    return list(
        await db.scalars(
            select(Location)
            .where(Location.household_id == household_id)
            .order_by(Location.sort_order)
        )
    )


def frequent_foods(rows: Sequence[tuple[Food, FoodHabit | None]]) -> list[UUID]:
    """The most added foods, topped up with the catalog's starter set."""
    added = sorted(
        ((food, habit) for food, habit in rows if habit is not None and habit.add_count > 0),
        key=lambda row: (row[1].add_count, row[1].last_added_at),  # type: ignore[union-attr]
        reverse=True,
    )
    frequent = [food.id for food, _ in added[:FREQUENT_COUNT]]
    known = {food.key: food.id for food, _ in rows if food.key is not None}
    for key in load_catalog().starter:
        if len(frequent) >= FREQUENT_COUNT:
            break
        if (food_id := known.get(key)) is not None and food_id not in frequent:
            frequent.append(food_id)
    return frequent


class FoodsController(Controller):
    path = "/foods"

    @get("")
    async def catalog(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> FoodCatalog:
        locations = await household_locations(db_session, household_id)
        category_defaults = await load_category_default_locations(
            db_session, household_id, locations
        )
        rows = await household_foods(db_session, household_id)
        custom_categories = await db_session.scalars(
            select(FoodCategory)
            .where(FoodCategory.household_id == household_id)
            .order_by(func.lower(FoodCategory.name), FoodCategory.key)
        )
        return FoodCatalog(
            categories=[
                CategoryOut(
                    key=c.key,
                    name=c.name,
                    tile=c.tile,
                    icon=c.icon,
                    shelf_life_days=c.shelf_life_days,
                    date_kind=c.date_kind,
                    location_kind=c.location,
                )
                for c in load_catalog().categories
            ]
            + [
                CategoryOut(
                    key=c.key,
                    name=Names(de=c.name, en=c.name),
                    tile="grey",
                    icon=None,
                    shelf_life_days=ShelfLife(),
                    date_kind="best_before",
                    location_kind="pantry",
                )
                for c in custom_categories
            ],
            foods=[food_out(food, habit, locations, category_defaults) for food, habit in rows],
            frequent=frequent_foods(rows),
        )

    @get("/search")
    async def search(
        self,
        household_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        q: Annotated[str, QueryParameter(min_length=1, max_length=60)],
    ) -> list[FoodOut]:
        query = q.strip()
        ranked = await search_foods(
            db_session, household_id, query, SEARCH_LIMIT, preferred=brand_food(query)
        )
        if not ranked:
            return []
        locations = await household_locations(db_session, household_id)
        category_defaults = await load_category_default_locations(
            db_session, household_id, locations
        )
        by_id = {
            food.id: food_out(food, habit, locations, category_defaults)
            for food, habit in await household_foods(db_session, household_id, ranked)
        }
        return [by_id[food_id] for food_id in ranked]
