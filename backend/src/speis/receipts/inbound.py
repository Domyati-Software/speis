import asyncio
import email
import email.policy
import hmac
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Annotated, Literal, assert_never
from uuid import UUID
from zoneinfo import ZoneInfo

import anyio
from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar import Controller, Litestar, Request, Response, delete, get, post
from litestar.background_tasks import BackgroundTask, BackgroundTasks
from litestar.di import NamedDependency
from litestar.exceptions import (
    ClientException,
    NotAuthorizedException,
    NotFoundException,
    ServiceUnavailableException,
)
from litestar.params import FromPath, HeaderParameter, JSONBody, SkipValidation
from msgspec import Meta, Struct
from sqlalchemy import ColumnElement, Select, func, or_, select, update
from sqlalchemy import delete as sql_delete
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.analytics import Analytics, capture_receipt_imported
from speis.auth.origin import SKIP_ORIGIN_CHECK
from speis.config import Settings
from speis.db.models import (
    EbonImport,
    FailedReceiptMail,
    ForwardingConfirmation,
    Household,
    Membership,
    ReceiptMailbox,
    User,
    WaitingReceipt,
)
from speis.households.service import checked_actor, lock_member_household
from speis.notifications.push import Notice, PushSender, Sessions, push_quietly
from speis.notifications.text import ForwardingRequested, ReceiptArrived
from speis.receipts import collect
from speis.receipts.authorizations import (
    authorized_senders,
    matching_sender_ids,
    purge_confirmations,
    sender_ids,
)
from speis.receipts.automatic import RECOVERY, receive_ebon
from speis.receipts.collect import Collector
from speis.receipts.lines import NotAReceipt
from speis.receipts.mail import (
    ADDRESS_PATTERN,
    SERVICE_LABELS,
    forwarding_confirmation,
    new_address,
    receipt_pdfs,
    recipient_domain,
    recipient_local_part,
    verified_senders,
)
from speis.receipts.routes import KEEP_WAITING, MAX_BYTES, READER_UNAVAILABLE, read_pdf_receipt
from speis.receipts.shortcut import (
    MAX_SHORTCUT_BYTES,
    SECRET_PATTERN,
    new_shortcut_token,
    parse_shortcut_receipt,
)
from speis.receipts.stores import STORE_NAMES, ReceiptTooLarge, StoreReceipt
from speis.receipts.waiting import keep_waiting, summary, upload_digest
from speis.receipts.waiting_photos import expire_photos

# The mail worker rejects bigger mail before it gets here.
MAX_MAIL_BYTES = 5 * 1024 * 1024
MAX_DAILY_SHORTCUT_RECEIPTS = 30
CLEANUP_SECONDS = 60 * 60
CLEANUP_RETRY_SECONDS = 60

logger = logging.getLogger(__name__)


class ReceiptAddress(Struct):
    address: str


def _receipt_address(settings: Settings, local_part: str) -> ReceiptAddress:
    if settings.email_ingest_mail_domain is None:
        raise NotFoundException()
    return ReceiptAddress(f"{local_part}@{settings.email_ingest_mail_domain}")


