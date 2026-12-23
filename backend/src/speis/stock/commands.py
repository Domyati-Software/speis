from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from msgspec import Meta, Struct, structs

from speis.domain import (
    Category,
    DateKind,
    FoodName,
    LocationKind,
    NormalizesVariant,
    Variant,
    normalize_variant,
)
from speis.recipes.commands import DeleteRecipe, SaveRecipe
from speis.stock.apply import (
    MAX_UNITS,
    Add,
    Confirm,
    Discard,
    Freeze,
    Gone,
    LotKey,
    Move,
    Open,
    SetExpiry,
    SetFood,
    SetLevel,
    SetVariant,
    Units,
    UseUp,
)

ShoppingText = Annotated[str, Meta(min_length=1, max_length=80)]
RECEIPT_TEXT_LENGTH = 80
ReceiptText = Annotated[str, Meta(min_length=1, max_length=RECEIPT_TEXT_LENGTH)]
StoreKey = Annotated[str, Meta(min_length=1, max_length=20)]
LinkSource = Literal["barcode", "receipt_line"]


class CreateCategory(Struct, tag="create_category", kw_only=True):
    """A reusable category for this household. The command id becomes the category key."""

    id: UUID
    occurred_at: datetime
    name: Category
    receipt: UUID | None = None

    def __post_init__(self) -> None:
        structs.force_setattr(self, "name", " ".join(self.name.split()))


class CreateFood(Struct, tag="create_food", kw_only=True):
    """A custom food for this household. The command id becomes the food id."""

    id: UUID
    occurred_at: datetime
    name: FoodName
    category: Category
    location_kind: LocationKind
    date_kind: DateKind = "best_before"
    icon: str | None = None
    receipt: UUID | None = None


class SetFoodIcon(Struct, tag="set_food_icon", kw_only=True):
    """Sets or clears the household's icon override for a food. None restores the default."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    icon: str | None


class RenameFood(Struct, tag="rename_food", kw_only=True):
    """Renames one of the household's custom foods. Built-in foods keep their names."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    name: FoodName


class DeleteFood(Struct, tag="delete_food", kw_only=True):
    """Remove a custom food, optionally moving it to the matching catalog food first."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    replacement_id: UUID | None = None


class SetPackSize(NormalizesVariant, Struct, tag="set_pack_size", kw_only=True):
    """Counts a food by the piece (`pack_size` per pack), or with None by whole packs.
    With `variant` set or `keep_mode=True`, updates only the remembered pack size without
    switching tracking mode (converting pack counts to preserve total units in pack mode)."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    pack_size: Units | None
    variant: Variant | None = None
    keep_mode: bool = False


class SetMinQuantity(Struct, tag="set_min_quantity", kw_only=True):
    """The units of a food the household always wants at home: pieces for a food counted by the
    piece, else containers. With fewer left, the food goes on the shopping list for the packs
    that make up the difference. 0 keeps it off the list."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    min_quantity: Annotated[int, Meta(ge=0, le=MAX_UNITS)]


class LotEdit(Struct, kw_only=True):
    """Counts removed from a lot, or a correction upwards. Zero confirms the lot."""

    lot: LotKey
    eaten: Annotated[int, Meta(ge=0)] = 0
    discarded: Annotated[int, Meta(ge=0)] = 0
    gone: Annotated[int, Meta(ge=0)] = 0
    increase: Annotated[int, Meta(ge=0, le=MAX_UNITS)] = 0
    expected_units: Annotated[int, Meta(ge=0, le=MAX_UNITS)] | None = None

    @property
    def removed(self) -> int:
        return self.eaten + self.discarded + self.gone


class MinimumChange(Struct):
    previous: Annotated[int, Meta(ge=0, le=MAX_UNITS)]
    quantity: Annotated[int, Meta(ge=0, le=MAX_UNITS)]


class Purchase(NormalizesVariant, Struct, kw_only=True):
    action: Literal["buy", "skip", "update"]
    packs: Units
    variant: Variant | None = None


class CheckStock(Struct, tag="check_stock", kw_only=True):
    """One undoable count. Without a shopping decision, ordinary restock rules apply."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    edits: list[LotEdit]
    minimum: MinimumChange | None = None
    purchase: Purchase | None = None
    expiry: SetExpiry | None = None
    pack: SetPackSize | None = None
    after_undo: UUID | None = None


