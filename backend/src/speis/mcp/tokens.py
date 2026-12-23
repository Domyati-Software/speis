"""Connections of external assistants to a member's households, and their bearer tokens."""

import secrets
from collections import defaultdict
from collections.abc import Sequence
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
from litestar.params import FromPath, FromQuery, JSONBody
from msgspec import Meta, Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.sessions import hash_token
from speis.config import Settings
from speis.db.models import Household, McpToken, McpTokenHousehold, Membership, User
from speis.households.service import lock_household
from speis.mcp.households import ConnectedHousehold, connected_households

TOKEN_PREFIX = "speis_mcp_"
TOKEN_DISPLAY_LEN = 16
MAX_TOKENS_PER_HOUSEHOLD = 20
LAST_USED_UPDATE_AFTER = timedelta(minutes=1)

McpTokenName = Annotated[str, Meta(min_length=1, max_length=60)]
HouseholdIds = Annotated[list[UUID], Meta(min_length=1, max_length=200)]


class McpPrincipal(Struct, frozen=True):
    """The member behind an MCP bearer token and the households it reaches, at least one."""

    token_id: UUID
    user_id: UUID
    households: tuple[ConnectedHousehold, ...]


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


class TooManyTokensError(Exception):
    pass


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


async def lock_for_connection(
    db: AsyncSession, household_ids: Sequence[UUID], user_id: UUID, *, token_id: UUID | None = None
) -> None:
    """Locks the households' connection slots and checks that `user_id` may connect them all.
    `token_id` is the connection that changes, which takes no second slot."""
    wanted = sorted(set(household_ids))
    for household_id in wanted:
        await lock_household(db, household_id, resource="mcp_tokens")
    own = await db.scalars(
        select(Membership.household_id).where(
            Membership.user_id == user_id, Membership.household_id.in_(wanted)
        )
    )
    if set(own) != set(wanted):
        raise NotFoundException("household_not_found")
    others = (
        select(McpTokenHousehold.household_id)
        .join(McpToken, McpToken.id == McpTokenHousehold.token_id)
        .where(McpTokenHousehold.household_id.in_(wanted), McpToken.revoked_at.is_(None))
        .group_by(McpTokenHousehold.household_id)
        .having(func.count() >= MAX_TOKENS_PER_HOUSEHOLD)
    )
    if token_id is not None:
        others = others.where(McpToken.id != token_id)
    if (await db.scalars(others)).first() is not None:
        raise TooManyTokensError()


async def _connect(db: AsyncSession, token: McpToken, household_ids: Sequence[UUID]) -> None:
    """Makes `household_ids` the households the connection reaches."""
    wanted = list(dict.fromkeys(household_ids))
    linked = set(
        await db.scalars(
            select(McpTokenHousehold.household_id).where(McpTokenHousehold.token_id == token.id)
        )
    )
    await db.execute(
        sql_delete(McpTokenHousehold).where(
            McpTokenHousehold.token_id == token.id,
            McpTokenHousehold.household_id.not_in(wanted),
        )
    )
    if new := [household_id for household_id in wanted if household_id not in linked]:
        await db.execute(
            insert(McpTokenHousehold),
            [
                {"token_id": token.id, "user_id": token.created_by, "household_id": household_id}
                for household_id in new
            ],
        )
    if token.household_id not in wanted:
        token.household_id = wanted[0]
    await db.flush()


async def mint_mcp_token(
    db: AsyncSession,
    household_ids: Sequence[UUID],
    user_id: UUID,
    name: str,
    now: datetime,
) -> tuple[McpToken, str]:
    """Connects the member's households under one new bearer token, within each one's cap."""
    clean_name = _clean_name(name)
    await lock_for_connection(db, household_ids, user_id)
    plaintext, digest, prefix = new_mcp_token()
    row = McpToken(
        household_id=household_ids[0],
        created_by=user_id,
        name=clean_name,
        token_hash=digest,
        token_prefix=prefix,
        created_at=now,
    )
    db.add(row)
    await db.flush()
    await _connect(db, row, household_ids)
    return row, plaintext


async def _active_token(db: AsyncSession, household_id: UUID, token_id: UUID) -> McpToken:
    """An active connection that reaches the household, locked until commit."""
    row = await db.scalar(
        select(McpToken)
        .join(McpTokenHousehold, McpTokenHousehold.token_id == McpToken.id)
        .where(
            McpToken.id == token_id,
            McpTokenHousehold.household_id == household_id,
            McpToken.revoked_at.is_(None),
        )
        .with_for_update(of=McpToken)
    )
    if row is None:
        raise NotFoundException()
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
        now = datetime.now().astimezone()
        household_ids = data.household_ids or [household_id]
        try:
            row, plaintext = await mint_mcp_token(
                db_session, household_ids, request.user.id, data.name, now
            )
        except TooManyTokensError as exc:
            raise ClientException("too_many_mcp_tokens") from exc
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
        try:
            await lock_for_connection(
                db_session, data.household_ids, request.user.id, token_id=token_id
            )
        except TooManyTokensError as exc:
            raise ClientException("too_many_mcp_tokens") from exc
        row = await _active_token(db_session, household_id, token_id)
        if row.created_by != request.user.id:
            raise PermissionDeniedException("Only the member who connected can do this")
        await _connect(db_session, row, data.household_ids)

    @delete("/{token_id:uuid}", status_code=204)
    async def revoke_token(
        self,
        household_id: FromPath[UUID],
        token_id: FromPath[UUID],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        everywhere: FromQuery[bool] = False,
    ) -> None:
        """Removes this household from the connection, which any member can do. `everywhere`
        ends the connection for all its households, which only its own member can do."""
        # A member leaving locks the household before the connection, so keep that order.
        await lock_household(db_session, household_id, resource="mcp_tokens")
        row = await _active_token(db_session, household_id, token_id)
        if everywhere:
            if row.created_by != request.user.id:
                raise PermissionDeniedException("Only the member who connected can do this")
            row.revoked_at = datetime.now().astimezone()
            return
        await db_session.execute(
            sql_delete(McpTokenHousehold).where(
                McpTokenHousehold.token_id == row.id,
                McpTokenHousehold.household_id == household_id,
            )
        )
        if row.household_id == household_id:
            row.household_id = None
