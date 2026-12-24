"""The stock rules. Pure: no database, no framework. `frontend/src/data/apply.ts` mirrors
this file, and `shared/stock-cases.json` keeps the two equal."""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from msgspec import Meta, Struct, structs

from speis.domain import DateKind, Level, NormalizesVariant, Variant

MAX_UNITS = 999
MAX_UNIT_PRICE_CENTS = 100_000
Units = Annotated[int, Meta(ge=1, le=MAX_UNITS)]

LEVEL_ORDER: dict[Level, int] = {"low": 0, "half": 1, "full": 2}


class LotKey(NormalizesVariant, Struct, frozen=True):
    """`variant` defaults to None for keys stored before lots had one."""

    food_id: UUID
    location_id: UUID
    expires_on: date | None
    variant: Variant | None = None


class Lot(Struct, frozen=True, kw_only=True):
    """All units of one food and variant in one location with one expiry date. `level` and
    `opened_on` describe the opened unit, if there is one. `estimated` is true while nobody typed
    the date: it came from a prediction. `barcode` and `receipt_text` are the code or receipt line
    it was added from, so a wrong match can be fixed from the lot. `frozen_on` is the day the lot
    went into a freezer, and None anywhere else: a freezer date is a rough guess, so what counts
    there is how long the food has been in."""

    food_id: UUID
    location_id: UUID
    expires_on: date | None
    variant: Variant | None = None
    units: int
    level: Level
    date_kind: DateKind
    opened_on: date | None
    needs_review: bool
    estimated: bool
    added_by: UUID | None
    added_at: datetime
    last_confirmed_at: datetime
    last_confirmed_by: UUID | None
    barcode: str | None = None
    receipt_text: str | None = None
    missing_bottles: int = 0
    bottle_pack_size: int = 1
    frozen_on: date | None = None

    @property
    def key(self) -> LotKey:
        return LotKey(self.food_id, self.location_id, self.expires_on, self.variant)


class FromReceipt(Struct, kw_only=True):
    """A command that may come from adding a waiting receipt. `receipt` is then that receipt's
    `take_receipt`, and the command applies only if that take did."""

    receipt: UUID | None = None


class Add(NormalizesVariant, FromReceipt, tag="add", kw_only=True):
    """`estimated` says the phone predicted `expires_on` instead of someone typing it.
    `pack_size` is set for a food counted by the piece: `units` counts pieces, and this many
    come in one pack. `barcode` or `receipt_text` names the code or receipt line it came from."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    location_id: UUID
    expires_on: date | None
    date_kind: DateKind
    units: Units = 1
    estimated: bool = False
    variant: Variant | None = None
    pack_size: Units | None = None
    barcode: str | None = None
    receipt_text: str | None = None
    unit_price_cents: Annotated[int, Meta(ge=1, le=MAX_UNIT_PRICE_CENTS)] | None = None


class UseUp(Struct, tag="use_up", kw_only=True):
    """Eaten. Removes at most the units that exist; the opened unit goes first."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    units: Units = 1
    bottle_pack_size: Units | None = None
    after_undo: UUID | None = None


class Discard(Struct, tag="discard", kw_only=True):
    """Thrown away. Same rules as `use_up`."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    units: Units = 1
    bottle_pack_size: Units | None = None
    after_undo: UUID | None = None


class Gone(Struct, tag="gone", kw_only=True):
    """Gone, and nobody said how: neither eaten nor thrown away. Same rules as `use_up`."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    units: Units = 1
    after_undo: UUID | None = None


class SetLevel(Struct, tag="set_level", kw_only=True):
    id: UUID
    occurred_at: datetime
    lot: LotKey
    level: Level


class Open(Struct, tag="open", kw_only=True):
    """Marks one unit opened. With `opened_expires_on` earlier than the lot's date, that unit
    splits off into its own lot with the earlier date."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    opened_expires_on: date | None = None


class Freeze(Struct, tag="freeze", kw_only=True):
    """Moves units to a freezer with a new best-before date. `units` None freezes the lot."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    to_location_id: UUID
    expires_on: date | None
    units: Units | None = None


class Move(Struct, tag="move", kw_only=True):
    id: UUID
    occurred_at: datetime
    lot: LotKey
    to_location_id: UUID
    units: Units | None = None


