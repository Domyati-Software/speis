"""OAuth 2.1 + RFC 7591 Dynamic Client Registration for remote MCP clients."""

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal, cast, get_args
from urllib.parse import parse_qsl, unquote_plus, urlencode, urlsplit, urlunsplit
from uuid import UUID

import anyio
from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar import Controller, Litestar, Request, Response, Router, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody, QueryParameter
from msgspec import Meta, Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.origin import SKIP_ORIGIN_CHECK
from speis.auth.sessions import hash_token
from speis.config import Settings
from speis.db.models import (
    McpOAuthClient,
    McpOAuthCode,
    McpToken,
    McpTokenHousehold,
    Membership,
    User,
)
from speis.mcp.tokens import (
    HouseholdIds,
    TooManyTokensError,
    lock_for_connection,
    mcp_url,
    mint_mcp_token,
)

logger = logging.getLogger(__name__)

CLIENT_ID_PREFIX = "speis_client_"
CLIENT_SECRET_PREFIX = "speis_secret_"
CODE_LIFETIME = timedelta(minutes=10)
ABANDONED_CLIENT_LIFETIME = timedelta(hours=24)
CLEANUP_SECONDS = 3600
MAX_REDIRECT_URIS = 10
MAX_URI_LENGTH = 512
MAX_STATE_LENGTH = 4096
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
SUPPORTED_SCOPES = frozenset({"mcp"})
BASIC_AUTH_HEADER = 'Basic realm="Speis OAuth"'

_PKCE_VERIFIER_RE = re.compile(r"^[A-Za-z0-9\-._~]{43,128}$")
_PKCE_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")

AuthMethod = Literal["none", "client_secret_post", "client_secret_basic"]
AUTH_METHODS: frozenset[str] = frozenset(get_args(AuthMethod))


class OAuthClientPreview(Struct):
    client_id: str
    client_name: str
    redirect_uri: str


class OAuthApproveRequest(Struct):
    client_id: Annotated[str, Meta(min_length=1, max_length=120)]
    redirect_uri: Annotated[str, Meta(min_length=1, max_length=MAX_URI_LENGTH)]
    code_challenge: Annotated[str, Meta(min_length=43, max_length=128)]
    code_challenge_method: Literal["S256"] = "S256"
    state: Annotated[str, Meta(max_length=MAX_STATE_LENGTH)] | None = None
    scope: Annotated[str, Meta(max_length=120)] = "mcp"
    resource: Annotated[str, Meta(max_length=MAX_URI_LENGTH)] | None = None
    household_ids: HouseholdIds | None = None
    household_id: UUID | None = None
    """What an app version from before `household_ids` sends instead."""


class OAuthApproveResponse(Struct):
    redirect_to: str


class _OAuthError(Exception):
    def __init__(
        self,
        error: str,
        description: str,
        *,
        status_code: int = 400,
        www_authenticate: str | None = None,
    ) -> None:
        super().__init__(description)
        self.error = error
        self.description = description
        self.status_code = status_code
        self.www_authenticate = www_authenticate

    def to_response(self) -> Response[dict[str, str]]:
        headers = {"Cache-Control": "no-store", "Pragma": "no-cache"}
        if self.www_authenticate is not None:
            headers["WWW-Authenticate"] = self.www_authenticate
        return Response(
            {"error": self.error, "error_description": self.description},
            status_code=self.status_code,
            media_type="application/json",
            headers=headers,
        )


def _issuer(settings: Settings) -> str:
    return settings.public_url.rstrip("/")


def resource_metadata_url(settings: Settings) -> str:
    return f"{_issuer(settings)}/.well-known/oauth-protected-resource"


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value)


def _is_valid_redirect_uri(uri: str) -> bool:
    if (
        not uri
        or len(uri) > MAX_URI_LENGTH
        or any(ch.isspace() for ch in uri)
        or _has_control_chars(uri)
        or "\\" in uri
        or "#" in uri
    ):
        return False
    try:
        parsed = urlsplit(uri)
        _ = parsed.port
    except ValueError:
        return False
    if parsed.fragment or parsed.username is not None or parsed.password is not None:
        return False
    if parsed.scheme == "https":
        return bool(parsed.netloc and parsed.hostname)
    if parsed.scheme == "http":
        return parsed.hostname in LOOPBACK_HOSTS
    return False


