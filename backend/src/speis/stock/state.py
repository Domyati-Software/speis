"""Stock event snapshots and the household in which they are applied."""

from datetime import date, datetime
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Food
from speis.stock.apply import Lot, LotKey
from speis.stock.commands import Command, LinkSource, Rejected, Saving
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


class StoredState(Struct, kw_only=True):
    """What an event stores besides the command: the state before it, for undo and history."""

    children: list[UUID] = msgspec.field(default_factory=list)
    previous_min_quantity: int | None = None
    prices: list[tuple[LotKey, Price | None]] = msgspec.field(default_factory=list)
    lots: list[tuple[LotKey, Lot | None]] = msgspec.field(default_factory=list)
    shopping: list[tuple[ShoppingKey, ShoppingEntry | None]] = msgspec.field(default_factory=list)
    links: list[tuple[LinkKey, LinkState | None]] = msgspec.field(default_factory=list)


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


async def require_food(db: AsyncSession, ctx: Context, food_id: UUID) -> Food:
    food = await db.scalar(
        select(Food).where(
            Food.id == food_id,
            Food.visible_to(ctx.household_id),
        )
    )
    if food is None:
        raise Rejected("food_not_found")
    return food
