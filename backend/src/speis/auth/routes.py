import hmac
import time
from datetime import datetime
from typing import Annotated, Any
from urllib.parse import urlsplit

import httpx
from litestar import Controller, Request, Response, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ValidationException
from litestar.params import FromQuery, JSONBody, QueryParameter, SkipValidation
from litestar.response import Redirect
from msgspec import Meta, Struct
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics, capture_sign_in
from speis.auth import google
from speis.auth.flow import FLOW_COOKIE, FLOW_TTL_SECONDS, is_local_path, new_flow, seal, unseal
from speis.auth.sessions import (
    SESSION_COOKIE,
    create_session,
    delete_session,
    host_cookie,
    pick_locale,
    session_cookie,
    upsert_user,
)
from speis.config import Settings
from speis.domain import Locale

SIGN_IN_FAILED = "/login?error=sign_in_failed"
# Opens the household or the welcome steps.
SIGNED_IN = "/open/home"
HOMEPAGES = ("/", "/en")


def redirect_uri(settings: Settings) -> str:
    return f"{settings.public_url}/api/auth/google/callback"


class AuthController(Controller):
    path = "/auth"

    @get("/google/start", status_code=302)
    async def google_start(
        self,
        settings: NamedDependency[Settings],
        next_path: Annotated[str, QueryParameter(name="next")] = "/",
        locale: FromQuery[Locale | None] = None,
    ) -> Redirect:
        if not is_local_path(next_path):
            raise ValidationException("next must be a path on this site")
        flow = new_flow(next_path, int(time.time()), locale)
        location = google.authorization_url(
            client_id=settings.google_client_id, redirect_uri=redirect_uri(settings), flow=flow
        )
        cookie = host_cookie(FLOW_COOKIE, seal(flow, settings.cookie_secret), FLOW_TTL_SECONDS)
        return Redirect(location, cookies=[cookie])

    @get("/google/callback", status_code=302)
    async def google_callback(
        self,
        request: Request[Any, Any, State],
        settings: NamedDependency[Settings],
        db_session: NamedDependency[AsyncSession],
        analytics: NamedDependency[SkipValidation[Analytics]],
        code: FromQuery[str | None] = None,
        returned_state: Annotated[str | None, QueryParameter(name="state")] = None,
    ) -> Redirect:
        now = datetime.now().astimezone()
        cleared_flow = host_cookie(FLOW_COOKIE, "", 0)
        flow = unseal(
            request.cookies.get(FLOW_COOKIE, ""), settings.cookie_secret, int(now.timestamp())
        )
        state_matches = flow is not None and hmac.compare_digest(
            flow.state.encode(), (returned_state or "").encode()
        )
        if flow is None or not state_matches or not code:
            return Redirect(SIGN_IN_FAILED, cookies=[cleared_flow])
        try:
            async with httpx.AsyncClient(timeout=10) as http:
                identity = await google.identify(
                    http,
                    code=code,
                    flow=flow,
                    client_id=settings.google_client_id,
                    client_secret=settings.google_client_secret,
                    redirect_uri=redirect_uri(settings),
                    now=int(now.timestamp()),
                )
        except google.SignInError:
            return Redirect(SIGN_IN_FAILED, cookies=[cleared_flow])
        locale = flow.locale or pick_locale(request.headers.get("accept-language"))
        user_id, created = await upsert_user(db_session, identity, locale)
        token = create_session(db_session, user_id, now)
        capture_sign_in(
            analytics, user_id, provider="google", email=identity.email, created=created
        )
        # On a first sign-in the device keeps no account yet, so it would show the public homepage.
        target = SIGNED_IN if urlsplit(flow.next).path in HOMEPAGES else flow.next
        return Redirect(target, cookies=[session_cookie(token), cleared_flow])

    @post("/logout", status_code=204)
    async def logout(
        self, request: Request[Any, Any, State], db_session: NamedDependency[AsyncSession]
    ) -> Response[None]:
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            await delete_session(db_session, token)
        return Response(None, status_code=204, cookies=[host_cookie(SESSION_COOKIE, "", 0)])


class DevLogin(Struct):
    name: Annotated[str, Meta(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9 ]+$")]
    locale: Locale | None = None


@post("/auth/dev-login", status_code=204, include_in_schema=False)
async def dev_login(
    data: JSONBody[DevLogin],
    request: Request[Any, Any, State],
    db_session: NamedDependency[AsyncSession],
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> Response[None]:
    """Signs in as a local test user without Google. Only registered when DEV_LOGIN is on."""
    slug = data.name.strip().lower().replace(" ", "-")
    identity = google.GoogleIdentity(
        sub=f"dev:{slug}", email=f"{slug}@dev.localhost", name=data.name.strip()
    )
    locale = data.locale or pick_locale(request.headers.get("accept-language"))
    user_id, created = await upsert_user(db_session, identity, locale)
    token = create_session(db_session, user_id, datetime.now().astimezone())
    capture_sign_in(
        analytics,
        user_id,
        provider="dev",
        email=identity.email,
        created=created,
        is_test_user=True,
    )
    return Response(None, status_code=204, cookies=[session_cookie(token)])