def _validate_scope(raw: str) -> str | None:
    if _has_control_chars(raw):
        return None
    tokens = raw.split()
    if not tokens:
        return "mcp"
    if any(token not in SUPPORTED_SCOPES for token in tokens):
        return None
    return " ".join(dict.fromkeys(tokens))


def _is_valid_resource(resource: str, settings: Settings) -> bool:
    if _has_control_chars(resource):
        return False
    return resource.rstrip("/") == mcp_url(settings).rstrip("/")


def _pkce_s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _basic_auth(authorization: str | None) -> tuple[str, str] | None:
    """Decodes an HTTP Basic header per RFC 6749 §2.3.1."""
    if not authorization:
        return None
    scheme, _, encoded = authorization.partition(" ")
    if scheme.lower() != "basic" or not encoded.strip():
        return None
    try:
        decoded = base64.b64decode(encoded.strip(), validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
    if ":" not in decoded:
        return None
    raw_id, _, raw_secret = decoded.partition(":")
    return unquote_plus(raw_id), unquote_plus(raw_secret)


def _append_query(uri: str, params: dict[str, str]) -> str:
    parsed = urlsplit(uri)
    existing = parse_qsl(parsed.query, keep_blank_values=True)
    merged = [*existing, *params.items()]
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(merged), ""))


def _parse_client_registration(raw_body: bytes) -> tuple[str, list[str], AuthMethod]:
    try:
        payload = json.loads(raw_body)
    except (ValueError, UnicodeDecodeError) as exc:
        raise _OAuthError("invalid_client_metadata", "Request body must be valid JSON") from exc
    if not isinstance(payload, dict):
        raise _OAuthError("invalid_client_metadata", "Request body must be a JSON object")

    raw_uris = payload.get("redirect_uris")
    if (
        not isinstance(raw_uris, list)
        or not raw_uris
        or len(raw_uris) > MAX_REDIRECT_URIS
        or not all(isinstance(u, str) and _is_valid_redirect_uri(u) for u in raw_uris)
    ):
        raise _OAuthError(
            "invalid_redirect_uri",
            "redirect_uris must be a non-empty list of valid https or localhost http URIs",
        )
    redirect_uris = list(dict.fromkeys(raw_uris))

    raw_name = payload.get("client_name", "MCP Client")
    if not isinstance(raw_name, str) or _has_control_chars(raw_name):
        raise _OAuthError(
            "invalid_client_metadata", "client_name must be a valid string without control chars"
        )
    client_name = (" ".join(raw_name.split()) or "MCP Client")[:80]

    auth_method = payload.get("token_endpoint_auth_method", "none")
    if not isinstance(auth_method, str) or auth_method not in AUTH_METHODS:
        raise _OAuthError(
            "invalid_client_metadata",
            "token_endpoint_auth_method must be 'none', 'client_secret_post', "
            "or 'client_secret_basic'",
        )

    grant_types = payload.get("grant_types", ["authorization_code"])
    if not isinstance(grant_types, list) or "authorization_code" not in grant_types:
        raise _OAuthError(
            "invalid_client_metadata", "grant_types must include 'authorization_code'"
        )

    response_types = payload.get("response_types", ["code"])
    if not isinstance(response_types, list) or "code" not in response_types:
        raise _OAuthError("invalid_client_metadata", "response_types must include 'code'")

    return client_name, redirect_uris, cast("AuthMethod", auth_method)


async def _parse_token_request(request: Request[Any, Any, State]) -> dict[str, str]:
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    body = await request.body()
    if content_type == "application/json":
        try:
            parsed = json.loads(body)
        except (ValueError, UnicodeDecodeError) as exc:
            raise _OAuthError("invalid_request", "Invalid JSON body") from exc
        if not isinstance(parsed, dict):
            raise _OAuthError("invalid_request", "Body must be a JSON object")
        params: dict[str, str] = {}
        for key, value in parsed.items():
            if value is None:
                continue
            if not isinstance(key, str) or not isinstance(value, str):
                raise _OAuthError("invalid_request", "All token request parameters must be strings")
            params[key] = value
        return params
    return dict(parse_qsl(body.decode("utf-8", errors="replace"), keep_blank_values=True))


