from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from uuid import UUID, uuid4

from litestar.exceptions import ClientException, NotFoundException, PermissionDeniedException
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Household, Location, LotRow, Membership, User
from speis.domain import DEFAULT_HOME_ICON, HOME_ICONS, HomeIcon, Locale, LocationKind, Role
from speis.foods.catalog import Names
from speis.receipts.authorizations import purge_confirmations

DEFAULT_LOCATIONS: dict[LocationKind, Names] = {
    "fridge": Names(de="Kühlschrank", en="Fridge"),
    "freezer": Names(de="Gefrierfach", en="Freezer"),
    "pantry": Names(de="Vorratskammer", en="Pantry"),
}

LocationErrorCode = Literal[
    "location_not_found",
    "location_order_mismatch",
    "location_not_empty",
    "last_location",
]


class LocationOperationError(Exception):
    def __init__(self, code: LocationErrorCode, *, status_code: int = 400) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = status_code


async def _household_location(db: AsyncSession, household_id: UUID, location_id: UUID) -> Location:
    location = await db.scalar(
        select(Location).where(Location.id == location_id, Location.household_id == household_id)
    )
    if location is None:
        raise LocationOperationError("location_not_found", status_code=404)
    return location


async def create_household_location(
    db: AsyncSession, household_id: UUID, *, name: str, kind: LocationKind
) -> Location:
    """Create a storage location at the end of the household's sort order. Caller holds lock."""
    last = await db.scalar(
        select(func.max(Location.sort_order)).where(Location.household_id == household_id)
    )
    location = Location(
        household_id=household_id,
        name=name,
        kind=kind,
        sort_order=(last if last is not None else -1) + 1,
    )
    db.add(location)
    await db.flush()
    return location


async def update_household_location(
    db: AsyncSession,
    household_id: UUID,
    location_id: UUID,
    *,
    name: str | None = None,
    kind: LocationKind | None = None,
) -> Location:
    """Rename a location or change its kind while preserving default-name translation rules."""
    location = await _household_location(db, household_id, location_id)
    if name is not None:
        location.name = name
        location.uses_default_name = False
    elif kind is not None and location.uses_default_name:
        old = DEFAULT_LOCATIONS.get(location.kind)
        new = DEFAULT_LOCATIONS.get(kind)
        if old is None or new is None:
            location.uses_default_name = False
        else:
            location.name = new.de if location.name == old.de else new.en
    if kind is not None:
        location.kind = kind
    await db.flush()
    return location


async def reorder_household_locations(
    db: AsyncSession, household_id: UUID, location_ids: Sequence[UUID]
) -> list[Location]:
    """Set the exact display order for every location in the household."""
    locations = {
        loc.id: loc
        for loc in await db.scalars(select(Location).where(Location.household_id == household_id))
    }
    if sorted(location_ids) != sorted(locations):
        raise LocationOperationError("location_order_mismatch", status_code=400)
    for index, location_id in enumerate(location_ids):
        locations[location_id].sort_order = index
    await db.flush()
    return [locations[location_id] for location_id in location_ids]


async def delete_household_location(
    db: AsyncSession, household_id: UUID, location_id: UUID
) -> Location:
    """Delete an empty location if it is not the household's last remaining location."""
    location = await _household_location(db, household_id, location_id)
    if await db.scalar(select(LotRow.id).where(LotRow.location_id == location_id)):
        raise LocationOperationError("location_not_empty", status_code=409)
    count = await db.scalar(select(func.count()).where(Location.household_id == household_id))
    if count == 1:
        raise LocationOperationError("last_location", status_code=409)
    await db.delete(location)
    await db.flush()
    return location


async def _insert_household(
    db: AsyncSession, household_id: UUID, name: str, locale: Locale
) -> None:
    await db.execute(insert(Household).values(id=household_id, name=name))
    await db.execute(
        insert(Location),
        [
            {
                "id": uuid4(),
                "household_id": household_id,
                "name": names.de if locale == "de" else names.en,
                "uses_default_name": True,
                "kind": kind,
                "sort_order": i,
            }
            for i, (kind, names) in enumerate(DEFAULT_LOCATIONS.items())
        ],
    )


async def pick_unused_home_icon(db: AsyncSession, user_id: UUID) -> HomeIcon:
    used = set(await db.scalars(select(Membership.icon).where(Membership.user_id == user_id)))
    for icon in HOME_ICONS:
        if icon not in used:
            return icon
    return DEFAULT_HOME_ICON


