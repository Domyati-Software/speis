from datetime import date, datetime, time, timedelta
from typing import Annotated, Any
from uuid import UUID
from zoneinfo import ZoneInfo

from litestar import Controller, Request, Response, delete, get, patch, post, put
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody, SkipValidation
from msgspec import UNSET, Meta, Struct, UnsetType, to_builtins
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics
from speis.auth.sessions import clear_session_cookie
from speis.config import Settings
from speis.db.models import (
    ClosedPrompt,
    EventRow,
    Household,
    Invite,
    Location,
    LotRow,
    Membership,
    PushSubscription,
    ShoppingEntryRow,
    User,
)
from speis.domain import HomeIcon, Locale, LocationKind, LocationName, Prompt, Role
from speis.foods.catalog import Names
from speis.households.first_check import cancel_on_mute
from speis.households.guards import require_owner
from speis.households.invites import hash_code, invite_window, new_code, normalize_code
from speis.households.service import (
    DEFAULT_LOCATIONS,
    LocationOperationError,
    change_member_role,
    create_household,
    create_household_location,
    delete_household_location,
    delete_user,
    find_membership,
    lock_household,
    lock_member_household,
    pick_unused_home_icon,
    preferences_resource,
    remove_membership,
    reorder_household_locations,
    update_household_location,
)
from speis.notifications.digest import MAX_WARNING_DAY, MIN_WARNING_DAY
from speis.notifications.nudges import is_paused

# "Pause 2 weeks" keeps reminders off for today and this long after it.
PAUSE = timedelta(days=13)
HouseholdName = Annotated[str, Meta(min_length=1, max_length=60)]
CheckEveryDays = Annotated[int, Meta(ge=1, le=60)]
CheckReminderDelayMinutes = Annotated[int, Meta(ge=15, le=1440)]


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
    expiry_warning_days: list[int]
    notify_check: bool
    check_every_days: int
    combine_check_with_expiry: bool
    notify_freezer: bool
    freezer_after_months: int
    freezer_every_days: int
    notify_trips: bool
    notify_receipts: bool
    receipt_push_silent: bool
    member_count: int
    owner_count: int
    can_personalize: bool
    check_remind_at: datetime | None
    """When the fridge check reminder they asked for goes out, if one is set."""
    show_after_shop: bool
    """Whether to show the after-your-shop card once a receipt is added."""
    check_reminder_delay_minutes: CheckReminderDelayMinutes
    """Default quick-preset delay (in minutes) for one-shot fridge check reminders."""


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
    push_devices: int
    """The browsers that receive this account's pushes."""
    closed_prompts: list[Prompt]
    """The offers they closed, on any device."""
    reminders_paused_until: date | None
    """The last day without reminders, check or trip pushes, while paused."""


class MeUpdate(Struct):
    """Setting `onboarded` to true completes setup. False is ignored. A closed prompt stays closed.

    Only the first completion can personalize the original owner's untouched household.
    When switching main households at setup, discard_starter_id requests removal of an
    unused starter if the caller still owns it alone.
    """

    locale: Locale | None = None
    main_household_id: UUID | None = None
    digest_times: DigestTimes | None = None
    onboarded: bool | None = None
    close_prompt: Prompt | None = None
    pause_reminders: bool | None = None
    """True pauses reminders for two weeks from today in the main household, false resumes."""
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
    auto_add_ebons: bool
    needs_invite: bool


class NewHousehold(Struct):
    name: HouseholdName
    icon: HomeIcon | None = None


class AutoAddSetting(Struct):
    auto_add_ebons: bool


class HouseholdUpdate(Struct):
    name: HouseholdName


class NewLocation(Struct):
    name: LocationName
    kind: LocationKind


class LocationUpdate(Struct):
    name: LocationName | None = None
    kind: LocationKind | None = None


class LocationOrder(Struct):
    location_ids: list[UUID]


FreezerAfterMonths = Annotated[int, Meta(ge=1, le=24)]
FreezerEveryDays = Annotated[int, Meta(ge=1, le=365)]
WarningDay = Annotated[int, Meta(ge=MIN_WARNING_DAY, le=MAX_WARNING_DAY)]
ExpiryWarningDays = Annotated[
    list[WarningDay],
    Meta(
        min_length=1,
        description=(
            "Days relative to expiry date when reminders fire"
            " (-1 = day after, 0 = on date, 1..30 = days before)."
        ),
        examples=[[2, 0, -1]],
    ),
]