async def _authenticate_oauth_client(
    db: AsyncSession,
    client_id: str,
    params: dict[str, str],
    basic: tuple[str, str] | None,
) -> McpOAuthClient:
    if _has_control_chars(client_id):
        raise _OAuthError("invalid_request", "client_id contains invalid characters")
    client = await db.get(McpOAuthClient, client_id)
    if client is None:
        raise _OAuthError(
            "invalid_client",
            "Unknown client_id",
            status_code=401,
            www_authenticate=BASIC_AUTH_HEADER if basic is not None else None,
        )
    if client.token_endpoint_auth_method == "client_secret_basic":
        if basic is None or basic[0] != client_id or client.client_secret_hash is None:
            raise _OAuthError(
                "invalid_client",
                "HTTP Basic client authentication required",
                status_code=401,
                www_authenticate=BASIC_AUTH_HEADER,
            )
        if not hmac.compare_digest(hash_token(basic[1]), client.client_secret_hash):
            raise _OAuthError(
                "invalid_client",
                "Invalid client_secret",
                status_code=401,
                www_authenticate=BASIC_AUTH_HEADER,
            )
    elif client.token_endpoint_auth_method == "client_secret_post":
        provided_secret = params.get("client_secret", "")
        if not provided_secret or client.client_secret_hash is None:
            raise _OAuthError("invalid_client", "client_secret is required", status_code=401)
        if not hmac.compare_digest(hash_token(provided_secret), client.client_secret_hash):
            raise _OAuthError("invalid_client", "Invalid client_secret", status_code=401)
    return client


def _protected_resource(settings: Settings) -> dict[str, Any]:
    return {
        "resource": mcp_url(settings),
        "authorization_servers": [_issuer(settings)],
        "bearer_methods_supported": ["header"],
        "scopes_supported": list(SUPPORTED_SCOPES),
    }


@get("/oauth-protected-resource", include_in_schema=False)
async def protected_resource_metadata(
    settings: NamedDependency[Settings],
) -> dict[str, Any]:
    return _protected_resource(settings)


@get("/oauth-protected-resource/api/mcp", include_in_schema=False)
async def protected_resource_metadata_mcp(
    settings: NamedDependency[Settings],
) -> dict[str, Any]:
    return _protected_resource(settings)


@get("/oauth-authorization-server", include_in_schema=False)
async def authorization_server_metadata(
    settings: NamedDependency[Settings],
) -> dict[str, Any]:
    issuer = _issuer(settings)
    return {
        "issuer": issuer,
        "authorization_endpoint": f"{issuer}/oauth/authorize",
        "token_endpoint": f"{issuer}/api/oauth/token",
        "registration_endpoint": f"{issuer}/api/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "token_endpoint_auth_methods_supported": list(get_args(AuthMethod)),
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": list(SUPPORTED_SCOPES),
    }


def well_known_router() -> Router:
    return Router(
        path="/.well-known",
        route_handlers=[
            protected_resource_metadata,
            protected_resource_metadata_mcp,
            authorization_server_metadata,
        ],
    )


async def forget_old_oauth(db: AsyncSession, now: datetime | None = None) -> None:
    """Deletes expired or used OAuth codes, OAuth clients abandoned for 24 hours, and connections
    whose member has left every household they reached."""
    cutoff_now = now or datetime.now().astimezone()
    await db.execute(
        sql_delete(McpOAuthCode).where(
            or_(McpOAuthCode.expires_at < cutoff_now, McpOAuthCode.used_at.is_not(None))
        )
    )
    has_code = exists(select(1).where(McpOAuthCode.client_id == McpOAuthClient.client_id))
    await db.execute(
        sql_delete(McpOAuthClient).where(
            McpOAuthClient.created_at < cutoff_now - ABANDONED_CLIENT_LIFETIME,
            ~has_code,
        )
    )
    reaches_household = exists(select(1).where(McpTokenHousehold.token_id == McpToken.id))
    await db.execute(sql_delete(McpToken).where(~reaches_household))


