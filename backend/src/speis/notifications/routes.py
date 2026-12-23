from typing import Annotated, Any

from litestar import Controller, Request, delete, get, put
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, ValidationException
from litestar.params import JSONBody, SkipValidation
from msgspec import Meta, Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics
from speis.config import Settings
from speis.db.models import PushSubscription, User
from speis.notifications.push import safe_push_host

Endpoint = Annotated[str, Meta(pattern=r"^https://", max_length=2048)]
Key = Annotated[str, Meta(min_length=1, max_length=256)]
MAX_SUBSCRIPTIONS = 20


class PushKey(Struct):
    key: str


class SubscriptionKeys(Struct):
    p256dh: Key
    auth: Key


class NewSubscription(Struct):
    """The browser's `PushSubscription.toJSON()`."""

    endpoint: Endpoint
    keys: SubscriptionKeys


class OldSubscription(Struct):
    endpoint: Endpoint


@get("/push/key")
async def push_key(settings: NamedDependency[Settings]) -> PushKey:
    """The `applicationServerKey` a phone signs up with. Only registered when push is on."""
    assert settings.vapid_public_key is not None
    return PushKey(key=settings.vapid_public_key)


class PushSubscriptionController(Controller):
    """The phones that receive the caller's pushes."""

    path = "/me/push-subscriptions"

    @put("", status_code=204)
    async def sign_up(
        self,
        data: JSONBody[NewSubscription],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
        analytics: NamedDependency[SkipValidation[Analytics]],
    ) -> None:
        """Signing up again updates the keys. An endpoint another person signed up moves to the
        caller, since the last person signed in on a browser owns it."""
        if safe_push_host(data.endpoint) is None:
            raise ValidationException("Push endpoint must be a public HTTPS host")
        await db_session.execute(
            select(User.id).where(User.id == request.user.id).with_for_update()
        )
        already_own = await db_session.scalar(
            select(PushSubscription.id).where(
                PushSubscription.user_id == request.user.id,
                PushSubscription.endpoint == data.endpoint,
            )
        )
        if already_own is None:
            count = await db_session.scalar(
                select(func.count())
                .select_from(PushSubscription)
                .where(PushSubscription.user_id == request.user.id)
            )
            if (count or 0) >= MAX_SUBSCRIPTIONS:
                raise ClientException("too_many_subscriptions", status_code=409)
        fields = {"user_id": request.user.id, "p256dh": data.keys.p256dh, "auth": data.keys.auth}
        await db_session.execute(
            insert(PushSubscription)
            .values(endpoint=data.endpoint, **fields)
            .on_conflict_do_update(index_elements=[PushSubscription.endpoint], set_=fields)
        )
        if already_own is None:
            analytics.capture(str(request.user.id), "push_enabled")

    @delete("")
    async def sign_off(
        self,
        data: JSONBody[OldSubscription],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Only the caller's own. One that is gone, or another person's, answers the same."""
        await db_session.execute(
            sql_delete(PushSubscription).where(
                PushSubscription.user_id == request.user.id,
                PushSubscription.endpoint == data.endpoint,
            )
        )