async def create_household(
    db: AsyncSession,
    *,
    name: str,
    locale: Locale,
    owner_id: UUID,
    icon: HomeIcon | None = None,
) -> UUID:
    household_id = uuid4()
    resolved_icon = icon if icon is not None else await pick_unused_home_icon(db, owner_id)
    await _insert_household(db, household_id, name, locale)
    await db.execute(
        insert(Membership).values(
            user_id=owner_id, household_id=household_id, role="owner", icon=resolved_icon
        )
    )
    return household_id


async def create_user(
    db: AsyncSession,
    *,
    google_sub: str,
    email: str,
    display_name: str,
    avatar_url: str | None,
    locale: Locale,
) -> UUID:
    """A new user with their own main household. The main household FK is checked at commit."""
    user_id = uuid4()
    household_id = uuid4()
    name = "Home" if locale == "en" else "Zuhause"
    await _insert_household(db, household_id, name, locale)
    await db.execute(
        insert(User).values(
            id=user_id,
            google_sub=google_sub,
            email=email,
            display_name=display_name,
            avatar_url=avatar_url,
            locale=locale,
            main_household_id=household_id,
        )
    )
    await db.execute(
        insert(Membership).values(
            user_id=user_id, household_id=household_id, role="owner", has_starter_name=True
        )
    )
    return user_id


async def find_membership(db: AsyncSession, user_id: UUID, household_id: UUID) -> Membership | None:
    return await db.scalar(
        select(Membership).where(
            Membership.user_id == user_id, Membership.household_id == household_id
        )
    )


async def lock_household(
    db: AsyncSession, household_id: UUID, *, resource: str | None = None
) -> Household:
    """Lock a whole household, or just one resource within it, until commit.

    A row lock cannot cover a lot or shopping entry before its first insert. For
    one resource, take a transaction advisory lock and a shared household lock.
    An exclusive household lock conflicts with all of these, so a multi-resource
    batch never has to acquire individual locks in a particular order.
    """
    query = (
        select(Household)
        .where(Household.id == household_id)
        .execution_options(populate_existing=True)
    )
    if resource is None:
        household = await db.scalar(query.with_for_update())
    else:
        key = func.hashtextextended(f"{household_id}:{resource}", 0)
        household = await db.scalar(
            query.add_columns(func.pg_advisory_xact_lock(key)).with_for_update(read=True)
        )
    if household is None:
        raise NotFoundException()
    return household


def preferences_resource(user_id: UUID) -> str:
    """Notification preference writes and reminder bookings serialize on this."""
    return f"preferences:{user_id}"


async def lock_member_household(
    db: AsyncSession,
    household_id: UUID,
    user_id: UUID,
    *,
    resource: str | None = None,
    owner_required: bool = False,
) -> tuple[Household, Membership]:
    """Membership can change while a request waits behind another household write."""
    household = await lock_household(db, household_id, resource=resource)
    member = await db.get(
        Membership, {"user_id": user_id, "household_id": household_id}, populate_existing=True
    )
    return household, checked_actor(member, owner_required=owner_required)


def checked_actor(member: Membership | None, *, owner_required: bool = False) -> Membership:
    if member is None:
        raise NotFoundException()
    if owner_required and member.role != "owner":
        raise PermissionDeniedException("Only an owner can do this")
    return member


@dataclass(frozen=True)
class _Roster:
    actor: Membership
    target: Membership
    last_owner: bool
    last_member: bool


async def _locked_roster(
    db: AsyncSession, household_id: UUID, actor_id: UUID, user_id: UUID, *, owner_required: bool
) -> _Roster:
    await lock_household(db, household_id)
    rows = await db.scalars(
        select(Membership)
        .where(Membership.household_id == household_id)
        .execution_options(populate_existing=True)
    )
    members = {m.user_id: m for m in rows}
    actor = checked_actor(members.get(actor_id), owner_required=owner_required)
    target = members.get(user_id)
    if target is None:
        raise NotFoundException()
    owners = {m.user_id for m in members.values() if m.role == "owner"}
    return _Roster(actor, target, last_owner=owners == {user_id}, last_member=len(members) == 1)