class AvoidDuplicate(NormalizesVariant, Struct, tag="avoid_duplicate", kw_only=True):
    """Packs the household decided not to buy because it still had this food."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    variant: Variant | None = None
    units: Units = 1


class ShoppingAdd(NormalizesVariant, Struct, tag="shopping_add", kw_only=True):
    """Puts a food or a free text on the list. Adding an entry that exists adds to its quantity
    and unchecks it. Set exactly one of `food_id` and `text`."""

    id: UUID
    occurred_at: datetime
    food_id: UUID | None = None
    variant: Variant | None = None
    text: ShoppingText | None = None
    quantity: Units = 1


class ShoppingCheck(NormalizesVariant, Struct, tag="shopping_check", kw_only=True):
    """In the basket, or back out of it. Checking does not add stock."""

    id: UUID
    occurred_at: datetime
    food_id: UUID | None = None
    variant: Variant | None = None
    text: ShoppingText | None = None
    checked: bool = True


class ShoppingClaim(NormalizesVariant, Struct, tag="shopping_claim", kw_only=True):
    """ "I'll get it" during a shopping trip, or with `claimed` false, letting it go again. An
    entry in the basket needs nobody to get it, so a claim on one does nothing, and only the
    member who claimed an entry can let it go."""

    id: UUID
    occurred_at: datetime
    food_id: UUID | None = None
    variant: Variant | None = None
    text: ShoppingText | None = None
    claimed: bool = True


class ShoppingSetQuantity(NormalizesVariant, Struct, tag="shopping_set_quantity", kw_only=True):
    """Sets how many of an entry to buy. An entry that is not on the list stays off it."""

    id: UUID
    occurred_at: datetime
    food_id: UUID | None = None
    variant: Variant | None = None
    text: ShoppingText | None = None
    quantity: Units


class ShoppingSetVariant(NormalizesVariant, Struct, tag="shopping_set_variant", kw_only=True):
    """Sets or clears the variety on a food shopping entry, merging if the target already exists."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    variant: Variant | None = None
    new_variant: Variant | None = None

    def __post_init__(self) -> None:
        super().__post_init__()
        structs.force_setattr(self, "new_variant", normalize_variant(self.new_variant))


class ShoppingRemove(NormalizesVariant, Struct, tag="shopping_remove", kw_only=True):
    id: UUID
    occurred_at: datetime
    food_id: UUID | None = None
    variant: Variant | None = None
    text: ShoppingText | None = None
    receipt: UUID | None = None


class LinkBarcode(NormalizesVariant, Struct, tag="link_barcode", kw_only=True):
    """Remembers that a barcode is this food and variant, replacing an earlier link.
    `pack_size` is the pieces in this package, for a food counted by the piece. `picked` is
    false when the member kept the food Speis guessed, and true when they chose it."""

    id: UUID
    occurred_at: datetime
    barcode: str
    food_id: UUID
    variant: Variant | None = None
    pack_size: Units | None = None
    picked: bool = True
    receipt: UUID | None = None


class LinkReceiptText(NormalizesVariant, Struct, tag="link_receipt_text", kw_only=True):
    """Remembers that a receipt line is this food and variant, or with no food that it is not
    food, replacing an earlier link. `picked` is false when the member kept the food Speis
    guessed. `store` and `name` are where the line was printed and how, for the list of links."""

    id: UUID
    occurred_at: datetime
    text: ReceiptText
    food_id: UUID | None
    variant: Variant | None = None
    picked: bool = True
    store: StoreKey | None = None
    name: ReceiptText | None = None
    receipt: UUID | None = None


class ForgetLink(Struct, tag="forget_link", kw_only=True):
    """Forgets what a barcode or receipt line is, so the next scan or receipt asks again. `key`
    is the barcode, or the receipt line's text."""

    id: UUID
    occurred_at: datetime
    source: LinkSource
    key: ReceiptText


