"""Inventory unpacking and custom food creation MCP tools."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID, uuid4

from msgspec import Meta, Struct
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import Food, FoodCategory, Location
from speis.domain import (
    Category,
    DateKind,
    FoodName,
    Level,
    LocationKind,
    NormalizesVariant,
    Variant,
)
from speis.foods.catalog import RETIRED_CATEGORIES, built_in_categories
from speis.foods.locations import load_category_default_locations, resolve_default_location
from speis.foods.predict import resolve, shelf_life_layers
from speis.households.service import lock_household
from speis.mcp.context import (
    DEFAULT_CATEGORY_KEY,
    MAX_BATCH_ADD,
    clean_opt_str,
    find_exact_food,
    fold_text,
    foods_by_id,
    foods_with_habits_by_id,
    load_household_context,
    serialize_shopping_entries,
)
from speis.mcp.registry import ToolInputError, ToolSpec, tool_result
from speis.receipts.lines import receipt_text as normalize_receipt_text
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS, Add, LotKey, SetLevel
from speis.stock.commands import (
    RECEIPT_TEXT_LENGTH,
    Command,
    CreateCategory,
    CreateFood,
    LinkBarcode,
    LinkReceiptText,
)
from speis.stock.service import run_commands
from speis.stock.state import ShoppingEntry
from speis.stock.storage import load_shopping


class CreateFoodInput(Struct, forbid_unknown_fields=True, kw_only=True):
    name: Annotated[FoodName, Meta(description="Display name of the custom food.")]
    category: (
        Annotated[
            Category,
            Meta(
                description=(
                    "Built-in category key/name (e.g. 'dairy', 'baking', 'sweets') or a "
                    "custom category name (created automatically if new). Defaults to 'baking'."
                )
            ),
        ]
        | None
    ) = None
    location_kind: Annotated[
        LocationKind,
        Meta(description="Default storage location kind for this food."),
    ] = "pantry"
    date_kind: Annotated[
        DateKind,
        Meta(description="Whether dates on this food are use-by or best-before."),
    ] = "best_before"


class InventoryItemInput(NormalizesVariant, Struct, forbid_unknown_fields=True, kw_only=True):
    food_id: (
        Annotated[UUID, Meta(description="Exact Speis food UUID from search_stock (preferred).")]
        | None
    ) = None
    query: (
        Annotated[
            str,
            Meta(
                min_length=1,
                max_length=60,
                description=(
                    "Food name in German or English if food_id is omitted. "
                    "If no exact catalog match exists, returns candidate "
                    "suggestions so you can pick the right food_id."
                ),
            ),
        ]
        | None
    ) = None
    units: Annotated[
        int,
        Meta(
            ge=1,
            le=MAX_UNITS,
            description="Number of packs/containers (or pieces for eggs).",
        ),
    ] = 1
    level: (
        Annotated[
            Level,
            Meta(
                description=(
                    "Optional initial fill status ('full', 'half', or 'low') when adding an "
                    "already-opened or partially-used item (defaults to 'full')."
                )
            ),
        ]
        | None
    ) = None
    location_id: (
        Annotated[UUID, Meta(description="Optional exact storage location UUID.")] | None
    ) = None
    location_kind: (
        Annotated[
            LocationKind,
            Meta(
                description=(
                    "Optional storage type; if omitted, uses the household's "
                    "learned or default location for this food."
                )
            ),
        ]
        | None
    ) = None
    expires_on: (
        Annotated[
            date,
            Meta(
                description=(
                    "Printed expiry date (YYYY-MM-DD) read from the package. "
                    "If omitted, Speis predicts it from shelf-life rules."
                )
            ),
        ]
        | None
    ) = None
    date_kind: (
        Annotated[
            DateKind,
            Meta(description="Optional date kind; defaults to household habit or catalog."),
        ]
        | None
    ) = None
    variant: (
        Annotated[
            Variant,
            Meta(description="Optional variety/flavor (e.g. '3,5 %', 'Schoko')."),
        ]
        | None
    ) = None
    pack_size: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNITS,
                description="Optional pieces per pack for piece-counted foods.",
            ),
        ]
        | None
    ) = None
    unit_price_cents: (
        Annotated[
            int,
            Meta(
                ge=1,
                le=MAX_UNIT_PRICE_CENTS,
                description=(
                    "Optional price per unit in cents from a receipt (teaches "
                    "Speis household price tracking)."
                ),
            ),
        ]
        | None
    ) = None
    barcode: (
        Annotated[
            str,
            Meta(
                max_length=32,
                description=(
                    "Optional EAN/UPC barcode read from the package (teaches "
                    "Speis Intelligence for future scans)."
                ),
            ),
        ]
        | None
    ) = None
    receipt_text: (
        Annotated[
            str,
            Meta(
                max_length=RECEIPT_TEXT_LENGTH,
                description=(
                    "Optional raw printed receipt line (teaches Speis "
                    "Intelligence for future receipts and eBons)."
                ),
            ),
        ]
        | None
    ) = None
    store: (
        Annotated[
            str,
            Meta(
                max_length=20,
                description=(
                    "Optional store key for receipt learning (e.g. 'rewe', "
                    "'aldi', 'lidl', 'edeka', 'kaufland', 'dm')."
                ),
            ),
        ]
        | None
    ) = None
    create_if_missing: Annotated[
        bool,
        Meta(
            description=(
                "If true and `query` has no exact catalog match, create a "
                "custom food for this household (and custom category if "
                "needed) and add it to inventory."
            )
        ),
    ] = False
    category: (
        Annotated[
            Category,
            Meta(
                description=(
                    "Optional category key or name used when creating a custom "
                    "food (e.g. 'dairy', 'baking', 'Cheese', or a new custom "
                    "category name). Defaults to 'baking'."
                )
            ),
        ]
        | None
    ) = None


class AddToInventoryInput(Struct, forbid_unknown_fields=True, kw_only=True):
    items: Annotated[
        list[InventoryItemInput],
        Meta(min_length=1, max_length=MAX_BATCH_ADD, description="Items to add to inventory."),
    ]


class _CategoryPlanner:
    """Resolves built-in or existing household categories and deduplicates new ones in a batch."""

    def __init__(self, existing: Sequence[FoodCategory]) -> None:
        self._builtin: dict[str, str] = {}
        for key, cat in built_in_categories().items():
            for alias in (key, cat.name.de, cat.name.en):
                self._builtin[fold_text(alias)] = key
        for old, target in RETIRED_CATEGORIES.items():
            self._builtin.setdefault(fold_text(old), target)
        self._by_key: dict[str, str] = {cat.key: cat.key for cat in existing}
        self._by_name: dict[str, str] = {fold_text(cat.name): cat.key for cat in existing}

    def resolve_or_plan(
        self, raw_category: str | None, now: datetime
    ) -> tuple[str, CreateCategory | None]:
        cleaned = " ".join(raw_category.split()) if raw_category else ""
        if not cleaned:
            return DEFAULT_CATEGORY_KEY, None
        folded = fold_text(cleaned)
        if folded in self._builtin:
            return self._builtin[folded], None
        if cleaned in self._by_key:
            return self._by_key[cleaned], None
        if folded in self._by_name:
            return self._by_name[folded], None
        cat_id = uuid4()
        key = str(cat_id)
        cmd = CreateCategory(id=cat_id, occurred_at=now, name=cleaned[:60])
        self._by_key[key] = key
        self._by_name[folded] = key
        return key, cmd


@dataclass(frozen=True)
class _PlannedItem:
    index: int
    add_cmd: Add
    add_cmd_idx: int
    food_id: UUID
    name_de: str
    name_en: str
    location: Location
    expires_on: date | None
    estimated: bool
    date_kind: DateKind
    created_food: bool
    created_category: bool
    unit_price_cents: int | None
    level: Level | None
    barcode_cmd: LinkBarcode | None
    receipt_cmd: LinkReceiptText | None


async def _create_food(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: CreateFoodInput
) -> dict[str, Any]:
    name = clean_opt_str(data.name)
    if not name:
        raise ToolInputError("'name' is required")
    existing_cats = list(
        await db.scalars(select(FoodCategory).where(FoodCategory.household_id == household_id))
    )
    planner = _CategoryPlanner(existing_cats)
    now = datetime.now().astimezone()
    category_key, cat_cmd = planner.resolve_or_plan(clean_opt_str(data.category), now)

    food_id = uuid4()
    food_cmd = CreateFood(
        id=food_id,
        occurred_at=now,
        name=name[:80],
        category=category_key,
        location_kind=data.location_kind,
        date_kind=data.date_kind,
    )
    commands: list[Command] = [*([] if cat_cmd is None else [cat_cmd]), food_cmd]
    results = await run_commands(db, household_id, user_id, commands, source="mcp")
    if cat_cmd is not None and results[0].status == "rejected":
        raise ToolInputError(f"Could not create category '{cat_cmd.name}': {results[0].reason}")
    food_result = results[-1]
    if food_result.status == "rejected":
        raise ToolInputError(f"Could not create food '{name}': {food_result.reason}")

    food = await db.get_one(Food, food_id)
    return tool_result(
        {
            "status": "applied",
            "food_id": str(food.id),
            "name_de": food.name_de,
            "name_en": food.name_en,
            "category": food.category,
            "created_category": cat_cmd is not None,
            "location_kind": food.location_kind,
            "date_kind": food.date_kind,
        }
    )


async def _shopping_diff(
    db: AsyncSession,
    household_id: UUID,
    before: Sequence[ShoppingEntry],
    after: Sequence[ShoppingEntry],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    after_by_key = {(e.food_id, e.text, e.variant): e for e in after}
    before_food_ids = {e.food_id for e in before if e.food_id is not None}
    before_foods = await foods_by_id(db, household_id, before_food_ids)
    removed: list[dict[str, Any]] = []
    for entry in before:
        after_entry = after_by_key.get((entry.food_id, entry.text, entry.variant))
        if after_entry is None or after_entry.quantity < entry.quantity:
            food = before_foods.get(entry.food_id) if entry.food_id is not None else None
            removed.append(
                {
                    "id": str(entry.id),
                    "food_id": str(entry.food_id) if entry.food_id is not None else None,
                    "name_de": food.name_de if food else None,
                    "name_en": food.name_en if food else None,
                    "variant": entry.variant,
                    "text": entry.text,
                    "previous_quantity": entry.quantity,
                    "remaining_quantity": after_entry.quantity if after_entry else 0,
                    "removed": after_entry is None,
                }
            )
    remaining = await serialize_shopping_entries(db, household_id, after)
    return removed, remaining


async def _add_to_inventory(
    db: AsyncSession, household_id: UUID, user_id: UUID, data: AddToInventoryInput
) -> dict[str, Any]:
    # Phase 1: validate all items upfront before taking locks or executing writes.
    cleaned_queries: list[str | None] = []
    for idx, item in enumerate(data.items):
        query = clean_opt_str(item.query)
        if item.food_id is None and query is None:
            raise ToolInputError(f"items[{idx}] must provide 'food_id' or 'query'")
        cleaned_queries.append(query)

    # Acquire the exclusive household lock once so no lock upgrade or advisory deadlock can occur.
    await lock_household(db, household_id)
    ctx = await load_household_context(db, household_id)
    location_list = list(ctx.locations.values())
    if not location_list:
        return tool_result({"error": "no_locations"}, is_error=True)

    category_defaults = await load_category_default_locations(db, household_id, location_list)

    shopping_before = await load_shopping(db, household_id)
    existing_cats = list(
        await db.scalars(select(FoodCategory).where(FoodCategory.household_id == household_id))
    )
    cat_planner = _CategoryPlanner(existing_cats)

    # Pre-resolve query items and bulk-load all referenced foods + habits in one query.
    query_matches: dict[int, tuple[Food | None, list[Food]]] = {}
    needed_food_ids: set[UUID] = {item.food_id for item in data.items if item.food_id is not None}
    for idx, (item, query) in enumerate(zip(data.items, cleaned_queries, strict=True)):
        if item.food_id is None and query is not None:
            exact, candidates = await find_exact_food(db, household_id, query, limit=5)
            query_matches[idx] = (exact, candidates)
            if exact is not None:
                needed_food_ids.add(exact.id)
    foods_and_habits = await foods_with_habits_by_id(db, household_id, needed_food_ids)

    now = datetime.now().astimezone()
    results_by_index: dict[int, dict[str, Any]] = {}
    planned_items: list[_PlannedItem] = []
    phase2a_commands: list[Command] = []

    for idx, (item, query) in enumerate(zip(data.items, cleaned_queries, strict=True)):
        # Validate location BEFORE planning any custom food or category.
        chosen_location: Location | None = None
        if item.location_id is not None:
            chosen_location = ctx.locations.get(item.location_id)
            if chosen_location is None:
                results_by_index[idx] = {
                    "index": idx,
                    "status": "error",
                    "error": "location_not_found",
                    "location_id": str(item.location_id),
                }
                continue
        elif item.location_kind is not None:
            chosen_location = next(
                (loc for loc in location_list if loc.kind == item.location_kind), None
            )
            if chosen_location is None:
                results_by_index[idx] = {
                    "index": idx,
                    "status": "error",
                    "error": "location_kind_not_found",
                    "location_kind": item.location_kind,
                }
                continue

        created_food = False
        created_category = False
        matched_food: Food | None = None
        habit = None

        if item.food_id is not None:
            pair = foods_and_habits.get(item.food_id)
            if pair is None:
                results_by_index[idx] = {
                    "index": idx,
                    "status": "error",
                    "error": "food_not_found",
                    "food_id": str(item.food_id),
                }
                continue
            matched_food, habit = pair
            food_id = matched_food.id
            food_category = matched_food.category
            food_location_kind = matched_food.location_kind
            name_de, name_en = matched_food.name_de, matched_food.name_en
        else:
            assert query is not None
            exact, candidates = query_matches[idx]
            if exact is not None:
                matched_food, habit = foods_and_habits[exact.id]
                food_id = matched_food.id
                food_category = matched_food.category
                food_location_kind = matched_food.location_kind
                name_de, name_en = matched_food.name_de, matched_food.name_en
            elif item.create_if_missing:
                inferred_loc: LocationKind = (
                    item.location_kind
                    if item.location_kind is not None
                    else (chosen_location.kind if chosen_location is not None else "pantry")
                )
                inferred_dk: DateKind = item.date_kind or "best_before"
                cat_key, cat_cmd = cat_planner.resolve_or_plan(clean_opt_str(item.category), now)
                if cat_cmd is not None:
                    phase2a_commands.append(cat_cmd)
                    created_category = True
                food_id = uuid4()
                phase2a_commands.append(
                    CreateFood(
                        id=food_id,
                        occurred_at=now,
                        name=query[:80],
                        category=cat_key,
                        location_kind=inferred_loc,
                        date_kind=inferred_dk,
                    )
                )
                created_food = True
                food_category = cat_key
                food_location_kind = inferred_loc
                name_de = name_en = query[:80]
            else:
                results_by_index[idx] = {
                    "index": idx,
                    "status": "needs_match",
                    "error": "no_exact_match",
                    "query": query,
                    "suggestions": [
                        {
                            "food_id": str(cand.id),
                            "name_de": cand.name_de,
                            "name_en": cand.name_en,
                            "variants": cand.variants,
                        }
                        for cand in candidates
                    ],
                }
                continue

        if chosen_location is None:
            default_id = resolve_default_location(
                food_category,
                food_location_kind,
                location_list,
                habit_location_id=habit.default_location_id if habit is not None else None,
                category_defaults=category_defaults,
            )
            chosen_location = (
                ctx.locations.get(default_id) if default_id is not None else None
            ) or location_list[0]

        expires_on = item.expires_on
        estimated = False
        if expires_on is None and matched_food is not None:
            prediction = resolve(shelf_life_layers(matched_food, habit, chosen_location))
            if prediction is not None:
                expires_on = ctx.today + timedelta(days=prediction.days)
                estimated = True

        date_kind: DateKind = (
            item.date_kind
            if item.date_kind is not None
            else (
                habit.date_kind
                if habit is not None and habit.date_kind is not None
                else (matched_food.date_kind if matched_food is not None else "best_before")
            )
        )

        raw_barcode = clean_opt_str(item.barcode)
        clean_barcode = raw_barcode if raw_barcode and is_valid_barcode(raw_barcode) else None
        raw_receipt = clean_opt_str(item.receipt_text)
        clean_receipt = normalize_receipt_text(raw_receipt) if raw_receipt is not None else None
        if clean_receipt == "":
            clean_receipt = None
        store = clean_opt_str(item.store)
        if store is not None:
            store = store.lower()

        add_cmd = Add(
            id=uuid4(),
            occurred_at=now,
            food_id=food_id,
            location_id=chosen_location.id,
            expires_on=expires_on,
            date_kind=date_kind,
            units=item.units,
            estimated=estimated,
            variant=item.variant,
            pack_size=item.pack_size,
            barcode=clean_barcode,
            receipt_text=clean_receipt,
            unit_price_cents=item.unit_price_cents,
        )
        add_cmd_idx = len(phase2a_commands)
        phase2a_commands.append(add_cmd)

        barcode_cmd = (
            LinkBarcode(
                id=uuid4(),
                occurred_at=now,
                barcode=clean_barcode,
                food_id=food_id,
                variant=item.variant,
                pack_size=item.pack_size,
                picked=True,
            )
            if clean_barcode is not None
            else None
        )
        receipt_cmd = (
            LinkReceiptText(
                id=uuid4(),
                occurred_at=now,
                text=clean_receipt,
                food_id=food_id,
                variant=item.variant,
                picked=True,
                store=store,
                name=raw_receipt,
            )
            if clean_receipt is not None
            else None
        )
        planned_items.append(
            _PlannedItem(
                index=idx,
                add_cmd=add_cmd,
                add_cmd_idx=add_cmd_idx,
                food_id=food_id,
                name_de=name_de,
                name_en=name_en,
                location=chosen_location,
                expires_on=expires_on,
                estimated=estimated,
                date_kind=date_kind,
                created_food=created_food,
                created_category=created_category,
                unit_price_cents=item.unit_price_cents,
                level=item.level,
                barcode_cmd=barcode_cmd,
                receipt_cmd=receipt_cmd,
            )
        )

    # Phase 2A: apply all CreateCategory, CreateFood, and Add commands in one batch.
    phase2a_results = (
        await run_commands(db, household_id, user_id, phase2a_commands, source="mcp")
        if phase2a_commands
        else []
    )

    # Phase 2B: apply fill levels and link barcodes/receipts only for succeeded Adds.
    followup_commands: list[Command] = []
    followup_indices: dict[int, tuple[int | None, int | None, int | None]] = {}
    for planned in planned_items:
        add_res = phase2a_results[planned.add_cmd_idx]
        if add_res.status == "rejected":
            continue
        lvl_idx: int | None = None
        bc_idx: int | None = None
        rc_idx: int | None = None
        if planned.level is not None and planned.level != "full":
            lvl_idx = len(followup_commands)
            followup_commands.append(
                SetLevel(
                    id=uuid4(),
                    occurred_at=now,
                    lot=LotKey(
                        planned.food_id,
                        planned.location.id,
                        planned.expires_on,
                        planned.add_cmd.variant,
                    ),
                    level=planned.level,
                )
            )
        if planned.barcode_cmd is not None:
            bc_idx = len(followup_commands)
            followup_commands.append(planned.barcode_cmd)
        if planned.receipt_cmd is not None:
            rc_idx = len(followup_commands)
            followup_commands.append(planned.receipt_cmd)
        followup_indices[planned.index] = (lvl_idx, bc_idx, rc_idx)

    followup_results = (
        await run_commands(db, household_id, user_id, followup_commands, source="mcp")
        if followup_commands
        else []
    )

    added_count = 0
    for planned in planned_items:
        add_res = phase2a_results[planned.add_cmd_idx]
        if add_res.status == "rejected":
            results_by_index[planned.index] = {
                "index": planned.index,
                "status": "error",
                "error": add_res.reason or "rejected",
                "food_id": str(planned.food_id),
            }
            continue
        lvl_idx, bc_idx, rc_idx = followup_indices[planned.index]
        applied_level: Level = (
            planned.level
            if lvl_idx is not None
            and planned.level is not None
            and followup_results[lvl_idx].status != "rejected"
            else "full"
        )
        learned_barcode = bc_idx is not None and followup_results[bc_idx].status != "rejected"
        learned_receipt = rc_idx is not None and followup_results[rc_idx].status != "rejected"
        added_count += 1
        results_by_index[planned.index] = {
            "index": planned.index,
            "status": add_res.status,
            "event_id": str(planned.add_cmd.id),
            "food_id": str(planned.food_id),
            "name_de": planned.name_de,
            "name_en": planned.name_en,
            "variant": planned.add_cmd.variant,
            "location_id": str(planned.location.id),
            "location_name": planned.location.name,
            "units": planned.add_cmd.units,
            "level": applied_level,
            "expires_on": planned.expires_on.isoformat() if planned.expires_on else None,
            "estimated": planned.estimated,
            "date_kind": planned.date_kind,
            "learned_barcode": learned_barcode,
            "learned_receipt_line": learned_receipt,
            "learned_price": planned.unit_price_cents is not None,
            "created_food": planned.created_food,
            "created_category": planned.created_category,
        }

    results_out = [results_by_index[idx] for idx in range(len(data.items))]
    shopping_after = await load_shopping(db, household_id)
    shopping_list_removed, remaining_shopping_list = await _shopping_diff(
        db, household_id, shopping_before, shopping_after
    )

    return tool_result(
        {
            "household": ctx.household.name,
            "today": ctx.today.isoformat(),
            "added_count": added_count,
            "total_requested": len(data.items),
            "results": results_out,
            "shopping_list_removed": shopping_list_removed,
            "remaining_shopping_list": remaining_shopping_list,
        },
        is_error=added_count == 0,
    )


ADD_TO_INVENTORY_SPEC = ToolSpec(
    name="add_to_inventory",
    description=(
        "Add one or more grocery items to this household's inventory (fridge, freezer, or "
        "pantry) via Speis's event log. Supports an optional `level` ('full', 'half', or 'low') "
        "when adding an already-opened or partially-used item. Designed for unpacking groceries, "
        "packages, or receipt photos parsed by your vision model: predicts missing expiry dates, "
        "automatically fulfils exact matching shopping-list items, teaches Speis Intelligence "
        "(shelf lives, prices, barcode links, and receipt-line links), and returns "
        "`shopping_list_removed` plus `remaining_shopping_list` so you can remove any remaining "
        "bought items (non-food items, free-text entries, or similar foods/variants) via "
        "`remove_from_shopping_list`."
    ),
    input_type=AddToInventoryInput,
    handler=_add_to_inventory,
)

CREATE_FOOD_SPEC = ToolSpec(
    name="create_food",
    description=(
        "Create a custom food (and, if needed, a new custom category) for this household via "
        "Speis's event log when an item does not exist in the built-in catalog."
    ),
    input_type=CreateFoodInput,
    handler=_create_food,
)
