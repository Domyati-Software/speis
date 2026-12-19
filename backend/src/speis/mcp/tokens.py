"""Per-household personal access tokens for the Speis MCP endpoint."""

import secrets
from datetime import datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

from litestar import Controller, Request, delete, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody
from msgspec import Meta, Struct
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.sessions import hash_token
from speis.config import Settings
from speis.db.models import McpToken, Membership, User

TOKEN_PREFIX = "speis_mcp_"
TOKEN_DISPLAY_LEN = 16
MAX_TOKENS_PER_HOUSEHOLD = 20
LAST_USED_UPDATE_AFTER = timedelta(minutes=1)

McpTokenName = Annotated[str, Meta(min_length=1, max_length=60)]


class McpPrincipal(Struct, frozen=True):
    """The authenticated household and member behind an MCP bearer token."""

    token_id: UUID
    household_id: UUID
    user_id: UUID


class McpTokenOut(Struct):
    id: UUID
    name: str
    token_prefix: str
    created_by: UUID
    created_at: datetime
    last_used_at: datetime | None


class McpTokensOut(Struct):
    mcp_url: str
    tokens: list[McpTokenOut]


class NewMcpToken(Struct):
    name: McpTokenName


class McpTokenCreated(Struct):
    id: UUID
    name: str
    token: str
    token_prefix: str
    created_by: UUID
    created_at: datetime
    mcp_url: str


def mcp_url(settings: Settings) -> str:
    return f"{settings.public_url.rstrip('/')}/api/mcp"


def _clean_name(value: str) -> str:
    name = " ".join(value.split())
    if not name or "\x00" in name:
        raise ClientException("invalid_name")
    return name


def new_mcp_token() -> tuple[str, bytes, str]:
    """Returns `(plaintext_token, sha256_hash, display_prefix)`."""
    token = f"{TOKEN_PREFIX}{secrets.token_urlsafe(32)}"
    return token, hash_token(token), token[:TOKEN_DISPLAY_LEN]


def _token_out(row: McpToken) -> McpTokenOut:
    return McpTokenOut(
        id=row.id,
        name=row.name,
        token_prefix=row.token_prefix,
        created_by=row.created_by,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
    )


async def authenticate_mcp_token(
    db: AsyncSession, authorization: str | None
) -> McpPrincipal | None:
    """Validates an `Authorization: Bearer <token>` header against active household tokens."""
    if not authorization:
        return None
    scheme, _, raw = authorization.partition(" ")
    token = raw.strip()
    if scheme.lower() != "bearer" or not token or not token.startswith(TOKEN_PREFIX):
        return None
    row = await db.scalar(
        select(McpToken)
        .join(
            Membership,
            (Membership.user_id == McpToken.created_by)
            & (Membership.household_id == McpToken.household_id),
        )
        .where(McpToken.token_hash == hash_token(token), McpToken.revoked_at.is_(None))
    )
    if row is None:
        return None
    now = datetime.now().astimezone()
    if row.last_used_at is None or now - row.last_used_at > LAST_USED_UPDATE_AFTER:
        row.last_used_at = now
    return McpPrincipal(token_id=row.id, household_id=row.household_id, user_id=row.created_by)


class McpTokensController(Controller):
    path = "/mcp-tokens"

    @get("")
    async def list_tokens(
        self,
        household_id: FromPath[UUID],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> McpTokensOut:
        rows = await db_session.scalars(
            select(McpToken)
            .where(McpToken.household_id == household_id, McpToken.revoked_at.is_(None))
            .order_by(McpToken.created_at.desc(), McpToken.id)
        )
        return McpTokensOut(
            mcp_url=mcp_url(settings),
            tokens=[_token_out(row) for row in rows],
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
        name = _clean_name(data.name)
        active = await db_session.scalar(
            select(func.count())
            .select_from(McpToken)
            .where(McpToken.household_id == household_id, McpToken.revoked_at.is_(None))
        )
        if active is not None and active >= MAX_TOKENS_PER_HOUSEHOLD:
            raise ClientException("too_many_mcp_tokens")
        plaintext, digest, prefix = new_mcp_token()
        now = datetime.now().astimezone()
        row = McpToken(
            household_id=household_id,
            created_by=request.user.id,
            name=name,
            token_hash=digest,
            token_prefix=prefix,
            created_at=now,
        )
        db_session.add(row)
        await db_session.flush()
        return McpTokenCreated(
            id=row.id,
            name=row.name,
            token=plaintext,
            token_prefix=row.token_prefix,
            created_by=row.created_by,
            created_at=row.created_at,
            mcp_url=mcp_url(settings),
        )

    @delete("/{token_id:uuid}", status_code=204)
    async def revoke_token(
        self,
        household_id: FromPath[UUID],
        token_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        row = await db_session.scalar(
            select(McpToken).where(
                McpToken.id == token_id,
                McpToken.household_id == household_id,
                McpToken.revoked_at.is_(None),
            )
        )
        if row is None:
            raise NotFoundException()
        row.revoked_at = datetime.now().astimezone()
