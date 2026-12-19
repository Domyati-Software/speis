from dataclasses import dataclass
from uuid import UUID, uuid4

from litestar.exceptions import ClientException, NotFoundException, PermissionDeniedException
from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Household, Location, Membership, User
from speis.domain import DEFAULT_HOME_ICON, HOME_ICONS, HomeIcon, Locale, LocationKind, Role
from speis.foods.catalog import Names
from speis.receipts.authorizations import purge_confirmations

DEFAULT_LOCATIONS: dict[LocationKind, Names] = {
    "fridge": Names(de="Kühlschrank", en="Fridge"),
    "freezer": Names(de="Gefrierfach", en="Freezer"),
    "pantry": Names(de="Vorratskammer", en="Pantry"),
}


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
