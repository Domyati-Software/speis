"""Connections of external assistants to a member's households, and their bearer tokens."""

import secrets
from collections import defaultdict
from collections.abc import Collection, Sequence
from contextlib import suppress
from datetime import datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

from litestar import Controller, Request, delete, get, post, put
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import (
    ClientException,
    NotFoundException,
    PermissionDeniedException,
)
from litestar.params import FromPath, JSONBody
from msgspec import Meta, Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.sessions import hash_token
from speis.config import Settings
from speis.db.models import Household, McpToken, McpTokenHousehold, Membership, User
from speis.households.service import lock_member_household
from speis.mcp.households import McpPrincipal, connected_households

TOKEN_PREFIX = "speis_mcp_"
TOKEN_DISPLAY_LEN = 16
MAX_TOKENS_PER_HOUSEHOLD = 20
LAST_USED_UPDATE_AFTER = timedelta(minutes=1)

McpTokenName = Annotated[str, Meta(min_length=1, max_length=60)]
HouseholdIds = Annotated[list[UUID], Meta(min_length=1, max_length=200)]


class McpHousehold(Struct):
    id: UUID
    name: str


class McpTokenOut(Struct):
    id: UUID
    name: str
    token_prefix: str
    created_by: UUID
    created_at: datetime
    last_used_at: datetime | None
    households: list[McpHousehold]
    """The connected households the caller is a member of too."""


class McpTokensOut(Struct):
    mcp_url: str
    tokens: list[McpTokenOut]


class NewMcpToken(Struct):
    name: McpTokenName
    household_ids: HouseholdIds | None = None
    """The households to connect, by default only the one in the path."""


class McpTokenHouseholds(Struct):
    household_ids: HouseholdIds


class McpTokenCreated(Struct):
    id: UUID
    name: str
    token: str
    token_prefix: str
    created_by: UUID
    created_at: datetime
    mcp_url: str


class TooManyTokensError(ClientException):
    def __init__(self) -> None:
        super().__init__("too_many_mcp_tokens")


def mcp_url(settings: Settings) -> str:
    return f"{settings.public_url.rstrip('/')}/api/mcp"


def _clean_name(value: str) -> str:
    if "\x00" in value or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise ClientException("invalid_name")
    name = " ".join(value.split())
    if not name:
        raise ClientException("invalid_name")
    return name[:60]


def new_mcp_token() -> tuple[str, bytes, str]:
    """Returns `(plaintext_token, sha256_hash, display_prefix)`."""
    token = f"{TOKEN_PREFIX}{secrets.token_urlsafe(32)}"
    return token, hash_token(token), token[:TOKEN_DISPLAY_LEN]


async def lock_own_households(
    db: AsyncSession, household_ids: Collection[UUID], user_id: UUID
) -> list[UUID]:
    """Locks the connection slots of the households that `user_id` belongs to, before any
    connection or code row, and returns those households."""
    memberships = await db.scalars(
        select(Membership.household_id)
        .where(Membership.user_id == user_id, Membership.household_id.in_(household_ids))
        .order_by(Membership.household_id)
    )
    own: set[UUID] = set()
    for household_id in memberships.all():
        with suppress(NotFoundException):  # The member left while this waited for the lock.
            await lock_member_household(db, household_id, user_id, resource="mcp_tokens")
            own.add(household_id)
    return [household_id for household_id in dict.fromkeys(household_ids) if household_id in own]


async def lock_chosen_households(
    db: AsyncSession,
    household_ids: Collection[UUID],
    user_id: UUID,
    *,
    dropping: Collection[UUID] = (),
) -> list[UUID]:
    """Like `lock_own_households`, but answers 404 unless every one is the member's. Also locks
    the households in `dropping`, which a connection may lose."""
    own = await lock_own_households(db, [*household_ids, *dropping], user_id)
    chosen = [household_id for household_id in own if household_id in household_ids]
    if len(chosen) != len(set(household_ids)):
        raise NotFoundException("household_not_found")
    return chosen


