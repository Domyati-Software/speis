"""Stock event snapshots and the household in which they are applied."""

from collections.abc import Mapping
from datetime import date, datetime
from typing import Any
from uuid import UUID

import msgspec
from msgspec import Struct

from speis.stock.apply import Lot, LotKey
from speis.stock.commands import Command, LinkSource, Saving
from speis.stock.impact import Price

LOT_FIELDS = Lot.__struct_fields__


class ShoppingKey(Struct, frozen=True):
    food_id: UUID | None
    text: str | None
    variant: str | None = None


class ShoppingEntry(Struct, kw_only=True):
    id: UUID
    food_id: UUID | None
    text: str | None
    quantity: int
    auto: bool
    added_by: UUID | None
    added_at: datetime
    checked_at: datetime | None
    checked_by: UUID | None
    # Events stored before claims have no `claimed_by`.
    claimed_by: UUID | None = None
    # Events stored before shopping variants have no `variant`.
    variant: str | None = None

    @property
    def key(self) -> ShoppingKey:
        return ShoppingKey(self.food_id, self.text, self.variant)


SHOPPING_FIELDS = ShoppingEntry.__struct_fields__


class LinkKey(Struct, frozen=True):
    """A barcode, or a receipt line's text, that the household linked to a food."""

    source: LinkSource
    key: str


class LinkState(Struct, kw_only=True):
    """What a link says. `food_id` None: the receipt line is not food. `pack_size` is a
    barcode's, `store` and `name` a receipt line's."""

    food_id: UUID | None
    variant: str | None
    linked_by: UUID | None
    linked_at: datetime
    picked: bool
    pack_size: int | None = None
    store: str | None = None
    name: str | None = None


class PackSettings(Struct, kw_only=True):
    pack_size: int | None
    count_by_piece: bool | None
    variant_pack_sizes: dict[str, int]
    food_pack_size: int | None


class HabitBefore(Struct, kw_only=True, omit_defaults=True):
    """A food's habit as it was before an event changed it: only the fields the event changed,
    shelf lives by location id. A fixed shelf life of None means there was none."""

    min_quantity: int | None = None
    pack_settings: PackSettings | None = None
    recent_shelf_lives: dict[UUID, list[int]] = {}
    fixed_shelf_lives: dict[UUID, int | None] = {}

    def overlaps(self, other: "HabitBefore") -> bool:
        """Both changed the same field, or the same field in the same place."""
        return (
            (self.min_quantity is not None and other.min_quantity is not None)
            or (self.pack_settings is not None and other.pack_settings is not None)
            or not self.recent_shelf_lives.keys().isdisjoint(other.recent_shelf_lives)
            or not self.fixed_shelf_lives.keys().isdisjoint(other.fixed_shelf_lives)
        )


class WaitingBefore(Struct, kw_only=True):
    """A waiting receipt as it was before `take_receipt` took it, so undo can bring it back."""

    id: UUID
    store: str
    lines: list[dict[str, Any]]
    missing: dict[str, Any] | None
    total_cents: int | None = None
    price_note: dict[str, Any] | None = None
    capture_id: UUID | None
    received_at: datetime
    upload_digest: bytes | None
    content_digest: bytes | None


class StoredState(Struct, kw_only=True):
    """What an event stores besides the command: the state before it, for undo and history."""

    children: list[UUID] = msgspec.field(default_factory=list)
    habit: HabitBefore | None = None
    prices: list[tuple[LotKey, Price | None]] = msgspec.field(default_factory=list)
    lots: list[tuple[LotKey, Lot | None]] = msgspec.field(default_factory=list)
    shopping: list[tuple[ShoppingKey, ShoppingEntry | None]] = msgspec.field(default_factory=list)
    links: list[tuple[LinkKey, LinkState | None]] = msgspec.field(default_factory=list)
    waiting: WaitingBefore | None = None


def stored_state(payload: Mapping[str, Any]) -> StoredState:
    """An event's stored state. Events stored before `habit` keep the minimum they replaced in
    `previous_min_quantity`."""
    state = msgspec.convert(payload, StoredState)
    previous = payload.get("previous_min_quantity")
    if state.habit is None and previous is not None:
        state.habit = HabitBefore(min_quantity=previous)
    return state


class Record(StoredState, kw_only=True):
    food_id: UUID | None = None
    units: int = 0
    lot_expires_on: date | None = None
    saving: Saving | None = None

    def payload(self, command: Command) -> dict[str, object]:
        state = {key: getattr(self, key) for key in StoredState.__struct_fields__}
        return msgspec.to_builtins({"command": command, **state})


class Context(Struct, frozen=True):
    household_id: UUID
    user_id: UUID
    timezone: str = "Europe/Berlin"
