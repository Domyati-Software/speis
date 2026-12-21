from typing import TYPE_CHECKING, Annotated, Literal, cast, get_args

from msgspec import Meta, Struct, structs

Locale = Literal["de", "en"]
Role = Literal["owner", "member"]
EventSource = Literal["app", "alexa", "mcp"]
HomeIcon = Literal[
    "cottage",
    "apartment",
    "cabin",
    "beach",
    "camper",
    "garden",
    "office",
    "farmhouse",
    "cats",
    "dogs",
    "pets",
]
HOME_ICONS: tuple[HomeIcon, ...] = get_args(HomeIcon)
DEFAULT_HOME_ICON: HomeIcon = HOME_ICONS[0]
LocationKind = Literal["fridge", "freezer", "pantry", "other"]
StockKind = Literal["fridge", "freezer", "pantry"]
Level = Literal["full", "half", "low"]
DateKind = Literal["use_by", "best_before"]
PriceSource = Literal["receipt", "habit", "catalog"]
# An offer on Home that a person closes once for their account, on every device.
Prompt = Literal["reminder_card", "first_check"]
# A push a person asked for once, such as the check before their next shop.
NudgeKind = Literal["first_check"]
NudgeState = Literal["booked", "sent", "landed", "cancelled", "dropped"]
RolloutName = Literal["first_check"]
TileHue = Literal[
    "cream",
    "green",
    "peach",
    "lilac",
    "blue",
    "red",
    "butter",
    "amber",
    "grey",
    "tin",
]
# Cooking creates a food with the recipe's full name.
FoodName = Annotated[str, Meta(min_length=1, max_length=80)]
Category = Annotated[str, Meta(min_length=1, max_length=60)]
LocationName = Annotated[str, Meta(min_length=1, max_length=40)]

VARIANT_LENGTH = 40
Variant = Annotated[str, Meta(max_length=VARIANT_LENGTH)]
"""A food's flavor or variety, such as "Schoko". Structs that carry one inherit
`NormalizesVariant`, so inside it has one space between words and is never empty."""


def normalize_variant(text: str | None) -> str | None:
    """A variant as it is stored and compared: one space between words, and None for no text."""
    return None if text is None else " ".join(text.split()) or None


class NormalizesVariant:
    """Mixed into a Struct with a `variant` field: normalizes it as the struct is decoded. Not a
    Struct itself, so each struct keeps `variant` where its own fields put it."""

    __slots__ = ()

    if TYPE_CHECKING:
        variant: Variant | None

    def __post_init__(self) -> None:
        structs.force_setattr(cast("Struct", self), "variant", normalize_variant(self.variant))