class ForgetShelfLife(Struct, tag="forget_shelf_life", kw_only=True):
    """Forgets the shelf lives learned from typed dates for this food in this place, so its
    estimate there goes back to the built-in one."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    location_id: UUID


class SetShelfLife(Struct, tag="set_shelf_life", kw_only=True):
    """Fixes how many days this food keeps in this place, over any estimate, or with `days` null
    lets Speis estimate again. Typed dates keep teaching the estimate underneath."""

    id: UUID
    occurred_at: datetime
    food_id: UUID
    location_id: UUID
    days: Annotated[int, Meta(ge=1, le=3650)] | None


class TakeReceipt(Struct, tag="take_receipt", kw_only=True):
    """Takes a waiting receipt off the list because its items are being added. Only the first
    take applies: with the receipt gone, a take is rejected as `receipt_gone`, and so is every
    command whose `receipt` names that take. A command's `receipt` field lets the add, links,
    new foods and list changes from one receipt apply once, however often they are sent."""

    id: UUID
    occurred_at: datetime
    receipt_id: UUID


class Undo(Struct, tag="undo", kw_only=True):
    """Restores the lots and shopping entries an earlier event changed to their state before it."""

    id: UUID
    occurred_at: datetime
    event_id: UUID


Command = (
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
    | CreateCategory
    | CreateFood
    | RenameFood
    | SetFoodIcon
    | DeleteFood
    | SetPackSize
    | SetMinQuantity
    | CheckStock
    | AvoidDuplicate
    | LinkBarcode
    | LinkReceiptText
    | ForgetLink
    | ForgetShelfLife
    | SetShelfLife
    | ShoppingAdd
    | ShoppingCheck
    | ShoppingClaim
    | ShoppingSetQuantity
    | ShoppingSetVariant
    | ShoppingRemove
    | SaveRecipe
    | DeleteRecipe
    | TakeReceipt
    | Undo
)
ShoppingCommand = (
    ShoppingAdd
    | ShoppingCheck
    | ShoppingClaim
    | ShoppingSetQuantity
    | ShoppingSetVariant
    | ShoppingRemove
)

CommandKind = Literal[
    "add",
    "use_up",
    "discard",
    "gone",
    "set_level",
    "open",
    "freeze",
    "move",
    "set_expiry",
    "confirm",
    "set_variant",
    "set_food",
    "create_category",
    "create_food",
    "rename_food",
    "set_food_icon",
    "delete_food",
    "set_pack_size",
    "set_min_quantity",
    "check_stock",
    "avoid_duplicate",
    "link_barcode",
    "link_receipt_text",
    "forget_link",
    "forget_shelf_life",
    "set_shelf_life",
    "shopping_add",
    "shopping_check",
    "shopping_claim",
    "shopping_set_quantity",
    "shopping_set_variant",
    "shopping_remove",
    "save_recipe",
    "delete_recipe",
    "take_receipt",
    "undo",
]

RejectReason = Literal[
    "food_not_found",
    "food_in_use",
    "recipe_conflict",
    "shopping_conflict",
    "incompatible_units",
    "location_not_found",
    "invalid_entry",
    "event_not_found",
    "cannot_undo",
    "stock_changed",
    "invalid_barcode",
    "receipt_gone",
]


class Rejected(Exception):
    def __init__(self, reason: RejectReason) -> None:
        self.reason: RejectReason = reason


UNDOABLE: frozenset[str] = frozenset(
    {
        "add",
        "take_receipt",
        "use_up",
        "discard",
        "gone",
        "set_level",
        "open",
        "freeze",
        "move",
        "set_expiry",
        "confirm",
        "set_variant",
        "set_food",
        "link_barcode",
        "link_receipt_text",
        "forget_link",
        "forget_shelf_life",
        "set_shelf_life",
        "set_min_quantity",
        "check_stock",
        "avoid_duplicate",
        "shopping_add",
        "shopping_check",
        "shopping_set_quantity",
        "shopping_set_variant",
        "shopping_remove",
    }
)


class Saving(Struct):
    value_cents: int
    currency: str
    exact: bool


class CommandResult(Struct, omit_defaults=True):
    id: UUID
    status: Literal["applied", "duplicate", "rejected"]
    reason: RejectReason | None
    saving: Saving | None = None
    # This stock change put its food on the shopping list, so undoing it takes it off again.
    listed: bool = False
