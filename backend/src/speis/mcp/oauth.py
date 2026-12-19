"""OAuth 2.1 + RFC 7591 Dynamic Client Registration for remote MCP clients."""

import base64
import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import parse_qsl, unquote_plus, urlencode, urlsplit, urlunsplit
from uuid import UUID

from litestar import Controller, Request, Response, Router, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotFoundException
from litestar.params import FromPath, JSONBody, QueryParameter
from msgspec import Meta, Struct
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.origin import SKIP_ORIGIN_CHECK
from speis.auth.sessions import hash_token
from speis.config import Settings
from speis.db.models import McpOAuthClient, McpOAuthCode, McpToken, User
from speis.households.service import find_membership
from speis.mcp.tokens import MAX_TOKENS_PER_HOUSEHOLD, mcp_url, new_mcp_token

CLIENT_ID_PREFIX = "speis_client_"
CLIENT_SECRET_PREFIX = "speis_secret_"
CODE_LIFETIME = timedelta(minutes=10)
MAX_REDIRECT_URIS = 10
MAX_URI_LENGTH = 512
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})

AuthMethod = Literal["none", "client_secret_post", "client_secret_basic"]
AUTH_METHODS = frozenset({"none", "client_secret_post", "client_secret_basic"})


class OAuthClientPreview(Struct):
    client_id: str
    client_name: str
    redirect_uri: str


class OAuthApproveRequest(Struct):
    client_id: Annotated[str, Meta(min_length=1, max_length=120)]
    redirect_uri: Annotated[str, Meta(min_length=1, max_length=MAX_URI_LENGTH)]
    household_id: UUID
    code_challenge: Annotated[str, Meta(min_length=43, max_length=128)]
    code_challenge_method: Literal["S256"] = "S256"
    state: Annotated[str, Meta(max_length=512)] | None = None
    scope: Annotated[str, Meta(max_length=120)] = "mcp"


class OAuthApproveResponse(Struct):
    redirect_to: str


def _issuer(settings: Settings) -> str:
    return settings.public_url.rstrip("/")


def resource_metadata_url(settings: Settings) -> str:
    return f"{_issuer(settings)}/.well-known/oauth-protected-resource"


def _is_valid_redirect_uri(uri: str) -> bool:
    if not uri or len(uri) > MAX_URI_LENGTH or any(ch.isspace() for ch in uri):
        return False
    parsed = urlsplit(uri)
    if parsed.fragment:
        return False
    if parsed.scheme == "https":
        return bool(parsed.netloc and parsed.hostname)
    if parsed.scheme == "http":
        return parsed.hostname in LOOPBACK_HOSTS
    return False


