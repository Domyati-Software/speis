"""Pure O(N) lot drift assessment, mirroring `frontend/src/ui/drift.ts`."""

from collections.abc import Mapping, Sequence
from datetime import date
from math import floor

from msgspec import Struct

from speis.domain import Level, LocationKind
from speis.stock.shopping import counted_units, shortfall

DEFAULT_HORIZON_DAYS = 21
# A lot added this recently is the same shop, not an older one a new purchase replaces.
REBUY_MIN_GAP_DAYS = 2
# Food that keeps longer than this is stocked up on, so buying more says nothing about it.
PERISHABLE_DAYS = 21

LEVEL_FACTOR: dict[Level, float] = {"full": 1.0, "half": 0.7, "low": 0.4}

HORIZON_BOUNDS: dict[LocationKind, tuple[int, int]] = {
    "fridge": (3, 45),
    "pantry": (10, 120),
    "other": (10, 120),
    "freezer": (30, 240),
}


class DriftLot(Struct, frozen=True):
    """Minimal lot facts required to assess drift."""

    id: str
    food_id: str
    location_kind: LocationKind
    confirmed_on: date
    added_on: date
    level: Level = "full"
    units: int = 1
    counted: bool = False
    expires_on: date | None = None
    estimated: bool = False
    opened_on: date | None = None
    opened_days: int | None = None
    needs_review: bool = False
    needs_variant: bool = False
    variant: str | None = None
    predicted_days: int | None = None


class DriftFood(Struct, frozen=True):
    """Minimal food facts required to assess drift."""

    id: str
    cadence_days: int | None = None
    pack_size: int | None = None
    variant_pack_sizes: Mapping[str, int] = {}
    min_quantity: int = 0
    kind_days: Mapping[LocationKind, int | None] = {}


class OpenedReason(Struct, frozen=True, tag="opened", tag_field="kind"):
    days: int


class ReboughtReason(Struct, frozen=True, tag="rebought", tag_field="kind"):
    on: date


class ListReason(Struct, frozen=True, tag="list", tag_field="kind"):
    pass


class EstimatedExpiryReason(Struct, frozen=True, tag="estimatedExpiry", tag_field="kind"):
    on: date


class NeedsReviewReason(Struct, frozen=True, tag="needsReview", tag_field="kind"):
    pass


class PaceReason(Struct, frozen=True, tag="pace", tag_field="kind"):
    usual: int
    seen_days: int


class StaleReason(Struct, frozen=True, tag="stale", tag_field="kind"):
    horizon: int
    seen_days: int


DriftReason = (
    OpenedReason
    | ReboughtReason
    | ListReason
    | EstimatedExpiryReason
    | NeedsReviewReason
    | PaceReason
    | StaleReason
)


class DriftAssessment(Struct, frozen=True):
    horizon: float
    seen_days: int
    drift: float
    unsure: bool
    eligible: bool
    reason: DriftReason


class DriftEntry(Struct, frozen=True):
    lot: DriftLot
    assessment: DriftAssessment


class DriftIndex(Struct, frozen=True):
    """Precomputed household stock facts so assessing every lot takes O(N) instead of O(N²)."""

    counted_by_food: Mapping[str, int]
    newest_added_by_food: Mapping[str, date]
    newest_added_by_variant: Mapping[str, date]


def _round_half_up(value: float) -> int:
    """Matches JS `Math.round` for non-negative values."""
    return floor(value + 0.5)


def _clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def _variant_group_key(food_id: str, variant: str | None) -> str:
    return f"{food_id}\0{(variant or '').strip().lower()}"


def counted_pack_size(lot: DriftLot, food: DriftFood | None) -> int:
    """Effective pack size for a counted lot: variant pack, then food pack, then lot units."""
    if food is not None:
        if (
            lot.variant
            and (per_variant := food.variant_pack_sizes.get(lot.variant))
            and per_variant > 0
        ):
            return per_variant
        if food.pack_size is not None and food.pack_size > 0:
            return food.pack_size
    return lot.units


def expected_counted_left(lot: DriftLot, food: DriftFood | None, today: date) -> int | None:
    """Expected pieces remaining for a counted lot with learned household cadence."""
    if not lot.counted or food is None or food.cadence_days is None or food.cadence_days <= 0:
        return None
    pack = counted_pack_size(lot, food)
    if pack <= 0:
        return None
    seen_days = max(0, (today - lot.confirmed_on).days)
    rate = pack / food.cadence_days
    return max(0, _round_half_up(lot.units - rate * seen_days))


