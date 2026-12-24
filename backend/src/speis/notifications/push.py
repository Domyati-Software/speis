"""Sending pushes to the phones people signed up."""

import ipaddress
import logging
import socket
from collections.abc import Callable, Collection
from datetime import UTC, datetime
from functools import partial
from typing import Any, Literal, Protocol
from urllib.parse import urlsplit
from uuid import UUID

import anyio.to_thread
import msgspec
import requests
import urllib3
from msgspec import Struct
from py_vapid import Vapid02
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import PushSubscription, User
from speis.domain import Locale
from speis.notifications.digest import Check, Expiring
from speis.notifications.text import (
    CheckWithExpiry,
    FirstCheckDue,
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
    if (
        not host
        or "." not in host
        or host.endswith(_BLOCKED_HOST_SUFFIXES)
        or not host.isascii()
        or any(not (c.isalnum() or c in ".-") for c in host)
    ):
        return None
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return host
    return None


def _public_address(host: str) -> str | None:
    try:
        addresses = [
            ipaddress.ip_address(info[4][0])
            for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        ]
    except (OSError, ValueError):
        return None
    if not addresses or any(not ip.is_global or ip.is_multicast for ip in addresses):
        return None
    return str(addresses[0])


class _PushSession(requests.Session):
    """Connect only to the checked IP, keeping the service name for TLS and Host."""

    def __init__(self, host: str, address: str) -> None:
        super().__init__()
        self.host = host
        self.address = address
        self.trust_env = False

    def send(self, request: requests.PreparedRequest, **kwargs: Any) -> requests.Response:
        if not request.url or safe_push_host(request.url) != self.host:
            raise ValueError("Unexpected push destination")
        if not isinstance(request.body, bytes):
            raise ValueError("Expected an encrypted push body")
        headers = {
            k: v.decode("latin-1") if isinstance(v, bytes) else v
            for k, v in request.headers.items()
        }
        with urllib3.HTTPSConnectionPool(
            self.address,
            port=443,
            server_hostname=self.host,
            assert_hostname=self.host,
            cert_reqs="CERT_REQUIRED",
        ) as pool:
            result = pool.urlopen(
                "POST",
                request.path_url,
                body=request.body,
                headers={**headers, "Host": self.host},
                timeout=kwargs["timeout"],
                redirect=False,
                retries=False,
                preload_content=False,
            )
            # pywebpush only needs the status. Never retain or log provider response bodies.
            response = requests.Response()
            response.status_code = result.status
            result.close()
            return response


class Push(Struct, frozen=True):
    """What the service worker shows. `tag` replaces an older push with the same tag."""

    title: str
    body: str
    url: str
    tag: str
    badge: int | None = None
    # When the push stops being worth showing. It goes out with no more time than is left, and
    # the service worker drops it if it arrives later.
    deadline: datetime | None = None
    # Explicit silence preference for the service worker; None lets it use its default.
    silent: bool | None = None


def message_badge(message: Message) -> int | None:
    """The app icon badge count this push implies, or None when it leaves the badge alone."""
    match message:
        case ReceiptArrived(automatic=True):
            return None
        case (
            Expiring(count=count)
            | ReceiptArrived(count=count)
            | CheckWithExpiry(expiring=Expiring(count=count))
        ):
            return count
        case Check() | ForwardingRequested() | TripStarted() | FirstCheckDue():
            return None


def message_push(
    message: Message,
    url: str,
    tag: str,
    deadline: datetime | None = None,
    *,
    silent: bool | None = None,
) -> Callable[[Locale], Push]:
    """The push that says `message` in a recipient's language."""

    def push(locale: Locale) -> Push:
        title, body = render(message, locale)
        badge = message_badge(message)
        return Push(
            title=title,
            body=body,
            url=url,
            tag=tag,
            badge=badge,
            deadline=deadline,
            silent=silent,
        )

    return push


# "expired": the push's deadline passed before it could go out.
PushResult = Literal["sent", "gone", "failed", "expired"]


def seconds_left(push: Push) -> int:
    """How long the push service may keep the push: until its deadline, at most TTL_SECONDS."""
    if push.deadline is None:
        return TTL_SECONDS
    return min(TTL_SECONDS, int((push.deadline - datetime.now(UTC)).total_seconds()))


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
            logger.warning("Refused push to unsafe endpoint")
            return "failed"
        address = await anyio.to_thread.run_sync(_public_address, host)
        if address is None:
            logger.warning("Refused push to non-public host")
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
            timeout=10,
        )

        def deliver(session: _PushSession) -> bool:
            # Right before the request, after the address lookup and the wait for a thread.
            seconds = seconds_left(push)
            if seconds <= 0:
                return False
            send(ttl=seconds, requests_session=session)
            return True

        try:
            with _PushSession(host, address) as session:
                if not await anyio.to_thread.run_sync(deliver, session):
                    logger.info("Dropped a push whose deadline passed")
                    return "expired"
        except WebPushException as error:
            if error.status_code in GONE:
                return "gone"
            logger.warning("Push failed with status %s", error.status_code)
            return "failed"
        except Exception as error:
            logger.warning("Push failed (%s)", type(error).__name__)
            return "failed"
        return "sent"


class Notice(Struct, frozen=True):
    """A push to send once the request's changes are committed."""

    user_ids: list[UUID]
    message: Message
    url: str
    tag: str
    silent: bool | None = None


async def push_quietly(sessions: Sessions, notice: Notice, sender: PushSender) -> None:
    """Sends a notice from a background task, where a failed push must not fail anything."""
    try:
        await push_to_users(
            sessions,
            notice.user_ids,
            message_push(notice.message, notice.url, notice.tag, silent=notice.silent),
            sender,
        )
    except Exception as error:
        logger.error("Sending a push failed (%s)", type(error).__name__)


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
