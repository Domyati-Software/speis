from datetime import date, datetime, time
from typing import Annotated, Any
from uuid import UUID
from zoneinfo import ZoneInfo

from litestar import Controller, Request, Response, delete, get, patch, post, put
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException, PermissionDeniedException
from litestar.params import FromPath, JSONBody
from msgspec import UNSET, Meta, Struct, UnsetType
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.config import Settings
from speis.db.models import (
    EventRow,
    Household,
    Invite,
    Location,
    LotRow,
    Membership,
    ShoppingEntryRow,
    User,
)
from speis.domain import HomeIcon, Locale, LocationKind, Role
from speis.foods.catalog import Names
from speis.households.guards import require_owner
from speis.households.invites import hash_code, invite_window, new_code, normalize_code
from speis.households.service import (
    DEFAULT_LOCATIONS,
    create_household,
    find_membership,
    lock_household,
    pick_unused_home_icon,
)

HouseholdName = Annotated[str, Meta(min_length=1, max_length=60)]


def _name(value: str) -> str:
    name = value.strip()
    if not name or "\x00" in name:
        raise ClientException("invalid_name")
    return name


class HouseholdSummary(Struct):
    id: UUID
    name: str
    icon: HomeIcon
    role: Role
    notify_expiry: bool
    notify_trips: bool
    member_count: int
    can_personalize: bool