class SetExpiry(Struct, tag="set_expiry", kw_only=True):
    """A date someone read off the package, or with `estimated` a new guess such as "still fine,
    check again in two days". `units` dates only some units, like two jars of one sauce with
    different dates; they split off as sealed units, like `move`. None dates the whole lot."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    expires_on: date | None
    date_kind: DateKind
    estimated: bool = False
    confirm_date_kind: bool = False
    units: Units | None = None


class Confirm(Struct, tag="confirm", kw_only=True):
    """Still here: the fridge check saw it."""

    id: UUID
    occurred_at: datetime
    lot: LotKey


class SetVariant(NormalizesVariant, Struct, tag="set_variant", kw_only=True):
    """Names the lot's variant, or with None takes it away. Into a lot with that key it merges."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    variant: Variant | None


class SetFood(Struct, tag="set_food", kw_only=True):
    """The lot is another food: it keeps its place, date and variant, and merges into a lot of
    that food with the same key. With no food it was not food at all and leaves the stock."""

    id: UUID
    occurred_at: datetime
    lot: LotKey
    food_id: UUID | None


LotCommand = (
    Add
    | UseUp
    | Discard
    | Gone
    | SetLevel
    | Open
    | Freeze
    | Move
    | SetExpiry
    | Confirm
    | SetVariant
    | SetFood
)


class Outcome(Struct, frozen=True):
    stock: list[Lot]
    units: int


def touched_keys(command: LotCommand) -> list[LotKey]:
    """Every lot key `apply` may read or write for this command."""
    match command:
        case Add():
            return [
                LotKey(command.food_id, command.location_id, command.expires_on, command.variant)
            ]
        case Move() | Freeze():
            expires_on = (
                command.expires_on if isinstance(command, Freeze) else command.lot.expires_on
            )
            return [
                command.lot,
                structs.replace(
                    command.lot, location_id=command.to_location_id, expires_on=expires_on
                ),
            ]
        case SetExpiry():
            return [command.lot, structs.replace(command.lot, expires_on=command.expires_on)]
        case Open() if command.opened_expires_on is not None:
            return [command.lot, structs.replace(command.lot, expires_on=command.opened_expires_on)]
        case SetVariant():
            return [command.lot, structs.replace(command.lot, variant=command.variant)]
        case SetFood() if command.food_id is not None:
            return [command.lot, structs.replace(command.lot, food_id=command.food_id)]
        case _:
            return [command.lot]


def learned_date_kind(command: Add | SetExpiry) -> DateKind | None:
    """A package label can be confirmed while its calendar date remains an estimate."""
    if command.expires_on is None:
        return None
    if not command.estimated or (isinstance(command, SetExpiry) and command.confirm_date_kind):
        return command.date_kind
    return None


def learned_shelf_life(command: Add | SetExpiry, lot: Lot | None = None) -> int | None:
    """The days a typed date teaches its food's estimate in its place, or None. Only a date for
    a sealed lot teaches, counted from the local day of the add, and never a date before it.
    `lot` is the set_expiry's lot before the change."""
    if command.estimated or command.expires_on is None:
        return None
    if isinstance(command, Add):
        added_on = command.occurred_at.date()
    elif lot is None or lot.opened_on is not None:
        return None
    else:
        added_on = lot.added_at.astimezone(command.occurred_at.tzinfo).date()
    days = (command.expires_on - added_on).days
    return days if days >= 0 else None


def learned_opened_days(command: SetExpiry, lot: Lot) -> int | None:
    """The days a typed date teaches about how long its food keeps once opened, or None. Only a
    date for an opened lot teaches, counted from the day it was opened, and never a date before
    it. Splitting part of a lot moves sealed units and leaves the opened one behind, so it does
    not teach. `lot` is the lot before the change."""
    if command.estimated or command.expires_on is None or lot.opened_on is None:
        return None
    if (
        command.expires_on != lot.expires_on
        and command.units is not None
        and command.units < lot.units
    ):
        return None
    days = (command.expires_on - lot.opened_on).days
    return days if days >= 0 else None


def total_units(lot: Lot, size: int) -> int:
    """Physical units represented by `lot` when each pack holds `size` units."""
    return lot.units * size - lot.missing_bottles


def pack_units(total: int, size: int) -> tuple[int, int]:
    """Pack count and missing-bottle remainder representing `total` physical units."""
    return (total + size - 1) // size, (-total) % size


def repack(lot: Lot, old_size: int, new_size: int) -> Lot:
    """Change representation without changing the physical quantity."""
    units, missing = pack_units(total_units(lot, old_size), new_size)
    return structs.replace(
        lot,
        units=units,
        missing_bottles=missing,
        bottle_pack_size=new_size,
    )


