"""The households an MCP connection reaches, and which of them a tool call is about."""

from collections.abc import Sequence
from typing import Any, Literal
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Household, McpTokenHousehold, Membership


class ConnectedHousehold(Struct, frozen=True):
    id: UUID
    name: str
    member_count: int


HouseholdErrorCode = Literal["household_required", "household_ambiguous", "household_not_connected"]


class HouseholdChoiceError(Exception):
    """The call does not say which connected household it means. Answers with the choices."""

    def __init__(
        self, code: HouseholdErrorCode, message: str, connected: Sequence[ConnectedHousehold]
    ) -> None:
        super().__init__(message)
        self.payload: dict[str, Any] = {
            "error": code,
            "message": message,
            "connected_households": msgspec.to_builtins(connected),
        }


async def connected_households(
    db: AsyncSession, token_id: UUID, user_id: UUID
) -> tuple[ConnectedHousehold, ...]:
    """The connection's households that its member belongs to right now."""
    others = Membership.__table__.alias()
    member_count = (
        select(func.count())
        .where(others.c.household_id == Household.id)
        .correlate(Household)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(Household.id, Household.name, member_count)
        .join(McpTokenHousehold, McpTokenHousehold.household_id == Household.id)
        .join(
            Membership,
            (Membership.household_id == Household.id) & (Membership.user_id == user_id),
        )
        .where(McpTokenHousehold.token_id == token_id)
        .order_by(Household.name, Household.id)
    )
    return tuple(ConnectedHousehold(*row) for row in rows)


def resolve_households(
    connected: Sequence[ConnectedHousehold], named: str | None, *, needs_one: bool
) -> Sequence[ConnectedHousehold]:
    """The households a call is about. More than one only when it names none and may read all."""
    if named is None:
        if needs_one and len(connected) > 1:
            raise HouseholdChoiceError(
                "household_required",
                "This connection reaches several households and nothing was changed or read. "
                "Set 'household' to one of connected_households. Ask the user which one they "
                "mean if it is not clear.",
                connected,
            )
        return connected
    wanted = named.strip()
    matches = [h for h in connected if str(h.id) == wanted.lower()] or [
        h for h in connected if h.name.strip() == wanted
    ]
    if len(matches) == 1:
        return matches
    if matches:
        raise HouseholdChoiceError(
            "household_ambiguous",
            f"Several connected households are called '{wanted}'. Set 'household' to an id "
            "from connected_households. Ask the user which one they mean if it is not clear.",
            connected,
        )
    raise HouseholdChoiceError(
        "household_not_connected",
        f"No connected household has the id or exact name '{wanted}'. Set 'household' to one "
        "of connected_households. The user can connect more households in Speis.",
        connected,
    )