def _oauth_error(
    error: str, description: str, *, status_code: int = 400
) -> Response[dict[str, str]]:
    return Response(
        {"error": error, "error_description": description},
        status_code=status_code,
        media_type="application/json",
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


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


def _protected_resource(settings: Settings) -> dict[str, Any]:
    return {
        "resource": mcp_url(settings),
        "authorization_servers": [_issuer(settings)],
        "bearer_methods_supported": ["header"],
        "scopes_supported": ["mcp"],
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
        "token_endpoint_auth_methods_supported": [
            "none",
            "client_secret_post",
            "client_secret_basic",
        ],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": ["mcp"],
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
            payload = json.loads(await request.body())
        except (ValueError, UnicodeDecodeError):
            return _oauth_error("invalid_client_metadata", "Request body must be valid JSON")
        if not isinstance(payload, dict):
            return _oauth_error("invalid_client_metadata", "Request body must be a JSON object")

        raw_uris = payload.get("redirect_uris")
        if (
            not isinstance(raw_uris, list)
            or not raw_uris
            or len(raw_uris) > MAX_REDIRECT_URIS
            or not all(isinstance(u, str) and _is_valid_redirect_uri(u) for u in raw_uris)
        ):
            return _oauth_error(
                "invalid_redirect_uri",
                "redirect_uris must be a non-empty list of valid https or localhost http URIs",
            )
        redirect_uris = list(dict.fromkeys(raw_uris))

        raw_name = payload.get("client_name", "MCP Client")
        if not isinstance(raw_name, str):
            return _oauth_error("invalid_client_metadata", "client_name must be a string")
        client_name = (" ".join(raw_name.split()) or "MCP Client")[:80]

        auth_method = payload.get("token_endpoint_auth_method", "none")
        if auth_method not in AUTH_METHODS:
            return _oauth_error(
                "invalid_client_metadata",
                "token_endpoint_auth_method must be 'none', 'client_secret_post', "
                "or 'client_secret_basic'",
            )

        grant_types = payload.get("grant_types", ["authorization_code"])
        if not isinstance(grant_types, list) or "authorization_code" not in grant_types:
            return _oauth_error(
                "invalid_client_metadata", "grant_types must include 'authorization_code'"
            )

        response_types = payload.get("response_types", ["code"])
        if not isinstance(response_types, list) or "code" not in response_types:
            return _oauth_error("invalid_client_metadata", "response_types must include 'code'")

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
        db_session: NamedDependency[AsyncSession],
    ) -> Response[dict[str, Any]]:
        """OAuth 2.1 authorization_code + PKCE S256 token endpoint."""
        content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        body = await request.body()
        params: dict[str, str] = {}
        if content_type == "application/json":
            try:
                parsed = json.loads(body)
            except (ValueError, UnicodeDecodeError):
                return _oauth_error("invalid_request", "Invalid JSON body")
            if not isinstance(parsed, dict):
                return _oauth_error("invalid_request", "Body must be a JSON object")
            params = {str(k): str(v) for k, v in parsed.items() if v is not None}
        else:
            params = dict(parse_qsl(body.decode("utf-8", errors="replace"), keep_blank_values=True))

        if params.get("grant_type") != "authorization_code":
            return _oauth_error(
                "unsupported_grant_type", "Only grant_type=authorization_code is supported"
            )

        basic = _basic_auth(request.headers.get("authorization"))
        code = params.get("code", "").strip()
        client_id = params.get("client_id", "").strip() or (basic[0] if basic else "")
        redirect_uri = params.get("redirect_uri", "").strip()
        code_verifier = params.get("code_verifier", "").strip()
        if not code or not client_id or not redirect_uri or not code_verifier:
            return _oauth_error(
                "invalid_request",
                "code, client_id, redirect_uri, and code_verifier are required",
            )

        client = await db_session.get(McpOAuthClient, client_id)
        if client is None:
            return _oauth_error("invalid_client", "Unknown client_id", status_code=401)
        if client.token_endpoint_auth_method == "client_secret_basic":
            if basic is None or basic[0] != client_id or client.client_secret_hash is None:
                return _oauth_error(
                    "invalid_client",
                    "HTTP Basic client authentication required",
                    status_code=401,
                )
            if not hmac.compare_digest(hash_token(basic[1]), client.client_secret_hash):
                return _oauth_error("invalid_client", "Invalid client_secret", status_code=401)
        elif client.token_endpoint_auth_method == "client_secret_post":
            provided_secret = params.get("client_secret", "")
            if not provided_secret or client.client_secret_hash is None:
                return _oauth_error("invalid_client", "client_secret is required", status_code=401)
            if not hmac.compare_digest(hash_token(provided_secret), client.client_secret_hash):
                return _oauth_error("invalid_client", "Invalid client_secret", status_code=401)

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
            return _oauth_error("invalid_grant", "Authorization code is invalid, expired, or used")
        if code_row.redirect_uri != redirect_uri:
            return _oauth_error("invalid_grant", "redirect_uri does not match")

        try:
            computed_challenge = _pkce_s256(code_verifier)
        except UnicodeEncodeError:
            return _oauth_error("invalid_grant", "code_verifier must be ASCII")
        if not hmac.compare_digest(computed_challenge, code_row.code_challenge):
            return _oauth_error("invalid_grant", "PKCE code_verifier mismatch")

        if await find_membership(db_session, code_row.user_id, code_row.household_id) is None:
            return _oauth_error("invalid_grant", "User is no longer a member of this household")

        active = await db_session.scalar(
            select(func.count())
            .select_from(McpToken)
            .where(McpToken.household_id == code_row.household_id, McpToken.revoked_at.is_(None))
        )
        if active is not None and active >= MAX_TOKENS_PER_HOUSEHOLD:
            return _oauth_error("invalid_grant", "Household has reached the maximum active tokens")

        plaintext, digest, prefix = new_mcp_token()
        db_session.add(
            McpToken(
                household_id=code_row.household_id,
                created_by=code_row.user_id,
                name=client.client_name[:60],
                token_hash=digest,
                token_prefix=prefix,
                created_at=now,
            )
        )
        await db_session.flush()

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
        db_session: NamedDependency[AsyncSession],
    ) -> OAuthApproveResponse:
        client = await db_session.get(McpOAuthClient, data.client_id)
        if client is None:
            raise NotFoundException("unknown_client")
        if data.redirect_uri not in client.redirect_uris:
            raise ClientException("invalid_redirect_uri")
        if await find_membership(db_session, request.user.id, data.household_id) is None:
            raise NotFoundException("household_not_found")

        now = datetime.now().astimezone()
        code = secrets.token_urlsafe(32)
        db_session.add(
            McpOAuthCode(
                code_hash=hash_token(code),
                client_id=client.client_id,
                household_id=data.household_id,
                user_id=request.user.id,
                redirect_uri=data.redirect_uri,
                code_challenge=data.code_challenge,
                scope=data.scope.strip() or "mcp",
                created_at=now,
                expires_at=now + CODE_LIFETIME,
            )
        )
        await db_session.flush()

        query: dict[str, str] = {"code": code}
        if data.state:
            query["state"] = data.state
        return OAuthApproveResponse(redirect_to=_append_query(data.redirect_uri, query))