def merge(existing: Lot, incoming: Lot) -> Lot:
    """Two lots with one key become one: the sum of units, the emptier opened unit, the stricter
    date kind, a typed date over an estimate, the first add, the latest confirmation, and the
    earlier day in the freezer. The code and receipt line are the first add's, or the other's
    where the first has none."""
    first = incoming if incoming.added_at < existing.added_at else existing
    second = existing if first is incoming else incoming
    last = incoming if incoming.last_confirmed_at > existing.last_confirmed_at else existing
    opened = [day for day in (existing.opened_on, incoming.opened_on) if day is not None]
    frozen = [day for day in (existing.frozen_on, incoming.frozen_on) if day is not None]
    size = existing.bottle_pack_size if existing.bottle_pack_size > 1 else incoming.bottle_pack_size
    source_size = incoming.bottle_pack_size if incoming.bottle_pack_size > 1 else size
    units, missing = pack_units(
        total_units(existing, size) + total_units(incoming, source_size), size
    )
    return structs.replace(
        existing,
        units=units,
        missing_bottles=missing,
        bottle_pack_size=size,
        level=min(existing.level, incoming.level, key=LEVEL_ORDER.__getitem__),
        date_kind="use_by"
        if "use_by" in (existing.date_kind, incoming.date_kind)
        else "best_before",
        opened_on=min(opened) if opened else None,
        needs_review=existing.needs_review or incoming.needs_review,
        estimated=existing.estimated and incoming.estimated,
        added_by=first.added_by,
        added_at=first.added_at,
        last_confirmed_at=last.last_confirmed_at,
        last_confirmed_by=last.last_confirmed_by,
        barcode=first.barcode if first.barcode is not None else second.barcode,
        receipt_text=first.receipt_text if first.receipt_text is not None else second.receipt_text,
        frozen_on=min(frozen) if frozen else None,
    )


def sighted(lot: Lot, occurred_at: datetime, actor: UUID) -> Lot:
    """Record a physical sighting without letting an older event overwrite a newer one."""
    if occurred_at < lot.last_confirmed_at:
        return lot
    return structs.replace(lot, last_confirmed_at=occurred_at, last_confirmed_by=actor)


def _put(stock: dict[LotKey, Lot], lot: Lot, capacities: Mapping[LotKey, int]) -> None:
    size = capacities.get(lot.key)
    if size:
        lot = repack(lot, lot.bottle_pack_size if lot.bottle_pack_size > 1 else size, size)
    existing = stock.get(lot.key)
    if existing is not None and size:
        existing = repack(
            existing, existing.bottle_pack_size if existing.bottle_pack_size > 1 else size, size
        )
    stock[lot.key] = lot if existing is None else merge(existing, lot)


def _take(stock: dict[LotKey, Lot], lot: Lot, units: int) -> Lot:
    """Removes `units` from `lot` and returns them as a lot of their own. Taking part of a lot
    takes sealed units and leaves the opened one behind."""
    if units >= lot.units:
        del stock[lot.key]
        return lot
    stock[lot.key] = structs.replace(lot, units=lot.units - units)
    return structs.replace(lot, units=units, level="full", opened_on=None, missing_bottles=0)


def _some(lot: Lot, units: int | None) -> int:
    """The units a command for `units` of `lot` acts on: all of them for None."""
    return lot.units if units is None else min(units, lot.units)