async def check_free_slots(
    db: AsyncSession, household_ids: Sequence[UUID], *, besides: UUID | None = None
) -> None:
    """Every household needs a free slot for one more connection, not counting `besides`."""
    full = (
        select(McpTokenHousehold.household_id)
        .join(McpToken, McpToken.id == McpTokenHousehold.token_id)
        .where(McpTokenHousehold.household_id.in_(household_ids), McpToken.revoked_at.is_(None))
        .group_by(McpTokenHousehold.household_id)
        .having(func.count() >= MAX_TOKENS_PER_HOUSEHOLD)
    )
    if besides is not None:
        full = full.where(McpToken.id != besides)
    if (await db.scalars(full)).first() is not None:
        raise TooManyTokensError()


async def _connect(db: AsyncSession, token: McpToken, household_ids: Sequence[UUID]) -> None:
    """Makes the locked `household_ids` the households the connection reaches."""
    await check_free_slots(db, household_ids, besides=token.id)
    await db.execute(
        sql_delete(McpTokenHousehold).where(
            McpTokenHousehold.token_id == token.id,
            McpTokenHousehold.household_id.not_in(household_ids),
        )
    )
    await db.execute(
        insert(McpTokenHousehold)
        .values(
            [
                {"token_id": token.id, "user_id": token.created_by, "household_id": household_id}
                for household_id in household_ids
            ]
        )
        .on_conflict_do_nothing()
    )
    token.household_id = household_ids[0] if len(household_ids) == 1 else None


async def mint_mcp_token(
    db: AsyncSession, household_ids: Sequence[UUID], user_id: UUID, name: str, now: datetime
) -> tuple[McpToken, str]:
    """Connects the member's locked households under one new bearer token."""
    plaintext, digest, prefix = new_mcp_token()
    row = McpToken(
        created_by=user_id,
        name=_clean_name(name),
        token_hash=digest,
        token_prefix=prefix,
        created_at=now,
    )
    db.add(row)
    await db.flush()
    await _connect(db, row, household_ids)
    return row, plaintext


async def _lock_connection(db: AsyncSession, household_id: UUID, token_id: UUID) -> McpToken:
    """The active connection, locked until commit, if it reaches the household."""
    row = await db.scalar(
        select(McpToken)
        .where(McpToken.id == token_id, McpToken.revoked_at.is_(None))
        .with_for_update()
    )
    # A query of its own: one that waited for the lock would still see a link deleted meanwhile.
    link = await db.get(McpTokenHousehold, {"token_id": token_id, "household_id": household_id})
    if row is None or link is None:
        raise NotFoundException()
    return row


async def _lock_own_connection(
    db: AsyncSession, household_id: UUID, token_id: UUID, user_id: UUID
) -> McpToken:
    row = await _lock_connection(db, household_id, token_id)
    if row.created_by != user_id:
        raise PermissionDeniedException("Only the member who connected can do this")
    return row


async def _tokens_out(db: AsyncSession, household_id: UUID, viewer_id: UUID) -> list[McpTokenOut]:
    rows = list(
        await db.scalars(
            select(McpToken)
            .join(McpTokenHousehold, McpTokenHousehold.token_id == McpToken.id)
            .where(McpTokenHousehold.household_id == household_id, McpToken.revoked_at.is_(None))
            .order_by(McpToken.created_at.desc(), McpToken.id)
        )
    )
    shared: defaultdict[UUID, list[McpHousehold]] = defaultdict(list)
    for token_id, shared_id, name in await db.execute(
        select(McpTokenHousehold.token_id, Household.id, Household.name)
        .join(Household, Household.id == McpTokenHousehold.household_id)
        .join(Membership, Membership.household_id == Household.id)
        .where(
            Membership.user_id == viewer_id,
            McpTokenHousehold.token_id.in_([row.id for row in rows]),
        )
        .order_by(Household.name, Household.id)
    ):
        shared[token_id].append(McpHousehold(id=shared_id, name=name))
    return [
        McpTokenOut(
            id=row.id,
            name=row.name,
            token_prefix=row.token_prefix,
            created_by=row.created_by,
            created_at=row.created_at,
            last_used_at=row.last_used_at,
            households=shared[row.id],
        )
        for row in rows
    ]