def _horizon_details(lot: DriftLot, food: DriftFood | None) -> tuple[float, int | None, bool, bool]:
    cadence = (
        food.cadence_days
        if food is not None and food.cadence_days and food.cadence_days > 0
        else None
    )
    cadence_driven = False
    if cadence is not None:
        if lot.counted:
            pack = counted_pack_size(lot, food)
            rate = pack / cadence
            base = lot.units / rate
        else:
            base = min(3 * cadence, cadence * (1 + 0.5 * max(0, lot.units - 1)))
        cadence_driven = True
    else:
        fallback = food.kind_days.get(lot.location_kind) if food is not None else None
        base = float(
            lot.predicted_days
            if lot.predicted_days is not None
            else fallback
            if fallback is not None
            else DEFAULT_HORIZON_DAYS
        )

    opened_term: int | None = (
        (lot.opened_days if lot.opened_days is not None else max(3, _round_half_up(base / 2)))
        if lot.opened_on is not None
        else None
    )

    to_expiry: int | None = (
        max(1, (lot.expires_on - lot.confirmed_on).days + 2)
        if lot.estimated and lot.expires_on is not None
        else None
    )

    raw = base
    opened_binding = False
    expiry_binding = False
    if opened_term is not None and opened_term < raw:
        raw = float(opened_term)
        opened_binding = True
    if to_expiry is not None and to_expiry <= raw:
        raw = float(to_expiry)
        expiry_binding = True
        opened_binding = False

    cadence_binding = cadence_driven and not opened_binding and not expiry_binding
    scaled = raw if lot.counted else raw * LEVEL_FACTOR[lot.level]
    min_days, max_days = HORIZON_BOUNDS[lot.location_kind]
    return _clamp(scaled, min_days, max_days), opened_term, expiry_binding, cadence_binding


def lot_horizon(lot: DriftLot, food: DriftFood | None) -> float:
    """Expected shelf-life horizon in days for one lot, mirroring `lotHorizon` in `drift.ts`."""
    return _horizon_details(lot, food)[0]


def build_drift_index(stock: Sequence[DriftLot]) -> DriftIndex:
    """Precomputes per-food counted unit totals and newest addition dates in a single O(N) pass."""
    counted_by_food: dict[str, int] = {}
    newest_added_by_food: dict[str, date] = {}
    newest_added_by_variant: dict[str, date] = {}

    for lot in stock:
        counted_by_food[lot.food_id] = counted_by_food.get(lot.food_id, 0) + counted_units(
            lot.units, lot.level
        )
        prev_food = newest_added_by_food.get(lot.food_id)
        if prev_food is None or lot.added_on > prev_food:
            newest_added_by_food[lot.food_id] = lot.added_on
        v_key = _variant_group_key(lot.food_id, lot.variant)
        prev_variant = newest_added_by_variant.get(v_key)
        if prev_variant is None or lot.added_on > prev_variant:
            newest_added_by_variant[v_key] = lot.added_on

    return DriftIndex(
        counted_by_food=counted_by_food,
        newest_added_by_food=newest_added_by_food,
        newest_added_by_variant=newest_added_by_variant,
    )


def _is_vulnerable(lot: DriftLot) -> bool:
    return lot.opened_on is not None or lot.level != "full" or (lot.counted and lot.units <= 2)


def _rebought_on(lot: DriftLot, index: DriftIndex) -> date | None:
    if not _is_vulnerable(lot):
        return None
    latest = (
        index.newest_added_by_variant.get(_variant_group_key(lot.food_id, lot.variant))
        if lot.needs_variant
        else index.newest_added_by_food.get(lot.food_id)
    )
    if (
        latest is None
        or latest <= lot.confirmed_on
        or (latest - lot.added_on).days < REBUY_MIN_GAP_DAYS
    ):
        return None
    return latest


def _has_list_impact(lot: DriftLot, index: DriftIndex, food: DriftFood | None) -> bool:
    if food is None or food.min_quantity <= 0:
        return False
    total = index.counted_by_food.get(lot.food_id, 0)
    without = total - counted_units(lot.units, lot.level)
    pack = food.pack_size or 1
    return shortfall(food.min_quantity, pack, without) > shortfall(food.min_quantity, pack, total)