ClockTime = Annotated[
    str, Meta(min_length=5, max_length=5, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
]
DigestTimes = Annotated[
    list[ClockTime],
    Meta(
        min_length=1,
        description="Daily reminder times in local household time (HH:MM).",
        examples=[["08:00", "17:00"]],
    ),
]


class Me(Struct):
    id: UUID
    email: str
    display_name: str
    avatar_url: str | None
    locale: Locale
    main_household_id: UUID
    households: list[HouseholdSummary]
    onboarded: bool
    digest_times: DigestTimes


class MeUpdate(Struct):
    """Setting `onboarded` to true completes setup. False is ignored.

    Only the first completion can personalize the original owner's untouched household.
    When switching main households at setup, discard_starter_id requests removal of an
    unused starter if the caller still owns it alone.
    """

    locale: Locale | None = None
    main_household_id: UUID | None = None
    digest_times: DigestTimes | None = None
    onboarded: bool | None = None
    starter_household_name: HouseholdName | None = None
    starter_household_icon: HomeIcon | None = None
    discard_starter_id: UUID | None = None


class LocationOut(Struct):
    id: UUID
    name: str
    kind: LocationKind
    sort_order: int
    default_names: Names | None = None


class Member(Struct):
    user_id: UUID
    display_name: str
    avatar_url: str | None
    role: Role
    joined_at: datetime


class HouseholdDetail(Struct):
    id: UUID
    name: str
    timezone: str
    role: Role
    locations: list[LocationOut]
    members: list[Member]
    # When a member's mail first reached the receipt address. Null until then.
    receipt_mail_at: datetime | None
    needs_invite: bool


class NewHousehold(Struct):
    name: HouseholdName
    icon: HomeIcon | None = None


class HouseholdUpdate(Struct):
    name: HouseholdName


LocationName = Annotated[str, Meta(min_length=1, max_length=40)]


class NewLocation(Struct):
    name: LocationName
    kind: LocationKind


class LocationUpdate(Struct):
    name: LocationName | None = None
    kind: LocationKind | None = None


class LocationOrder(Struct):
    location_ids: list[UUID]


class MembershipUpdate(Struct):
    """The caller's own settings for this household."""

    notify_trips: bool | UnsetType = UNSET
    notify_expiry: bool | UnsetType = UNSET
    icon: HomeIcon | UnsetType = UNSET


class MemberUpdate(Struct):
    role: Role


class InviteOut(Struct):
    code: str
    url: str
    expires_at: datetime
    last_day: date


class InvitePreview(Struct):
    household_id: UUID
    household_name: str
    invited_by: str
    expires_at: datetime
    already_member: bool


async def household_summaries(db: AsyncSession, user_id: UUID) -> list[HouseholdSummary]:
    member_count = (
        select(func.count())
        .where(Membership.household_id == Household.id)
        .correlate(Household)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(
            Household.id,
            Household.name,
            Membership.icon,
            Membership.role,
            Membership.expiry_reminders_enabled(),
            Membership.notify_trips,
            member_count,
            Membership.can_personalize(),
        )
        .join(Membership, Membership.household_id == Household.id)
        .join(User, User.id == Membership.user_id)
        .where(Membership.user_id == user_id)
        .order_by(Membership.joined_at, Household.name)
    )
    return [HouseholdSummary(*row) for row in rows]


async def build_me(db: AsyncSession, user: User) -> Me:
    return Me(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        avatar_url=user.avatar_url,
        locale=user.locale,
        main_household_id=user.main_household_id,
        households=await household_summaries(db, user.id),
        onboarded=user.onboarded_at is not None,
        digest_times=[value.strftime("%H:%M") for value in user.digest_times],
    )


async def household_detail(db: AsyncSession, household_id: UUID, role: Role) -> HouseholdDetail:
    household = await db.get_one(Household, household_id)
    locations = await db.scalars(
        select(Location).where(Location.household_id == household_id).order_by(Location.sort_order)
    )
    members = await db.execute(
        select(User.id, User.display_name, User.avatar_url, Membership.role, Membership.joined_at)
        .join(Membership, Membership.user_id == User.id)
        .where(Membership.household_id == household_id)
        .order_by(Membership.joined_at)
    )
    people = [Member(*row) for row in members]
    needs_invite = False
    if role == "owner" and len(people) == 1:
        pending = select(Invite.code_hash).where(
            Invite.household_id == household_id,
            Invite.created_by == people[0].user_id,
            Invite.expires_at > datetime.now().astimezone(),
        )
        needs_invite = not await db.scalar(select(pending.exists()))
    return HouseholdDetail(
        id=household.id,
        name=household.name,
        timezone=household.timezone,
        role=role,
        locations=[
            LocationOut(
                loc.id,
                loc.name,
                loc.kind,
                loc.sort_order,
                DEFAULT_LOCATIONS.get(loc.kind) if loc.uses_default_name else None,
            )
            for loc in locations
        ],
        members=people,
        needs_invite=needs_invite,
        receipt_mail_at=household.receipt_mail_at,
    )


@get("/me")
async def me(request: Request[User, Any, State], db_session: NamedDependency[AsyncSession]) -> Me:
    return await build_me(db_session, request.user)


async def _discard_unused_starter(db: AsyncSession, owner: Membership) -> None:
    starter = owner.household_id
    locations = await db.scalars(
        select(Location).where(Location.household_id == starter).order_by(Location.sort_order)
    )
    if [(loc.kind, loc.uses_default_name) for loc in locations] != [
        (kind, True) for kind in DEFAULT_LOCATIONS
    ]:
        return
    other_members = select(Membership).where(
        Membership.household_id == starter, Membership.user_id != owner.user_id
    )
    await db.execute(
        sql_delete(Household).where(
            Household.id == starter,
            ~other_members.exists(),
            ~select(LotRow).where(LotRow.household_id == starter).exists(),
            ~select(ShoppingEntryRow).where(ShoppingEntryRow.household_id == starter).exists(),
            ~select(EventRow).where(EventRow.household_id == starter).exists(),
        )
    )


@put("/me")
async def update_me(
    data: JSONBody[MeUpdate],
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
) -> Me:
    user = request.user
    starter = None
    if data.main_household_id is not None:
        if (
            data.onboarded
            and data.discard_starter_id == user.main_household_id
            and data.main_household_id != user.main_household_id
        ):
            # Lock in the same order even when two people join each other's households.
            homes = await db_session.scalars(
                select(Household)
                .where(Household.id.in_([user.main_household_id, data.main_household_id]))
                .order_by(Household.id)
                .with_for_update()
            )
            starter = next((h for h in homes if h.id == user.main_household_id), None)
        else:
            await lock_household(db_session, data.main_household_id, resource=f"main:{user.id}")
        if await find_membership(db_session, user.id, data.main_household_id) is None:
            raise NotFoundException()
    elif data.onboarded and data.starter_household_name is not None:
        starter = await lock_household(db_session, user.main_household_id)
    if data.onboarded:
        # Match the household-then-user lock order used when removing a member.
        await db_session.refresh(user, with_for_update=True)
        if starter is not None:
            owner = await db_session.scalar(
                select(Membership)
                .join(User, User.id == Membership.user_id)
                .where(
                    Membership.user_id == user.id,
                    Membership.household_id == starter.id,
                    Membership.can_personalize(),
                )
            )
            if owner is not None and data.main_household_id is not None:
                await _discard_unused_starter(db_session, owner)
            elif owner is not None and data.starter_household_name is not None:
                starter.name = _name(data.starter_household_name)
                owner.has_starter_name = False
        if data.starter_household_icon is not None and data.main_household_id is None:
            await db_session.execute(
                update(Membership)
                .where(
                    Membership.user_id == user.id,
                    Membership.household_id == user.main_household_id,
                )
                .values(icon=data.starter_household_icon)
            )
        if user.onboarded_at is None:
            user.onboarded_at = datetime.now().astimezone()
    if data.main_household_id is not None:
        user.main_household_id = data.main_household_id
    if data.locale is not None:
        user.locale = data.locale
    if data.digest_times is not None:
        user.digest_times = sorted({time.fromisoformat(value) for value in data.digest_times})
    await db_session.flush()
    return await build_me(db_session, user)


@post("/households")
async def new_household(
    data: JSONBody[NewHousehold],
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
) -> HouseholdDetail:
    household_id = await create_household(
        db_session,
        name=_name(data.name),
        locale=request.user.locale,
        owner_id=request.user.id,
        icon=data.icon,
    )
    return await household_detail(db_session, household_id, "owner")


async def _open_invite(db: AsyncSession, code: str, now: datetime) -> Invite:
    normalized = normalize_code(code)
    if normalized is None:
        raise NotFoundException()
    # An invite lasts only while its maker is an owner, so a removed or demoted owner cannot
    # rejoin with a code they kept.
    statement = (
        select(Invite)
        .join(
            Membership,
            (Membership.household_id == Invite.household_id)
            & (Membership.user_id == Invite.created_by),
        )
        .where(Invite.code_hash == hash_code(normalized), Membership.role == "owner")
    )
    invite = await db.scalar(statement)
    if invite is None or invite.expires_at <= now:
        raise NotFoundException()
    return invite


@get("/invites/{code:str}")
async def invite_preview(
    code: FromPath[str],
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
) -> InvitePreview:
    invite = await _open_invite(db_session, code, datetime.now().astimezone())
    household = await db_session.get_one(Household, invite.household_id)
    inviter = await db_session.get_one(User, invite.created_by)
    membership = await find_membership(db_session, request.user.id, invite.household_id)
    return InvitePreview(
        household_id=household.id,
        household_name=household.name,
        invited_by=inviter.display_name,
        expires_at=invite.expires_at,
        already_member=membership is not None,
    )


@post("/invites/{code:str}/accept")
async def accept_invite(
    code: FromPath[str],
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
) -> HouseholdSummary:
    invite = await _open_invite(db_session, code, datetime.now().astimezone())
    user = request.user
    # Many people join through one link at once, so lock only this user's membership: a double
    # tap cannot add it twice, and removing members or deleting the household waits.
    await lock_household(db_session, invite.household_id, resource=f"member:{user.id}")
    if await find_membership(db_session, user.id, invite.household_id) is None:
        db_session.add(
            Membership(
                user_id=user.id,
                household_id=invite.household_id,
                role="member",
                icon=await pick_unused_home_icon(db_session, user.id),
            )
        )
        await db_session.flush()
    summaries = await household_summaries(db_session, user.id)
    return next(s for s in summaries if s.id == invite.household_id)


async def _household_location(db: AsyncSession, household_id: UUID, location_id: UUID) -> Location:
    location = await db.scalar(
        select(Location).where(Location.id == location_id, Location.household_id == household_id)
    )
    if location is None:
        raise NotFoundException()
    return location


async def _members_for_update(
    db: AsyncSession, household_id: UUID, actor_id: UUID, *, owner_required: bool
) -> list[Membership]:
    await lock_household(db, household_id)
    members = list(
        await db.scalars(
            select(Membership)
            .where(Membership.household_id == household_id)
            .execution_options(populate_existing=True)
        )
    )
    # Another owner may have changed the caller's role while this request waited.
    actor = next((m for m in members if m.user_id == actor_id), None)
    if actor is None:
        raise NotFoundException()
    if owner_required and actor.role != "owner":
        raise PermissionDeniedException("Only an owner can do this")
    return members


class HouseholdController(Controller):
    path = ""

    @get("")
    async def show(
        self,
        household_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        return await household_detail(db_session, household_id, membership.role)

    @patch("", guards=[require_owner])
    async def rename(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[HouseholdUpdate],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        members = await _members_for_update(
            db_session, household_id, membership.user_id, owner_required=True
        )
        for member in members:
            member.has_starter_name = False
        await db_session.execute(
            update(Household).where(Household.id == household_id).values(name=_name(data.name))
        )
        return await household_detail(db_session, household_id, membership.role)

    @patch("/membership")
    async def update_membership(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[MembershipUpdate],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Me:
        user = request.user
        if data.notify_trips is UNSET and data.notify_expiry is UNSET and data.icon is UNSET:
            return await build_me(db_session, user)
        statement = update(Membership).where(
            Membership.user_id == user.id,
            Membership.household_id == household_id,
        )
        if data.notify_trips is not UNSET:
            statement = statement.values(notify_trips=data.notify_trips)
        if data.notify_expiry is not UNSET:
            # Choosing the default clears the override, so it follows future moves.
            statement = statement.where(User.id == Membership.user_id).values(
                notify_expiry=func.nullif(data.notify_expiry, Membership.is_main())
            )
        if data.icon is not UNSET:
            statement = statement.values(icon=data.icon)
        if await db_session.scalar(statement.returning(Membership.household_id)) is None:
            raise NotFoundException()
        return await build_me(db_session, user)

    @post("/invites", guards=[require_owner])
    async def invite(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> InviteOut:
        code = new_code()
        household = await db_session.get_one(Household, household_id)
        window = invite_window(datetime.now().astimezone(), ZoneInfo(household.timezone))
        db_session.add(
            Invite(
                code_hash=hash_code(normalize_code(code) or ""),
                household_id=household_id,
                created_by=request.user.id,
                expires_at=window.expires_at,
            )
        )
        return InviteOut(
            code=code,
            url=f"{settings.public_url}/invite/{code}",
            expires_at=window.expires_at,
            last_day=window.last_day,
        )

    @post("/locations")
    async def add_location(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[NewLocation],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        await lock_household(db_session, household_id)
        last = await db_session.scalar(
            select(func.max(Location.sort_order)).where(Location.household_id == household_id)
        )
        db_session.add(
            Location(
                household_id=household_id,
                name=_name(data.name),
                kind=data.kind,
                sort_order=(last if last is not None else -1) + 1,
            )
        )
        await db_session.flush()
        return await household_detail(db_session, household_id, membership.role)

    @patch("/locations/{location_id:uuid}")
    async def update_location(
        self,
        household_id: FromPath[UUID],
        location_id: FromPath[UUID],
        data: JSONBody[LocationUpdate],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        await lock_household(db_session, household_id)
        location = await _household_location(db_session, household_id, location_id)
        if data.name is not None:
            location.name = _name(data.name)
            location.uses_default_name = False
        elif data.kind is not None and location.uses_default_name:
            old = DEFAULT_LOCATIONS.get(location.kind)
            new = DEFAULT_LOCATIONS.get(data.kind)
            if old is None or new is None:
                location.uses_default_name = False
            else:
                location.name = new.de if location.name == old.de else new.en
        if data.kind is not None:
            location.kind = data.kind
        await db_session.flush()
        return await household_detail(db_session, household_id, membership.role)

    @put("/locations/order")
    async def order_locations(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[LocationOrder],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        await lock_household(db_session, household_id)
        locations = {
            loc.id: loc
            for loc in await db_session.scalars(
                select(Location).where(Location.household_id == household_id)
            )
        }
        if sorted(data.location_ids) != sorted(locations):
            raise ClientException("location_order_mismatch")
        for index, location_id in enumerate(data.location_ids):
            locations[location_id].sort_order = index
        await db_session.flush()
        return await household_detail(db_session, household_id, membership.role)

    @delete("/locations/{location_id:uuid}", status_code=200)
    async def delete_location(
        self,
        household_id: FromPath[UUID],
        location_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        await lock_household(db_session, household_id)
        location = await _household_location(db_session, household_id, location_id)
        if await db_session.scalar(select(LotRow.id).where(LotRow.location_id == location_id)):
            raise ClientException("location_not_empty", status_code=409)
        count = await db_session.scalar(
            select(func.count()).where(Location.household_id == household_id)
        )
        if count == 1:
            raise ClientException("last_location", status_code=409)
        await db_session.delete(location)
        await db_session.flush()
        return await household_detail(db_session, household_id, membership.role)

    @patch("/members/{user_id:uuid}", guards=[require_owner])
    async def update_member(
        self,
        household_id: FromPath[UUID],
        user_id: FromPath[UUID],
        data: JSONBody[MemberUpdate],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        members = await _members_for_update(
            db_session, household_id, membership.user_id, owner_required=True
        )
        target = next((m for m in members if m.user_id == user_id), None)
        if target is None:
            raise NotFoundException()
        owners = [m for m in members if m.role == "owner"]
        if data.role == "member" and owners == [target]:
            raise ClientException("last_owner", status_code=409)
        target.role = data.role
        await db_session.flush()
        role = target.role if user_id == membership.user_id else membership.role
        return await household_detail(db_session, household_id, role)

    @delete("/members/{user_id:uuid}", status_code=204)
    async def remove_member(
        self,
        household_id: FromPath[UUID],
        user_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[None]:
        members = await _members_for_update(
            db_session,
            household_id,
            membership.user_id,
            owner_required=user_id != membership.user_id,
        )
        target = next((m for m in members if m.user_id == user_id), None)
        if target is None:
            raise NotFoundException()
        owners = [m for m in members if m.role == "owner"]
        if owners == [target] and len(members) > 1:
            raise ClientException("last_owner", status_code=409)
        # Removals from different households also share the same main-household choice.
        await db_session.scalar(select(User.id).where(User.id == user_id).with_for_update())
        others = list(
            await db_session.scalars(
                select(Membership.household_id)
                .where(Membership.user_id == user_id, Membership.household_id != household_id)
                .order_by(Membership.joined_at)
            )
        )
        if not others:
            raise ClientException("only_household", status_code=409)
        await db_session.execute(
            update(User)
            .where(User.id == user_id, User.main_household_id == household_id)
            .values(main_household_id=others[0])
        )
        await db_session.delete(target)
        if len(members) == 1:
            await db_session.execute(sql_delete(Household).where(Household.id == household_id))
        return Response(None, status_code=204)