class ReceiptAddressController(Controller):
    """The address that receives the household's receipt mail. 404 while receipts by email is
    not configured."""

    path = "/receipt-address"

    @get("")
    async def show(
        self,
        household_id: FromPath[UUID],
        settings: NamedDependency[Settings],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> ReceiptAddress:
        """Made on first view. Only then is the row locked, so two first views make one."""
        household = await db_session.get_one(Household, household_id)
        if household.receipt_address is None:
            household, _ = await lock_member_household(db_session, household_id, membership.user_id)
        if household.receipt_address is None:
            household.receipt_address = new_address()
        return _receipt_address(settings, household.receipt_address)

    @post("", status_code=200)
    async def replace(
        self,
        household_id: FromPath[UUID],
        settings: NamedDependency[Settings],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> ReceiptAddress:
        """A new address. Mail to the old one is dropped from now on."""
        household, _ = await lock_member_household(db_session, household_id, membership.user_id)
        household.receipt_address = address = new_address()
        await db_session.execute(
            sql_delete(ForwardingConfirmation).where(
                ForwardingConfirmation.household_id == household_id
            )
        )
        return _receipt_address(settings, address)


class ReceiptShortcutLink(Struct):
    url: str
    icloud_url: str | None


async def _shortcut_link(
    db: AsyncSession, membership: Membership, settings: Settings, *, rotate: bool
) -> ReceiptShortcutLink:
    if rotate or membership.shortcut_token is None:
        # Refresh after locking so simultaneous first views share the same token.
        membership = checked_actor(
            await db.get(
                Membership,
                (membership.user_id, membership.household_id),
                with_for_update=True,
                populate_existing=True,
            )
        )
        if rotate or membership.shortcut_token is None:
            membership.shortcut_token = new_shortcut_token()
    return ReceiptShortcutLink(
        f"{settings.public_url}/api/inbound/{membership.shortcut_token}/receipt",
        settings.shortcut_icloud_url,
    )


class ReceiptShortcutController(Controller):
    """The caller's personal receipt shortcut in this household."""

    path = "/receipt-shortcut"

    @get("")
    async def show(
        self,
        settings: NamedDependency[Settings],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> ReceiptShortcutLink:
        return await _shortcut_link(db_session, membership, settings, rotate=False)

    @post("", status_code=200)
    async def replace(
        self,
        settings: NamedDependency[Settings],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> ReceiptShortcutLink:
        return await _shortcut_link(db_session, membership, settings, rotate=True)


class ForwardingRequest(Struct):
    id: UUID
    # The key of the mail service, such as `gmail` or `yahoo`.
    service: str
    requester: str
    link: str
    code: str | None
    received_at: datetime


class ForwardingConfirmationController(Controller):
    """Mail services that ask, before a member's mailbox forwards to the receipt address, for a
    click on a link in a mail to that address. Speis shows the link to the household."""

    path = "/forwarding-confirmations"

    @get("")
    async def list_requests(
        self, household_id: FromPath[UUID], db_session: NamedDependency[AsyncSession]
    ) -> list[ForwardingRequest]:
        """Newest first."""
        rows = await db_session.scalars(
            select(ForwardingConfirmation)
            .join(Household, Household.id == ForwardingConfirmation.household_id)
            .where(
                Household.id == household_id,
                ForwardingConfirmation.destination == Household.receipt_address,
                ForwardingConfirmation.requester.in_(authorized_senders(household_id)),
                ForwardingConfirmation.received_at > func.now() - KEEP_WAITING,
            )
            .order_by(ForwardingConfirmation.received_at.desc(), ForwardingConfirmation.id)
        )
        return [
            ForwardingRequest(
                row.id, row.service, row.requester, row.link, row.code, row.received_at
            )
            for row in rows
        ]

    @delete("/{confirmation_id:uuid}", status_code=204)
    async def done(
        self,
        household_id: FromPath[UUID],
        confirmation_id: FromPath[UUID],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Gone for everyone. One that is already gone answers the same."""
        await lock_member_household(db_session, household_id, membership.user_id)
        await db_session.execute(
            sql_delete(ForwardingConfirmation).where(
                ForwardingConfirmation.id == confirmation_id,
                ForwardingConfirmation.household_id == household_id,
            )
        )


# A household's other mailboxes, of all its members together.
MAX_MAILBOXES = 5
MailboxAddress = Annotated[str, Meta(pattern=f"^{ADDRESS_PATTERN}$", max_length=254)]


class NewMailbox(Struct):
    address: MailboxAddress


class ReceiptMailboxController(Controller):
    """The caller's other mailboxes, such as one at web.de or iCloud, whose mail counts as
    theirs at the receipt address. A member signs in with Google, and their eBons may go
    elsewhere. Each member sees and changes only their own."""

    path = "/receipt-mailboxes"

    @get("")
    async def list_mailboxes(
        self, membership: NamedDependency[Membership], db_session: NamedDependency[AsyncSession]
    ) -> list[str]:
        """Sorted."""
        return list(await db_session.scalars(_own_mailboxes(membership)))

    @post("", status_code=200)
    async def add(
        self,
        data: JSONBody[NewMailbox],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> list[str]:
        """Adding one twice keeps one. Answers with the caller's mailboxes, and 409 when the
        household already has MAX_MAILBOXES. The household row is locked, so two adds at once
        count each other."""
        await lock_member_household(db_session, membership.household_id, membership.user_id)
        address = data.address.lower()
        mailboxes = list(await db_session.scalars(_own_mailboxes(membership)))
        if address in mailboxes:
            return mailboxes
        in_household = await db_session.scalar(
            select(func.count())
            .select_from(ReceiptMailbox)
            .where(ReceiptMailbox.household_id == membership.household_id)
        )
        if (in_household or 0) >= MAX_MAILBOXES:
            raise ClientException("too_many_mailboxes", status_code=409)
        db_session.add(
            ReceiptMailbox(
                user_id=membership.user_id, household_id=membership.household_id, address=address
            )
        )
        return sorted([*mailboxes, address])

    @delete("/{address:str}", status_code=200)
    async def remove(
        self,
        address: FromPath[str],
        membership: NamedDependency[Membership],
        db_session: NamedDependency[AsyncSession],
    ) -> list[str]:
        """One that is already gone answers the same. Answers with the caller's mailboxes."""
        await lock_member_household(db_session, membership.household_id, membership.user_id)
        await db_session.execute(
            sql_delete(ReceiptMailbox).where(
                *_own(membership), ReceiptMailbox.address == address.lower()
            )
        )
        await purge_confirmations(db_session, membership.household_id)
        return list(await db_session.scalars(_own_mailboxes(membership)))


def _own(membership: Membership) -> tuple[ColumnElement[bool], ...]:
    return (
        ReceiptMailbox.user_id == membership.user_id,
        ReceiptMailbox.household_id == membership.household_id,
    )


def _own_mailboxes(membership: Membership) -> Select[str]:
    return select(ReceiptMailbox.address).where(*_own(membership)).order_by(ReceiptMailbox.address)


@dataclass(frozen=True)
class _Outcome:
    """What became of one mail: the line the route logs for it, with its fields, and the push
    to send, if any."""

    summary: str
    fields: dict[str, object] = field(default_factory=dict)
    notice: Notice | None = None
    added: tuple[Notice, ...] = ()


def _dropped(reason: str, **fields: object) -> _Outcome:
    """A mail that reached Speis and is thrown away, and why."""
    return _Outcome(f"Dropped receipt mail: {reason}", {"reason": reason, **fields})


@post(
    "/inbound/receipts",
    status_code=204,
    request_max_body_size=MAX_MAIL_BYTES,
    include_in_schema=False,
    opt={SKIP_ORIGIN_CHECK: True},
)
async def inbound_receipts(
    request: Request,
    recipient: Annotated[str, HeaderParameter(name="X-Speis-To")],
    envelope_from: Annotated[str, HeaderParameter(name="X-Speis-From")],
    settings: NamedDependency[Settings],
    db_session: NamedDependency[AsyncSession],
    # Litestar cannot check a Protocol or a Callable.
    push: NamedDependency[SkipValidation[PushSender | None]],
    sessions: NamedDependency[SkipValidation[Sessions]],
    collector: NamedDependency[SkipValidation[Collector | None]],
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> Response[None]:
    """A raw mail from the Cloudflare Email Worker. Each PDF receipt it carries waits for review
    in the household that owns the recipient address, when a member sent it or a member's
    mailbox forwarded it. A mail service's request to confirm a member's forwarding waits for
    the household too. Failed member mail keeps only a reason and time.
    Other mail stores nothing. The 204 tells nothing about addresses or members.
    Speis never replies to a mail.
    A temporary reader outage returns 503 so the worker can retry.

    Waiting receipts push every member of the household, and a confirmation pushes the member
    whose mailbox asks. The push goes out after the session commits and the 204 is sent, so a
    mail that was not kept pushes nobody and a slow push service never holds up the answer."""
    expected = f"Bearer {settings.email_ingest_secret}".encode()
    given = request.headers.get("authorization", "").encode()
    if settings.email_ingest_secret is None or not hmac.compare_digest(expected, given):
        raise NotAuthorizedException()
    outcome = await _take_mail(
        request, recipient, envelope_from, settings, db_session, collector, push, analytics
    )
    logger.info("%s", outcome.summary, extra=outcome.fields)
    notices = list(outcome.added)
    if outcome.notice:
        notices.append(outcome.notice)
    if not notices or push is None:
        return Response(None, status_code=204)
    return Response(
        None,
        status_code=204,
        background=BackgroundTasks(
            [BackgroundTask(push_quietly, sessions, notice, push) for notice in notices]
        ),
    )


class ShortcutReceiptResult(Struct):
    id: UUID
    store: str
    lines: int
    message: str


type ShortcutErrorCode = Literal["unreadable_receipt", "receipt_too_large", "daily_limit_reached"]


class ShortcutError(Struct):
    detail: ShortcutErrorCode
    message: str


def _shortcut_error(code: ShortcutErrorCode, *, german: bool) -> Response[ShortcutError]:
    match code:
        case "unreadable_receipt":
            status = 422
            en = "Couldn't read this receipt, try a sharper photo."
            de = "Der Kassenbon konnte nicht gelesen werden. Versuch ein schärferes Foto."
        case "receipt_too_large":
            status = 413
            en = "This receipt is too large."
            de = "Dieser Kassenbon ist zu groß."
        case "daily_limit_reached":
            status = 429
            en = "Daily receipt limit reached. Try again tomorrow."
            de = "Tageslimit für Kassenbons erreicht. Versuch es morgen wieder."
        case _:
            assert_never(code)
    return Response(ShortcutError(code, de if german else en), status_code=status)


def is_german(accept_language: str | None) -> bool:
    """True when the primary language tag in `Accept-Language` starts with `de`."""
    if not accept_language:
        return False
    primary = accept_language.split(",", 1)[0].split(";", 1)[0].strip().lower()
    return primary == "de" or primary.startswith(("de-", "de_"))


def accepted_message(lines: int, *, german: bool) -> str:
    if german:
        if lines == 1:
            return "1 Zeile wartet in Speis zur Prüfung."
        return f"{lines} Zeilen warten in Speis zur Prüfung."
    if lines == 1:
        return "1 line is waiting in Speis for review."
    return f"{lines} lines are waiting in Speis for review."


async def _receipt_notice(
    db: AsyncSession, household_id: UUID, first: StoreReceipt, count: int, push: PushSender | None
) -> Notice | None:
    if push is None:
        return None
    timezone = await db.scalar(select(Household.timezone).where(Household.id == household_id))
    today = datetime.now(ZoneInfo(timezone or "Europe/Berlin")).date()
    user_ids = list(
        await db.scalars(
            select(Membership.user_id)
            .join(User, User.id == Membership.user_id)
            .where(
                Membership.household_id == household_id,
                Membership.notify_receipts.is_(True),
                or_(User.reminders_paused_until.is_(None), User.reminders_paused_until < today),
            )
        )
    )
    if not user_ids:
        return None
    return Notice(
        user_ids=user_ids,
        message=ReceiptArrived(
            count=count, store=STORE_NAMES.get(first.store), items=len(first.lines)
        ),
        url=f"/h/{household_id}/add",
        tag=f"receipt:{household_id}",
    )


@post(
    "/inbound/{secret:str}/receipt",
    status_code=201,
    request_max_body_size=MAX_SHORTCUT_BYTES,
    include_in_schema=False,
    opt={SKIP_ORIGIN_CHECK: True},
)
async def inbound_shortcut_receipt(
    request: Request,
    secret: FromPath[str],
    db_session: NamedDependency[AsyncSession],
    push: NamedDependency[SkipValidation[PushSender | None]],
    sessions: NamedDependency[SkipValidation[Sessions]],
    analytics: NamedDependency[SkipValidation[Analytics]],
) -> Response[ShortcutReceiptResult] | Response[ShortcutError] | Response[bytes]:
    """Authenticate the member before reading the body, then recheck before saving."""
    if not SECRET_PATTERN.fullmatch(secret):
        return Response(b"", status_code=404)
    destination = select(Membership.household_id, Membership.user_id).where(
        Membership.shortcut_token == secret
    )
    member = (await db_session.execute(destination)).one_or_none()
    if member is None:
        return Response(b"", status_code=404)
    household_id, user_id = member
    german = is_german(request.headers.get("accept-language"))
    try:
        raw = await request.body()
        receipt = parse_shortcut_receipt(raw)
    except ClientException as error:
        if error.status_code != 413:
            raise
        return _shortcut_error("receipt_too_large", german=german)
    except ReceiptTooLarge:
        return _shortcut_error("receipt_too_large", german=german)
    except NotAReceipt:
        return _shortcut_error("unreadable_receipt", german=german)

    # Serialize the quota with other arrivals, then hold the member lock against rotation.
    household = await db_session.scalar(
        select(Household.id).where(Household.id == household_id).with_for_update()
    )
    current = destination.where(
        Membership.household_id == household_id, Membership.user_id == user_id
    ).with_for_update()
    if household is None or await db_session.scalar(current) is None:
        return Response(b"", status_code=404)
    recent = await db_session.scalar(
        select(func.count())
        .select_from(WaitingReceipt)
        .where(
            WaitingReceipt.household_id == household_id,
            WaitingReceipt.received_at > func.now() - timedelta(days=1),
        )
    )
    if (recent or 0) >= MAX_DAILY_SHORTCUT_RECEIPTS:
        return _shortcut_error("daily_limit_reached", german=german)
    kept, new = await keep_waiting(
        db_session, household_id, receipt, via="shortcut", upload=upload_digest([raw])
    )
    saved = summary(kept)
    # A receipt sent again already waits: it is neither imported nor announced twice.
    notice = None
    if new:
        capture_receipt_imported(
            analytics,
            user_id,
            household_id,
            kind="shortcut",
            store=saved.store,
            item_count=saved.lines,
        )
        notice = await _receipt_notice(db_session, household_id, receipt, 1, push)
    logger.info(
        "Kept shortcut receipt: %s (%d lines)",
        saved.store,
        saved.lines,
        extra={"household_id": household_id},
    )
    result = ShortcutReceiptResult(
        saved.id, saved.store, saved.lines, accepted_message(saved.lines, german=german)
    )
    if notice is None or push is None:
        return Response(result, status_code=201)
    return Response(
        result,
        status_code=201,
        background=BackgroundTask(push_quietly, sessions, notice, push),
    )


async def _read_mail_pdf(
    household_id: UUID,
    content: bytes,
    collector: Collector | None,
    deadline: float,
) -> tuple[StoreReceipt, UUID | None] | str:
    if len(content) > MAX_BYTES:
        return f"too_large ({len(content)} bytes)"
    try:
        return await read_pdf_receipt(
            content, household_id, collector, kind="email", deadline=deadline
        )
    except (ClientException, ServiceUnavailableException) as error:
        return str(error.detail)


async def _take_mail(
    request: Request,
    recipient: str,
    envelope_from: str,
    settings: Settings,
    db_session: AsyncSession,
    collector: Collector | None,
    push: PushSender | None,
    analytics: Analytics,
) -> _Outcome:
    local_part = recipient_local_part(recipient, settings.email_ingest_mail_domain or "")
    if local_part is None:
        return _dropped(
            "recipient is in another domain", recipient_domain=recipient_domain(recipient)
        )
    household_id = await db_session.scalar(
        select(Household.id).where(Household.receipt_address == local_part)
    )
    if household_id is None:
        # The address itself stays out of the log: it is what lets mail into a household.
        return _dropped("no household has this address, or it was replaced")
    message = email.message_from_bytes(await request.body(), policy=email.policy.default)
    members = set(await db_session.scalars(authorized_senders(household_id)))
    senders = verified_senders(message, envelope_from)
    if senders.isdisjoint(members):
        confirmation = forwarding_confirmation(message, senders, members)
        if confirmation is None:
            return _dropped(
                "no verified sender is a member or a member's mailbox",
                household_id=household_id,
            )
        if not await _mail_arrived(db_session, household_id, local_part, {confirmation.requester}):
            return _dropped("forwarding authorization expired")
        fields = {
            "destination": local_part,
            "service": confirmation.service,
            "link": confirmation.link,
            "code": confirmation.code,
            "received_at": func.now(),
        }
        await db_session.execute(
            insert(ForwardingConfirmation)
            .values(household_id=household_id, requester=confirmation.requester, **fields)
            .on_conflict_do_update(constraint="uq_forwarding_confirmations_requester", set_=fields)
        )
        requesters = await db_session.scalars(sender_ids(household_id, confirmation.requester))
        notice = Notice(
            user_ids=list(requesters),
            message=ForwardingRequested(service=SERVICE_LABELS[confirmation.service]),
            url=f"/h/{household_id}/settings",
            tag=f"forwarding:{household_id}",
        )
        return _Outcome(
            f"Kept receipt mail: a {confirmation.service} forwarding confirmation",
            {"household_id": household_id},
            notice,
        )
    pdfs = receipt_pdfs(message)
    parsed: list[tuple[StoreReceipt, UUID | None, bytes]] = []
    # Why each PDF was not kept, in order, such as `unsupported_receipt` for a store layout no
    # parser knows.
    refused: list[str] = []
    if pdfs:
        deadline = anyio.current_time() + collect.READ_SECONDS
        async with asyncio.TaskGroup() as tasks:
            reads = [
                tasks.create_task(_read_mail_pdf(household_id, content, collector, deadline))
                for content in pdfs
            ]
        for content, task in zip(pdfs, reads, strict=True):
            result = task.result()
            if isinstance(result, str):
                refused.append(result)
                continue
            parsed.append((*result, upload_digest([content])))
        if READER_UNAVAILABLE in refused:
            # A 204 would drop a receipt that nobody has read. Keep nothing and fail the mail.
            raise ServiceUnavailableException(READER_UNAVAILABLE)
    # Parsing can take seconds. Never hold a household write lock during that work.
    owner_ids = await _mail_arrived(db_session, household_id, local_part, senders)
    if not owner_ids:
        return _dropped("receipt authorization expired")
    if not parsed:
        db_session.add(
            FailedReceiptMail(household_id=household_id, reason="unreadable" if pdfs else "no_pdf")
        )
    if not pdfs:
        return _dropped(
            "the mail carries no PDF",
            household_id=household_id,
            parts=sorted({part.get_content_type() for part in message.walk()}),
        )
    arrived: list[StoreReceipt] = []
    waiting: list[StoreReceipt] = []
    added: list[Notice] = []
    home = await db_session.get_one(Household, household_id)
    recipients: dict[tuple[bool, bool], list[UUID]] | None = None
    for receipt, capture_id, upload in parsed:
        arrival = await receive_ebon(db_session, home, receipt, capture_id, upload, owner_ids[0])
        if arrival is None:
            continue
        arrived.append(receipt)
        if not arrival.units:
            waiting.append(receipt)
        elif push:
            if recipients is None:
                today = datetime.now(ZoneInfo(home.timezone)).date()
                rows = await db_session.execute(
                    select(
                        Membership.user_id,
                        Membership.show_after_shop,
                        Membership.receipt_push_silent,
                    )
                    .join(User, User.id == Membership.user_id)
                    .where(
                        Membership.household_id == household_id,
                        Membership.notify_receipts.is_(True),
                        or_(
                            User.reminders_paused_until.is_(None),
                            User.reminders_paused_until < today,
                        ),
                    )
                )
                recipients = {}
                for uid, show_after_shop, receipt_push_silent in rows:
                    recipients.setdefault((show_after_shop, receipt_push_silent), []).append(uid)
            for (show_after_shop, receipt_push_silent), user_ids in recipients.items():
                added.append(
                    Notice(
                        user_ids,
                        ReceiptArrived(
                            1,
                            STORE_NAMES[receipt.store],
                            arrival.units,
                            automatic=True,
                            replaced=arrival.replaced if show_after_shop else None,
                        ),
                        f"/h/{household_id}/",
                        f"ebon:{arrival.receipt_id}",
                        silent=receipt_push_silent,
                    )
                )
    if not parsed:
        return _dropped(
            f"no PDF is a readable receipt: {', '.join(refused)}",
            household_id=household_id,
            refused=refused,
        )
    # A mail delivered again, or the same PDF twice, counts and announces only what is new.
    if len(owner_ids) == 1:
        for receipt in arrived:
            capture_receipt_imported(
                analytics,
                owner_ids[0],
                household_id,
                kind="email",
                store=receipt.store,
                item_count=len(receipt.lines),
            )
    notice = (
        await _receipt_notice(db_session, household_id, waiting[0], len(waiting), push)
        if waiting
        else None
    )
    kept = ", ".join(f"{receipt.store} ({len(receipt.lines)} lines)" for receipt, _, _ in parsed)
    refused_part = f"; not kept: {', '.join(refused)}" if refused else ""
    return _Outcome(
        f"Kept receipt mail: {kept}{refused_part}",
        {"household_id": household_id, "refused": refused},
        notice,
        tuple(added),
    )


async def _mail_arrived(
    db: AsyncSession, household_id: UUID, local_part: str, senders: set[str]
) -> list[UUID] | None:
    """Recheck the destination and senders under the same lock as rotation and removal."""
    household = await db.scalar(
        select(Household).where(Household.id == household_id).with_for_update()
    )
    if household is None or household.receipt_address != local_part:
        return None
    owner_ids = list(await db.scalars(matching_sender_ids(household_id, senders)))
    if not owner_ids:
        return None
    if household.receipt_mail_at is None:
        household.receipt_mail_at = datetime.now().astimezone()
    return owner_ids


async def forget_old_receipts(db: AsyncSession) -> None:
    """Receipts nobody reviewed in KEEP_WAITING go away, and so do requests to confirm
    forwarding."""
    # Keep only the fingerprints for replay protection after recovery expires.
    await db.execute(
        update(EbonImport)
        .where(EbonImport.received_at < func.now() - RECOVERY, EbonImport.items != [])
        .values(items=[], seen=[])
    )
    for table in (FailedReceiptMail, WaitingReceipt, ForwardingConfirmation):
        await db.execute(sql_delete(table).where(table.received_at < func.now() - KEEP_WAITING))


def forget_old_receipts_hourly(
    alchemy: SQLAlchemyAsyncConfig,
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Run the two cleanups independently so slow or failed mail cleanup never delays
    the next photo expiry. Both operations are safe to run on every worker."""

    async def run(cleanup: Callable[[AsyncSession], Awaitable[float | None]], retry: float) -> None:
        while True:
            try:
                async with alchemy.get_session() as db, db.begin():
                    delay = await cleanup(db)
            except Exception as error:
                logger.error("%s failed (%s)", cleanup.__name__, type(error).__name__)
                delay = retry
            await anyio.sleep(CLEANUP_SECONDS if delay is None else min(delay, CLEANUP_SECONDS))

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run, forget_old_receipts, CLEANUP_SECONDS)
            tasks.start_soon(run, expire_photos, CLEANUP_RETRY_SECONDS)
            yield
            tasks.cancel_scope.cancel()

    return lifespan
