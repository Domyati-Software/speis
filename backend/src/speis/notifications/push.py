"""Sending pushes to the phones people signed up."""

import ipaddress
import logging
import socket
from collections.abc import Callable, Collection
from datetime import datetime
from functools import partial
from typing import Literal, Protocol
from urllib.parse import urlsplit
from uuid import UUID

import anyio.to_thread
import msgspec
from msgspec import Struct
from py_vapid import Vapid02
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import PushSubscription, User
from speis.domain import Locale
from speis.notifications.digest import Expiring, Unsure
from speis.notifications.text import (
    ForwardingRequested,
    Message,
    ReceiptArrived,
    TripStarted,
    render,
)

logger = logging.getLogger(__name__)

# A push the phone could not get within this many seconds is not worth showing any more.
TTL_SECONDS = 12 * 3600
GONE = frozenset({404, 410})
_BLOCKED_HOST_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home.arpa")

Sessions = Callable[[], AsyncSession]


def safe_push_host(endpoint: str) -> str | None:
    """The lower-case hostname of an HTTPS push endpoint on a public-looking host without
    credentials or non-default ports, or None if it could target internal/loopback services."""
    try:
        parsed = urlsplit(endpoint)
        port = parsed.port
    except ValueError:
        return None
    if parsed.scheme != "https" or parsed.username is not None or parsed.password is not None:
        return None
    if port not in (None, 443):
        return None
    host = (parsed.hostname or "").rstrip(".").lower()
    if not host or "." not in host or host.endswith(_BLOCKED_HOST_SUFFIXES):
        return None
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return host
    return None


def _resolves_to_public_ips(host: str, port: int = 443) -> bool:
    """True when `host` resolves and every address is globally routable (not loopback, private,
    link-local, multicast, or reserved)."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        return False
    if not infos:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return False
        if not ip.is_global:
            return False
    return True


class Push(Struct, frozen=True):
    """What the service worker shows. `tag` replaces an older push with the same tag."""

    title: str
    body: str
    url: str
    tag: str
    badge: int | None = None


def message_badge(message: Message) -> int | None:
    """The app icon badge count this push implies, or None when it leaves the badge alone."""
    match message:
        case Expiring(count=count) | ReceiptArrived(count=count):
            return count
        case Unsure() | ForwardingRequested() | TripStarted():
            return None


def message_push(message: Message, url: str, tag: str) -> Callable[[Locale], Push]:
    """The push that says `message` in a recipient's language."""

    def push(locale: Locale) -> Push:
        title, body = render(message, locale)
        return Push(title=title, body=body, url=url, tag=tag, badge=message_badge(message))

    return push


PushResult = Literal["sent", "gone", "failed"]


class PushSender(Protocol):
    """Delivers one push to one phone. "gone" means the push service no longer knows it."""

    async def __call__(self, subscription: PushSubscription, push: Push) -> PushResult: ...


class WebPush:
    """The real sender, through the browser vendor's push service."""

    def __init__(self, private_key: str, subject: str) -> None:
        self.vapid = Vapid02.from_string(private_key)
        # Strict VAPID wants an https or mailto subject, and PUBLIC_URL is http on localhost.
        self.vapid.conf = {"no-strict": True}
        self.subject = subject

    async def __call__(self, subscription: PushSubscription, push: Push) -> PushResult:
        host = safe_push_host(subscription.endpoint)
        if host is None:
            logger.warning("Refused push to unsafe endpoint %s", subscription.endpoint)
            return "failed"
        if not await anyio.to_thread.run_sync(_resolves_to_public_ips, host):
            logger.warning("Refused push to non-public host %s", host)
            return "failed"
        send = partial(
            webpush,
            subscription_info={
                "endpoint": subscription.endpoint,
                "keys": {"p256dh": subscription.p256dh, "auth": subscription.auth},
            },
            data=msgspec.json.encode(push).decode(),
            vapid_private_key=self.vapid,
            vapid_claims={"sub": self.subject},
            ttl=TTL_SECONDS,
            timeout=10,
        )
        try:
            await anyio.to_thread.run_sync(send)
        except WebPushException as error:
            if error.status_code in GONE:
                return "gone"
            logger.warning("Push to %s failed: %s", subscription.endpoint, error)
            return "failed"
        except Exception:
            logger.exception("Push to %s failed", subscription.endpoint)
            return "failed"
        return "sent"


class Notice(Struct, frozen=True):
    """A push to send once the request's changes are committed."""

    user_ids: list[UUID]
    message: Message
    url: str
    tag: str


async def push_quietly(sessions: Sessions, notice: Notice, sender: PushSender) -> None:
    """Sends a notice from a background task, where a failed push must not fail anything."""
    try:
        await push_to_users(
            sessions, notice.user_ids, message_push(notice.message, notice.url, notice.tag), sender
        )
    except Exception:
        logger.exception("Pushing %s failed", notice.tag)


async def push_to_users(
    sessionmaker: Sessions,
    user_ids: Collection[UUID],
    push: Callable[[Locale], Push],
    sender: PushSender,
) -> None:
    """Sends each user the push in their language, to every phone they signed up. A phone the
    push service no longer knows is deleted, and a failed send is dropped."""
    async with sessionmaker() as db:
        rows = list(
            await db.execute(
                select(PushSubscription, User.locale)
                .join(User, User.id == PushSubscription.user_id)
                .where(PushSubscription.user_id.in_(user_ids))
            )
        )
    results = {s.id: await sender(s, push(locale)) for s, locale in rows}
    gone = [id for id, result in results.items() if result == "gone"]
    sent = [id for id, result in results.items() if result == "sent"]
    if not gone and not sent:
        return
    async with sessionmaker() as db, db.begin():
        if gone:
            await db.execute(delete(PushSubscription).where(PushSubscription.id.in_(gone)))
        if sent:
            await db.execute(
                update(PushSubscription)
                .where(PushSubscription.id.in_(sent))
                .values(last_sent_at=datetime.now().astimezone())
            )