async def change_member_role(
    db: AsyncSession, household_id: UUID, actor_id: UUID, user_id: UUID, role: Role
) -> Role:
    roster = await _locked_roster(db, household_id, actor_id, user_id, owner_required=True)
    if role == "member" and roster.last_owner:
        raise ClientException("last_owner", status_code=409)
    roster.target.role = role
    await db.flush()
    return roster.actor.role


async def remove_membership(
    db: AsyncSession, household_id: UUID, actor_id: UUID, user_id: UUID
) -> None:
    roster = await _locked_roster(
        db, household_id, actor_id, user_id, owner_required=user_id != actor_id
    )
    if roster.last_owner and not roster.last_member:
        raise ClientException("last_owner", status_code=409)
    # Serialize removals of this user from different households as well.
    user = await db.get_one(User, user_id, with_for_update=True, populate_existing=True)
    others = list(
        await db.scalars(
            select(Membership.household_id)
            .where(Membership.user_id == user_id, Membership.household_id != household_id)
            .order_by(Membership.joined_at)
        )
    )
    if not others:
        if user_id == actor_id:
            raise ClientException("only_household", status_code=409)
        personal = await create_household(
            db,
            name="Home" if user.locale == "en" else "Zuhause",
            locale=user.locale,
            owner_id=user.id,
        )
        others.append(personal)
    if user.main_household_id == household_id:
        user.main_household_id = others[0]
    await db.delete(roster.target)
    await db.flush()
    await purge_confirmations(db, household_id)
    if roster.last_member:
        await db.execute(delete(Household).where(Household.id == household_id))


@dataclass(frozen=True)
class _AccountDeletionPlan:
    delete_households: list[UUID]
    promote_owners: list[tuple[UUID, UUID]]
    keep_households: list[UUID]


def _plan_account_deletion(
    user_id: UUID, memberships_by_household: dict[UUID, list[Membership]]
) -> _AccountDeletionPlan:
    delete_households: list[UUID] = []
    promote_owners: list[tuple[UUID, UUID]] = []
    keep_households: list[UUID] = []
    for household_id, members in memberships_by_household.items():
        if len(members) == 1:
            delete_households.append(household_id)
        else:
            keep_households.append(household_id)
            if {m.user_id for m in members if m.role == "owner"} == {user_id}:
                remaining = [m for m in members if m.user_id != user_id]
                next_owner = min(remaining, key=lambda m: (m.joined_at, m.user_id))
                promote_owners.append((household_id, next_owner.user_id))
    return _AccountDeletionPlan(
        delete_households=delete_households,
        promote_owners=promote_owners,
        keep_households=keep_households,
    )


async def delete_user(db: AsyncSession, user_id: UUID) -> None:
    household_ids = list(
        await db.scalars(
            select(Membership.household_id)
            .where(Membership.user_id == user_id)
            .order_by(Membership.household_id)
        )
    )
    locked_ids: set[UUID] = set()
    if household_ids:
        locked_ids = set(
            await db.scalars(
                select(Household.id)
                .where(Household.id.in_(household_ids))
                .order_by(Household.id)
                .with_for_update()
            )
        )
    user = await db.get(User, user_id, with_for_update=True, populate_existing=True)
    if user is None:
        raise NotFoundException()
    current_ids = list(
        await db.scalars(
            select(Membership.household_id)
            .where(Membership.user_id == user_id)
            .order_by(Membership.household_id)
            .execution_options(populate_existing=True)
        )
    )
    if not set(current_ids).issubset(locked_ids):
        raise ClientException("concurrent_change", status_code=409)
    memberships_by_household: dict[UUID, list[Membership]] = {hid: [] for hid in current_ids}
    if current_ids:
        rows = await db.scalars(
            select(Membership)
            .where(Membership.household_id.in_(current_ids))
            .execution_options(populate_existing=True)
        )
        for member in rows:
            memberships_by_household[member.household_id].append(member)
    plan = _plan_account_deletion(user_id, memberships_by_household)
    for household_id, next_owner_id in plan.promote_owners:
        await db.execute(
            update(Membership)
            .where(Membership.household_id == household_id, Membership.user_id == next_owner_id)
            .values(role="owner")
        )
    await db.execute(delete(User).where(User.id == user_id))
    if plan.delete_households:
        await db.execute(delete(Household).where(Household.id.in_(plan.delete_households)))
    for household_id in plan.keep_households:
        await purge_confirmations(db, household_id)
    await db.flush()
