import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar import Request
from litestar.connection import ASGIConnection
from litestar.datastructures import Cookie, State
from litestar.exceptions import NotAuthorizedException
from litestar.handlers import BaseRouteHandler
from litestar.types import Guard, Message, Scope
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.google import GoogleIdentity
from speis.db.models import User, UserSession
from speis.domain import Locale
from speis.households.service import create_user

SESSION_COOKIE = "__Host-speis_session"
SESSION_LIFETIME = timedelta(days=180)
SESSION_REFRESH_AFTER = timedelta(days=1)
_REFRESHED_TOKEN = "speis_refreshed_session_token"


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def host_cookie(key: str, value: str, max_age: int) -> Cookie:
    return Cookie(
        key=key,
        value=value,
        path="/",
        max_age=max_age,
        secure=True,
        httponly=True,
        samesite="lax",
    )


def session_cookie(token: str) -> Cookie:
    return host_cookie(SESSION_COOKIE, token, int(SESSION_LIFETIME.total_seconds()))


def clear_session_cookie(request: Request[Any, Any, State]) -> Cookie:
    request.state.pop(_REFRESHED_TOKEN, None)
    return host_cookie(SESSION_COOKIE, "", 0)


def pick_locale(accept_language: str | None) -> Locale:
    for entry in (accept_language or "").split(","):
        language = entry.split(";")[0].strip().lower()[:2]
        if language == "en":
            return "en"
        if language == "de":
            return "de"
    return "de"


async def upsert_user(
    db: AsyncSession, identity: GoogleIdentity, locale: Locale
) -> tuple[UUID, bool]:
    display_name = identity.name or identity.email
    user = await db.scalar(select(User).where(User.google_sub == identity.sub))
    if user is None:
        return (
            await create_user(
                db,
                google_sub=identity.sub,
                email=identity.email,
                display_name=display_name,
                avatar_url=identity.picture,
                locale=locale,
            ),
            True,
        )
    user.email = identity.email
    user.display_name = display_name
    user.avatar_url = identity.picture
    return user.id, False


def create_session(db: AsyncSession, user_id: UUID, now: datetime) -> str:
    token = secrets.token_urlsafe(32)
    db.add(
        UserSession(
            token_hash=hash_token(token),
            user_id=user_id,
            created_at=now,
            last_seen_at=now,
            expires_at=now + SESSION_LIFETIME,
        )
    )
    return token


async def delete_session(db: AsyncSession, token: str) -> None:
    await db.execute(delete(UserSession).where(UserSession.token_hash == hash_token(token)))


def session_guard(alchemy: SQLAlchemyAsyncConfig) -> Guard:
    async def require_session(
        connection: ASGIConnection[Any, Any, Any, Any], _: BaseRouteHandler
    ) -> None:
        token = connection.cookies.get(SESSION_COOKIE)
        if not token:
            raise NotAuthorizedException()
        db = alchemy.provide_session(connection.app.state, connection.scope)
        now = datetime.now().astimezone()
        row = (
            await db.execute(
                select(UserSession, User)
                .join(User)
                .where(UserSession.token_hash == hash_token(token), UserSession.expires_at > now)
            )
        ).one_or_none()
        if row is None:
            raise NotAuthorizedException()
        session, user = row
        # A tab can outlive its login. Never apply its queued edits as a different user.
        expected = connection.headers.get("x-speis-user")
        if expected is not None and expected != str(user.id):
            raise NotAuthorizedException()
        if now - session.last_seen_at > SESSION_REFRESH_AFTER:
            session.last_seen_at = now
            session.expires_at = now + SESSION_LIFETIME
            connection.state[_REFRESHED_TOKEN] = token
        connection.scope["user"] = user
        # Snapshot the UUID before rollback can expire ORM attributes on error.
        connection.state["actor_id"] = str(user.id)

    return require_session


async def refresh_session_cookie(message: Message, scope: Scope) -> None:
    token = scope.get("state", {}).get(_REFRESHED_TOKEN)
    if token and message["type"] == "http.response.start":
        headers: Any = message["headers"]
        message["headers"] = [*headers, session_cookie(token).to_encoded_header()]