class MembershipUpdate(Struct):
    """The caller's own settings for this household."""

    notify_trips: bool | UnsetType = UNSET
    notify_expiry: bool | UnsetType = UNSET
    expiry_warning_days: ExpiryWarningDays | UnsetType = UNSET
    notify_check: bool | UnsetType = UNSET
    check_every_days: CheckEveryDays | UnsetType = UNSET
    combine_check_with_expiry: bool | UnsetType = UNSET
    notify_freezer: bool | UnsetType = UNSET
    freezer_after_months: FreezerAfterMonths | UnsetType = UNSET
    freezer_every_days: FreezerEveryDays | UnsetType = UNSET
    notify_receipts: bool | UnsetType = UNSET
    receipt_push_silent: bool | UnsetType = UNSET
    show_after_shop: bool | UnsetType = UNSET
    check_reminder_delay_minutes: CheckReminderDelayMinutes | UnsetType = UNSET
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
    owner_count = (
        select(func.count())
        .where(Membership.household_id == Household.id, Membership.role == "owner")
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
            Membership.expiry_warning_days,
            Membership.notify_check,
            Membership.check_every_days,
            Membership.combine_check_with_expiry,
            Membership.notify_freezer,
            Membership.freezer_after_months,
            Membership.freezer_every_days,
            Membership.notify_trips,
            Membership.notify_receipts,
            Membership.receipt_push_silent,
            member_count,
            owner_count,
            Membership.can_personalize(),
            Membership.check_remind_at,
            Membership.show_after_shop,
            Membership.check_reminder_delay_minutes,
        )
        .join(Membership, Membership.household_id == Household.id)
        .join(User, User.id == Membership.user_id)
        .where(Membership.user_id == user_id)
        .order_by(Membership.joined_at, Household.name)
    )
    return [HouseholdSummary(*row) for row in rows]


async def _main_today(db: AsyncSession, user: User) -> date:
    """The day it is in the person's main household, which counts the days of a pause."""
    timezone = await db.scalar(
        select(Household.timezone).where(Household.id == user.main_household_id)
    )
    return datetime.now(ZoneInfo(timezone or "Europe/Berlin")).date()


async def build_me(db: AsyncSession, user: User) -> Me:
    paused_until, today = user.reminders_paused_until, await _main_today(db, user)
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
        push_devices=await db.scalar(
            select(func.count())
            .select_from(PushSubscription)
            .where(PushSubscription.user_id == user.id)
        )
        or 0,
        closed_prompts=list(
            await db.scalars(
                select(ClosedPrompt.prompt)
                .where(ClosedPrompt.user_id == user.id)
                .order_by(ClosedPrompt.prompt)
            )
        ),
        reminders_paused_until=paused_until if is_paused(paused_until, today) else None,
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
        auto_add_ebons=household.auto_add_ebons,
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
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> Me:
    user = request.user
    just_onboarded = False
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
            if await find_membership(db_session, user.id, data.main_household_id) is None:
                raise NotFoundException()
        else:
            await lock_member_household(
                db_session, data.main_household_id, user.id, resource=f"main:{user.id}"
            )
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
            just_onboarded = True
    if data.main_household_id is not None:
        user.main_household_id = data.main_household_id
    if data.locale is not None:
        user.locale = data.locale
    if data.close_prompt is not None:
        await db_session.execute(
            insert(ClosedPrompt)
            .values(user_id=user.id, prompt=data.close_prompt)
            .on_conflict_do_nothing()
        )
    if data.digest_times is not None:
        user.digest_times = sorted({time.fromisoformat(value) for value in data.digest_times})
    if data.pause_reminders is not None:
        user.reminders_paused_until = (
            await _main_today(db_session, user) + PAUSE if data.pause_reminders else None
        )
    await db_session.flush()
    if just_onboarded:
        analytics.capture(
            str(user.id),
            "onboarding_completed",
            {"household_id": str(user.main_household_id)},
        )
    return await build_me(db_session, user)


