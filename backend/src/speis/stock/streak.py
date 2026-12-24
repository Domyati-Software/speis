"""The household's weekly streak: weeks in a row in which someone kept the kitchen up to date."""

from collections.abc import Collection
from datetime import date, timedelta

# What says something about the food in the kitchen. Lists, recipes and names do not.
KITCHEN_KINDS = (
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
    "check_stock",
)

WEEK = timedelta(days=7)
# This many quiet weeks in a row are forgiven: a holiday or a fortnightly shop ends nothing.
FORGIVEN_WEEKS = 1


def week_streak(active: Collection[date], this_week: date) -> int:
    """How many of the weeks in `active` (their Mondays) form the streak that reaches this week.

    The week that is still running never counts as quiet: it can still be kept.
    """
    streak = 1 if this_week in active else 0
    week = this_week - WEEK
    quiet = 0
    while quiet <= FORGIVEN_WEEKS:
        if week in active:
            streak += 1
            quiet = 0
        else:
            quiet += 1
        week -= WEEK
    return streak