async def authenticate_mcp_token(
    db: AsyncSession, authorization: str | None
) -> McpPrincipal | None:
    """The member and households behind an `Authorization: Bearer <token>` header. None when the
    token is unknown or revoked, or its member has left every household it reached."""
    if not authorization:
        return None
    scheme, _, raw = authorization.partition(" ")
    token = raw.strip()
    if scheme.lower() != "bearer" or not token or not token.startswith(TOKEN_PREFIX):
        return None
    row = await db.scalar(
        select(McpToken).where(
            McpToken.token_hash == hash_token(token), McpToken.revoked_at.is_(None)
        )
    )
    if row is None:
        return None
    households = await connected_households(db, row.id, row.created_by)
    if not households:
        return None
    principal = McpPrincipal(token_id=row.id, user_id=row.created_by, households=households)
    now = datetime.now().astimezone()
    if row.last_used_at is None or now - row.last_used_at > LAST_USED_UPDATE_AFTER:
        row.last_used_at = now
        # Release the row at once. A member leaving holds the household while it waits for this
        # row, and the tool call that follows waits for the household.
        await db.commit()
    return principal


class McpTokensController(Controller):
    path = "/mcp-tokens"

    @get("")
    async def list_tokens(
        self,
        household_id: FromPath[UUID],
        request: Request[User, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> McpTokensOut:
        return McpTokensOut(
            mcp_url=mcp_url(settings),
            tokens=await _tokens_out(db_session, household_id, request.user.id),
        )

    @post("", status_code=201)
    async def create_token(
        self,
        household_id: FromPath[UUID],
        data: JSONBody[NewMcpToken],
        request: Request[User, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> McpTokenCreated:
        chosen = await lock_chosen_households(
            db_session, data.household_ids or [household_id], request.user.id
        )
        row, plaintext = await mint_mcp_token(
            db_session, chosen, request.user.id, data.name, datetime.now().astimezone()
        )
        return McpTokenCreated(
            id=row.id,
            name=row.name,
            token=plaintext,
            token_prefix=row.token_prefix,
            created_by=row.created_by,
            created_at=row.created_at,
            mcp_url=mcp_url(settings),
        )

    @put("/{token_id:uuid}/households", status_code=204)
    async def change_households(
        self,
        household_id: FromPath[UUID],
        token_id: FromPath[UUID],
        data: JSONBody[McpTokenHouseholds],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Replaces the households the connection reaches. Only its own member can."""
        connected = await db_session.scalars(
            select(McpTokenHousehold.household_id).where(McpTokenHousehold.token_id == token_id)
        )
        chosen = await lock_chosen_households(
            db_session, data.household_ids, request.user.id, dropping=connected.all()
        )
        row = await _lock_own_connection(db_session, household_id, token_id, request.user.id)
        await _connect(db_session, row, chosen)

    @delete("/{token_id:uuid}/households", status_code=204)
    async def disconnect_everywhere(
        self,
        household_id: FromPath[UUID],
        token_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Ends the connection for all its households. Only its own member can."""
        row = await _lock_own_connection(db_session, household_id, token_id, request.user.id)
        row.revoked_at = datetime.now().astimezone()

    @delete("/{token_id:uuid}", status_code=204)
    async def remove_from_household(
        self,
        household_id: FromPath[UUID],
        token_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Takes this household off the connection. Any of its members can."""
        await lock_member_household(
            db_session, household_id, request.user.id, resource="mcp_tokens"
        )
        row = await _lock_connection(db_session, household_id, token_id)
        await db_session.execute(
            sql_delete(McpTokenHousehold).where(
                McpTokenHousehold.token_id == row.id,
                McpTokenHousehold.household_id == household_id,
            )
        )
        row.household_id = None