@delete("/me", status_code=204)
async def delete_me(
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> Response[None]:
    user_id = str(request.user.id)
    await delete_user(db_session, request.user.id)
    analytics.capture(user_id, "account_deleted", {"$unset": ["email"]})
    return Response(None, status_code=204, cookies=[clear_session_cookie(request)])


@post("/households")
async def new_household(
    data: JSONBody[NewHousehold],
    request: Request[User, Any, State],
    db_session: NamedDependency[AsyncSession],
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> HouseholdDetail:
    household_id = await create_household(
        db_session,
        name=_name(data.name),
        locale=request.user.locale,
        owner_id=request.user.id,
        icon=data.icon,
    )
    analytics.capture(
        str(request.user.id), "household_created", {"household_id": str(household_id)}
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
    analytics: NamedDependency[SkipValidation[Analytics]],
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
        analytics.capture(
            str(user.id), "invite_accepted", {"household_id": str(invite.household_id)}
        )
    summaries = await household_summaries(db_session, user.id)
    return next(s for s in summaries if s.id == invite.household_id)


def _raise_location_http_error(err: LocationOperationError) -> None:
    if err.status_code == 404:
        raise NotFoundException() from err
    raise ClientException(err.code, status_code=err.status_code) from err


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
        household, actor = await lock_member_household(
            db_session, household_id, membership.user_id, owner_required=True
        )
        await db_session.execute(
            update(Membership)
            .where(Membership.household_id == household_id)
            .values(has_starter_name=False)
        )
        household.name = _name(data.name)
        await db_session.flush()
        return await household_detail(db_session, household_id, actor.role)

    @patch("/auto-add-ebons")
    async def auto_add(
        self,
        membership: NamedDependency[Membership],
        data: JSONBody[AutoAddSetting],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        household, actor = await lock_member_household(
            db_session, membership.household_id, membership.user_id
        )
        household.auto_add_ebons = data.auto_add_ebons
        await db_session.flush()
        return await household_detail(db_session, household.id, actor.role)

    @patch("/membership")
    async def update_membership(
        self,
        membership: NamedDependency[Membership],
        data: JSONBody[MembershipUpdate],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Me:
        user = request.user
        await lock_member_household(
            db_session,
            membership.household_id,
            membership.user_id,
            resource=preferences_resource(membership.user_id),
        )
        values: dict[str, Any] = to_builtins(data)
        if not values:
            return await build_me(db_session, user)
        statement = update(Membership).where(
            Membership.user_id == user.id,
            Membership.household_id == membership.household_id,
        )
        if values.get("notify_expiry") is False or values.get("notify_check") is False:
            await cancel_on_mute(
                db_session, user.id, membership.household_id, datetime.now().astimezone()
            )
        if "expiry_warning_days" in values:
            values["expiry_warning_days"] = sorted(set(values["expiry_warning_days"]), reverse=True)
        if "notify_expiry" in values:
            # Choosing the default clears the override, so it follows future moves.
            statement = statement.where(User.id == Membership.user_id)
            values["notify_expiry"] = func.nullif(values["notify_expiry"], Membership.is_main())
        statement = statement.values(**values)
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
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> InviteOut:
        await lock_member_household(db_session, household_id, request.user.id, owner_required=True)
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
        analytics.capture(
            str(request.user.id),
            "invite_created",
            {"household_id": str(household_id)},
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
        _, actor = await lock_member_household(db_session, household_id, membership.user_id)
        await create_household_location(
            db_session, household_id, name=_name(data.name), kind=data.kind
        )
        return await household_detail(db_session, household_id, actor.role)

    @patch("/locations/{location_id:uuid}")
    async def update_location(
        self,
        household_id: FromPath[UUID],
        location_id: FromPath[UUID],
        data: JSONBody[LocationUpdate],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        _, actor = await lock_member_household(db_session, household_id, membership.user_id)
        try:
            await update_household_location(
                db_session,
                household_id,
                location_id,
                name=_name(data.name) if data.name is not None else None,
                kind=data.kind,
            )
        except LocationOperationError as err:
            _raise_location_http_error(err)
        return await household_detail(db_session, household_id, actor.role)

    @put("/locations/order")
    async def order_locations(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[LocationOrder],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        _, actor = await lock_member_household(db_session, household_id, membership.user_id)
        try:
            await reorder_household_locations(db_session, household_id, data.location_ids)
        except LocationOperationError as err:
            _raise_location_http_error(err)
        return await household_detail(db_session, household_id, actor.role)

    @delete("/locations/{location_id:uuid}", status_code=200)
    async def delete_location(
        self,
        household_id: FromPath[UUID],
        location_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        _, actor = await lock_member_household(db_session, household_id, membership.user_id)
        try:
            await delete_household_location(db_session, household_id, location_id)
        except LocationOperationError as err:
            _raise_location_http_error(err)
        return await household_detail(db_session, household_id, actor.role)

    @patch("/members/{user_id:uuid}", guards=[require_owner])
    async def update_member(
        self,
        household_id: FromPath[UUID],
        user_id: FromPath[UUID],
        data: JSONBody[MemberUpdate],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> HouseholdDetail:
        role = await change_member_role(
            db_session, household_id, membership.user_id, user_id, data.role
        )
        return await household_detail(db_session, household_id, role)

    @delete("/members/{user_id:uuid}", status_code=204)
    async def remove_member(
        self,
        household_id: FromPath[UUID],
        user_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[None]:
        await remove_membership(db_session, household_id, membership.user_id, user_id)
        return Response(None, status_code=204)