def apply(
    lots: Sequence[Lot],
    command: LotCommand,
    actor: UUID,
    *,
    needs_review: bool = False,
    capacities: Mapping[LotKey, int] | None = None,
    into_freezer: bool = False,
) -> Outcome:
    """The stock after `command`. Commands written against an older stock are clamped, never
    refused, so phones that sync in any order end with the same stock. `into_freezer` says that
    the place an `add`, `move` or `freeze` puts food in is a freezer."""
    capacities = capacities or {}
    stock = {lot.key: lot for lot in lots}
    today = command.occurred_at.date()
    for key, size in capacities.items():
        if key in stock and stock[key].bottle_pack_size == 1:
            stock[key] = structs.replace(stock[key], bottle_pack_size=size)

    if isinstance(command, Add):
        _put(
            stock,
            Lot(
                food_id=command.food_id,
                location_id=command.location_id,
                expires_on=command.expires_on,
                variant=command.variant,
                units=command.units,
                level="full",
                date_kind=command.date_kind,
                opened_on=None,
                needs_review=needs_review,
                estimated=command.estimated,
                added_by=actor,
                added_at=command.occurred_at,
                last_confirmed_at=command.occurred_at,
                last_confirmed_by=actor,
                barcode=command.barcode,
                receipt_text=command.receipt_text,
                frozen_on=today if into_freezer else None,
            ),
            capacities,
        )
        return Outcome(list(stock.values()), command.units)

    lot = stock.get(command.lot)
    if lot is None:
        return Outcome(list(stock.values()), 0)

    match command:
        case UseUp() | Discard() | Gone():
            if isinstance(command, UseUp | Discard) and command.bottle_pack_size is not None:
                size = command.bottle_pack_size
                available = total_units(lot, size)
                removed = min(command.units, available)
                remaining = available - removed
                if remaining == 0:
                    del stock[lot.key]
                else:
                    units, missing = pack_units(remaining, size)
                    stock[lot.key] = sighted(
                        structs.replace(
                            lot,
                            units=units,
                            missing_bottles=missing,
                            bottle_pack_size=size,
                            level="full",
                            opened_on=None,
                        ),
                        command.occurred_at,
                        actor,
                    )
                return Outcome(list(stock.values()), removed)
            removed = min(command.units, lot.units)
            if removed == lot.units:
                del stock[lot.key]
            else:
                stock[lot.key] = sighted(
                    structs.replace(
                        lot,
                        units=lot.units - removed,
                        level="full",
                        opened_on=None,
                        missing_bottles=0,
                    ),
                    command.occurred_at,
                    actor,
                )
            return Outcome(list(stock.values()), removed)
        case SetLevel():
            opened_on = lot.opened_on or (today if command.level != "full" else None)
            stock[lot.key] = sighted(
                structs.replace(lot, level=command.level, opened_on=opened_on),
                command.occurred_at,
                actor,
            )
            return Outcome(list(stock.values()), 1)
        case Open():
            seen = sighted(lot, command.occurred_at, actor)
            new_date = command.opened_expires_on
            if new_date is None or (seen.expires_on is not None and new_date >= seen.expires_on):
                stock[seen.key] = structs.replace(seen, opened_on=seen.opened_on or today)
                return Outcome(list(stock.values()), 1)
            opened = seen.opened_on or today
            del stock[seen.key]
            if seen.units > 1:
                stock[seen.key] = structs.replace(
                    seen,
                    units=seen.units - 1,
                    level="full",
                    opened_on=None,
                    missing_bottles=0,
                )
            _put(
                stock,
                structs.replace(
                    seen, units=1, expires_on=new_date, opened_on=opened, estimated=True
                ),
                capacities,
            )
            return Outcome(list(stock.values()), 1)
        case Move() | Freeze():
            target = touched_keys(command)[1]
            if target == lot.key:
                return Outcome(list(stock.values()), 0)
            units = _some(lot, command.units)
            taken = sighted(_take(stock, lot, units), command.occurred_at, actor)
            if isinstance(command, Freeze):
                taken = structs.replace(
                    taken, expires_on=command.expires_on, date_kind="best_before", estimated=True
                )
            # Between two freezers the food stays frozen. Thawed food follows its date again.
            frozen_on = (taken.frozen_on or today) if into_freezer else None
            _put(
                stock,
                structs.replace(taken, location_id=command.to_location_id, frozen_on=frozen_on),
                capacities,
            )
            return Outcome(list(stock.values()), units)
        case SetExpiry():
            # The same date only changes the kind or makes it exact, and that is true of every unit.
            units = lot.units if command.expires_on == lot.expires_on else _some(lot, command.units)
            taken = sighted(_take(stock, lot, units), command.occurred_at, actor)
            _put(
                stock,
                structs.replace(
                    taken,
                    expires_on=command.expires_on,
                    date_kind=command.date_kind,
                    needs_review=False,
                    estimated=command.estimated,
                ),
                capacities,
            )
            return Outcome(list(stock.values()), units)
        case Confirm():
            stock[lot.key] = sighted(lot, command.occurred_at, actor)
            return Outcome(list(stock.values()), lot.units)
        case SetVariant():
            if command.variant == lot.variant:
                return Outcome(list(stock.values()), 0)
            del stock[lot.key]
            _put(stock, structs.replace(lot, variant=command.variant), capacities)
            return Outcome(list(stock.values()), lot.units)
        case SetFood():
            if command.food_id == lot.food_id:
                return Outcome(list(stock.values()), 0)
            del stock[lot.key]
            if command.food_id is not None:
                _put(stock, structs.replace(lot, food_id=command.food_id), capacities)
            return Outcome(list(stock.values()), lot.units)