def assess_lot(
    lot: DriftLot,
    index: DriftIndex,
    food: DriftFood | None,
    today: date,
) -> DriftAssessment:
    """O(1) drift assessment for one lot against a precomputed household `DriftIndex`."""
    horizon, opened_term, expiry_binding, cadence_binding = _horizon_details(lot, food)
    seen_days = max(0, (today - lot.confirmed_on).days)
    base_drift = seen_days / horizon

    rebought_date = _rebought_on(lot, index)
    list_impact = _has_list_impact(lot, index, food)

    drift = (
        base_drift
        + (0.5 if rebought_date is not None else 0.0)
        + (0.3 if lot.needs_review else 0.0)
        + (0.25 if list_impact else 0.0)
    )
    unsure = drift >= 1.0 and seen_days >= 3
    eligible = drift >= 0.6 or lot.needs_review

    reason: DriftReason
    if rebought_date is not None:
        reason = ReboughtReason(on=rebought_date)
    elif lot.opened_on is not None and opened_term is not None and seen_days >= opened_term:
        reason = OpenedReason(days=max(0, (today - lot.opened_on).days))
    elif expiry_binding and lot.expires_on is not None:
        reason = EstimatedExpiryReason(on=lot.expires_on)
    elif lot.needs_review:
        reason = NeedsReviewReason()
    elif list_impact and base_drift < 1.0:
        reason = ListReason()
    elif cadence_binding:
        reason = PaceReason(usual=_round_half_up(horizon), seen_days=seen_days)
    else:
        reason = StaleReason(horizon=_round_half_up(horizon), seen_days=seen_days)

    return DriftAssessment(
        horizon=horizon,
        seen_days=seen_days,
        drift=drift,
        unsure=unsure,
        eligible=eligible,
        reason=reason,
    )


def assess_stock(
    stock: Sequence[DriftLot],
    foods_by_id: Mapping[str, DriftFood],
    today: date,
) -> list[DriftEntry]:
    """Assesses every lot in `stock` in O(N) time by indexing stock facts once."""
    index = build_drift_index(stock)
    return [
        DriftEntry(
            lot=lot,
            assessment=assess_lot(lot, index, foods_by_id.get(lot.food_id), today),
        )
        for lot in stock
    ]


# The most lots one smart fridge check asks about.
SMART_CHECK_LIMIT = 10


def needs_check(entry: DriftEntry, today: date) -> bool:
    """Whether the smart fridge check asks about the lot, mirroring `isActionableForScope` for the
    smart scope in `drift.ts`. The lots a phone skipped for a few days are known only to it."""
    lot, assessment = entry.lot, entry.assessment
    if lot.confirmed_on == today or not assessment.eligible:
        return False
    if lot.expires_on is not None and lot.expires_on < today:
        return False
    if lot.location_kind == "fridge":
        return True
    return lot.location_kind != "freezer" and assessment.unsure


def smart_queue(entries: Sequence[DriftEntry], today: date) -> list[DriftEntry]:
    """What the smart fridge check asks about, the most doubtful first: `selectQueue` for the
    smart scope in `drift.ts`, before it groups the lots by place."""
    asked = [entry for entry in entries if needs_check(entry, today)]
    asked.sort(key=lambda entry: (-entry.assessment.drift, entry.lot.confirmed_on, entry.lot.id))
    return asked[:SMART_CHECK_LIMIT]


def replaced_by(lot: DriftLot, food: DriftFood | None, variant: str | None, today: date) -> bool:
    """Whether buying the lot's food again, as `variant`, probably replaced the lot: an older one
    that was opened, not full or down to its last pieces, keeps a few weeks at most, and that
    nobody saw today. A lot the purchase merged into was seen today. `replaces` in the app's
    `overlap.ts` is the same rule."""
    same_variety = not lot.needs_variant or _variant_group_key(
        lot.food_id, lot.variant
    ) == _variant_group_key(lot.food_id, variant)
    return (
        same_variety
        and _is_vulnerable(lot)
        and lot.confirmed_on < today
        and (today - lot.added_on).days >= REBUY_MIN_GAP_DAYS
        and lot_horizon(lot, food) <= PERISHABLE_DAYS
    )


def first_replaced_food(
    lots: Sequence[DriftLot],
    foods: Mapping[str, DriftFood],
    bought: Sequence[tuple[str, str | None]],
    today: date,
) -> str | None:
    """The food id of the first purchase in `bought` that probably replaced an older lot."""
    by_food: dict[str, list[DriftLot]] = {}
    for lot in lots:
        by_food.setdefault(lot.food_id, []).append(lot)
    for food_id, variant in bought:
        food = foods.get(food_id)
        if any(replaced_by(lot, food, variant, today) for lot in by_food.get(food_id, ())):
            return food_id
    return None