def forget_old_oauth_hourly(
    alchemy: SQLAlchemyAsyncConfig,
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Runs forget_old_oauth at start and every hour while the app runs."""

    async def run() -> None:
        while True:
            try:
                async with alchemy.get_session() as db, db.begin():
                    await forget_old_oauth(db)
            except Exception:
                logger.exception("Forgetting old OAuth rows failed")
            await anyio.sleep(CLEANUP_SECONDS)

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run)
            yield
            tasks.cancel_scope.cancel()

    return lifespan


class PublicOAuthController(Controller):
    path = "/oauth"
    include_in_schema = False

    @post("/register", status_code=201, opt={SKIP_ORIGIN_CHECK: True})
    async def register_client(
        self,
        request: Request[Any, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[dict[str, Any]]:
        """RFC 7591 Dynamic Client Registration for MCP assistants."""
        try:
            client_name, redirect_uris, auth_method = _parse_client_registration(
                await request.body()
            )
        except _OAuthError as err:
            return err.to_response()

        now = datetime.now().astimezone()
        client_id = f"{CLIENT_ID_PREFIX}{secrets.token_urlsafe(18)}"
        client_secret: str | None = None
        secret_hash: bytes | None = None
        if auth_method in ("client_secret_post", "client_secret_basic"):
            client_secret = f"{CLIENT_SECRET_PREFIX}{secrets.token_urlsafe(32)}"
            secret_hash = hash_token(client_secret)

        db_session.add(
            McpOAuthClient(
                client_id=client_id,
                client_secret_hash=secret_hash,
                client_name=client_name,
                redirect_uris=redirect_uris,
                token_endpoint_auth_method=auth_method,
                created_at=now,
            )
        )
        await db_session.flush()

        response_body: dict[str, Any] = {
            "client_id": client_id,
            "client_id_issued_at": int(now.timestamp()),
            "client_name": client_name,
            "redirect_uris": redirect_uris,
            "grant_types": ["authorization_code"],
            "response_types": ["code"],
            "token_endpoint_auth_method": auth_method,
        }
        if client_secret is not None:
            response_body["client_secret"] = client_secret
            response_body["client_secret_expires_at"] = 0

        return Response(
            response_body,
            status_code=201,
            media_type="application/json",
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )

    @post("/token", status_code=200, opt={SKIP_ORIGIN_CHECK: True})
    async def exchange_token(
        self,
        request: Request[Any, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> Response[dict[str, Any]]:
        """OAuth 2.1 authorization_code + PKCE S256 token endpoint."""
        try:
            return await self._exchange_token(request, settings, db_session)
        except _OAuthError as err:
            return err.to_response()

    async def _exchange_token(
        self,
        request: Request[Any, Any, State],
        settings: Settings,
        db_session: AsyncSession,
    ) -> Response[dict[str, Any]]:
        params = await _parse_token_request(request)
        if params.get("grant_type") != "authorization_code":
            raise _OAuthError(
                "unsupported_grant_type", "Only grant_type=authorization_code is supported"
            )

        basic = _basic_auth(request.headers.get("authorization"))
        code = params.get("code", "").strip()
        client_id = params.get("client_id", "").strip() or (basic[0] if basic else "")
        redirect_uri = params.get("redirect_uri", "").strip()
        code_verifier = params.get("code_verifier", "")
        if not code or not client_id or not redirect_uri or not code_verifier:
            raise _OAuthError(
                "invalid_request",
                "code, client_id, redirect_uri, and code_verifier are required",
            )
        if any(_has_control_chars(v) for v in (code, client_id, redirect_uri, code_verifier)):
            raise _OAuthError("invalid_request", "Parameters must not contain control characters")
        if not _PKCE_VERIFIER_RE.fullmatch(code_verifier):
            raise _OAuthError(
                "invalid_request",
                "code_verifier must be 43-128 unreserved characters per RFC 7636",
            )

        raw_resource = params.get("resource")
        if raw_resource and not _is_valid_resource(raw_resource, settings):
            raise _OAuthError("invalid_target", "resource does not match this MCP server")
        raw_scope = params.get("scope")
        if raw_scope and _validate_scope(raw_scope) is None:
            raise _OAuthError("invalid_scope", "Unsupported scope")

        client = await _authenticate_oauth_client(db_session, client_id, params, basic)

        now = datetime.now().astimezone()
        code_row = await db_session.scalar(
            update(McpOAuthCode)
            .where(
                McpOAuthCode.code_hash == hash_token(code),
                McpOAuthCode.client_id == client_id,
                McpOAuthCode.used_at.is_(None),
                McpOAuthCode.expires_at > now,
            )
            .values(used_at=now)
            .returning(McpOAuthCode)
        )
        if code_row is None:
            raise _OAuthError("invalid_grant", "Authorization code is invalid, expired, or used")
        if code_row.redirect_uri != redirect_uri:
            raise _OAuthError("invalid_grant", "redirect_uri does not match")
        if not hmac.compare_digest(_pkce_s256(code_verifier), code_row.code_challenge):
            raise _OAuthError("invalid_grant", "PKCE code_verifier mismatch")

        chosen = code_row.household_ids or [code_row.household_id]
        own = await db_session.scalars(
            select(Membership.household_id).where(
                Membership.user_id == code_row.user_id, Membership.household_id.in_(chosen)
            )
        )
        household_ids = list(own)
        if not household_ids:
            raise _OAuthError("invalid_grant", "User is no longer a member of these households")

        try:
            _, plaintext = await mint_mcp_token(
                db_session,
                household_ids,
                code_row.user_id,
                client.client_name[:60],
                now,
            )
        except TooManyTokensError as exc:
            raise _OAuthError(
                "invalid_grant", "A household has reached the maximum active tokens"
            ) from exc

        return Response(
            {
                "access_token": plaintext,
                "token_type": "Bearer",
                "scope": code_row.scope,
            },
            status_code=200,
            media_type="application/json",
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )


class PrivateOAuthController(Controller):
    """Session-authenticated endpoints used by the Speis OAuth consent page."""

    path = "/oauth"

    @get("/clients/{client_id:str}")
    async def preview_client(
        self,
        client_id: FromPath[str],
        redirect_uri: Annotated[str, QueryParameter(min_length=1, max_length=MAX_URI_LENGTH)],
        db_session: NamedDependency[AsyncSession],
    ) -> OAuthClientPreview:
        if _has_control_chars(client_id):
            raise ClientException("invalid_client_id")
        if _has_control_chars(redirect_uri):
            raise ClientException("invalid_redirect_uri")
        client = await db_session.get(McpOAuthClient, client_id)
        if client is None:
            raise NotFoundException("unknown_client")
        if redirect_uri not in client.redirect_uris:
            raise ClientException("invalid_redirect_uri")
        return OAuthClientPreview(
            client_id=client.client_id,
            client_name=client.client_name,
            redirect_uri=redirect_uri,
        )

    @post("/authorize", status_code=200)
    async def approve_authorization(
        self,
        data: JSONBody[OAuthApproveRequest],
        request: Request[User, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
    ) -> OAuthApproveResponse:
        if _has_control_chars(data.client_id):
            raise ClientException("invalid_client_id")
        if _has_control_chars(data.redirect_uri):
            raise ClientException("invalid_redirect_uri")
        if not _PKCE_CHALLENGE_RE.fullmatch(data.code_challenge):
            raise ClientException("invalid_code_challenge")
        if data.state is not None and _has_control_chars(data.state):
            raise ClientException("invalid_state")
        scope = _validate_scope(data.scope)
        if scope is None:
            raise ClientException("invalid_scope")
        if data.resource and not _is_valid_resource(data.resource, settings):
            raise ClientException("invalid_target")

        client = await db_session.get(McpOAuthClient, data.client_id)
        if client is None:
            raise NotFoundException("unknown_client")
        if data.redirect_uri not in client.redirect_uris:
            raise ClientException("invalid_redirect_uri")
        chosen = data.household_ids or ([data.household_id] if data.household_id else [])
        if not chosen:
            raise ClientException("no_household")
        household_ids = list(dict.fromkeys(chosen))
        try:
            await lock_for_connection(db_session, household_ids, request.user.id)
        except TooManyTokensError as exc:
            raise ClientException("too_many_mcp_tokens") from exc

        now = datetime.now().astimezone()
        code = secrets.token_urlsafe(32)
        db_session.add(
            McpOAuthCode(
                code_hash=hash_token(code),
                client_id=client.client_id,
                household_id=household_ids[0],
                household_ids=household_ids,
                user_id=request.user.id,
                redirect_uri=data.redirect_uri,
                code_challenge=data.code_challenge,
                scope=scope,
                created_at=now,
                expires_at=now + CODE_LIFETIME,
            )
        )
        await db_session.flush()

        query: dict[str, str] = {"code": code}
        if data.state:
            query["state"] = data.state
        return OAuthApproveResponse(redirect_to=_append_query(data.redirect_uri, query))
