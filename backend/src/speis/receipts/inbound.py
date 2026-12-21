import asyncio
import email
import email.policy
import hmac
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Annotated
from uuid import UUID

import anyio
from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig
from litestar import Controller, Litestar, Request, Response, delete, get, post
from litestar.background_tasks import BackgroundTask
from litestar.di import NamedDependency
from litestar.exceptions import ClientException, NotAuthorizedException
from litestar.params import FromPath, HeaderParameter, JSONBody, SkipValidation
from msgspec import Meta, Struct
from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy import delete as sql_delete
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.auth.origin import SKIP_ORIGIN_CHECK
from speis.config import Settings
from speis.db.models import (
    ForwardingConfirmation,
    Household,
    Membership,
    ReceiptMailbox,
    WaitingReceipt,
)
from speis.households.service import lock_member_household
from speis.notifications.push import Notice, PushSender, Sessions, push_quietly
from speis.notifications.text import ForwardingRequested, ReceiptArrived
from speis.receipts import collect
from speis.receipts.authorizations import authorized_senders, purge_confirmations, sender_ids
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
from speis.receipts.routes import MAX_BYTES, read_pdf_receipt, waiting_receipt
from speis.receipts.shortcut import (
    MAX_DAILY_SHORTCUT_RECEIPTS,
    MAX_SHORTCUT_BYTES,
    SECRET_PATTERN,
    ShortcutError,
    ShortcutReceiptResult,
    accepted_message,
    error_message,
    is_german,
    parse_shortcut_receipt,
)
from speis.receipts.stores import STORE_NAMES, ReceiptTooLarge, StoreReceipt

# The mail worker rejects bigger mail before it gets here.
MAX_MAIL_BYTES = 5 * 1024 * 1024
KEEP_WAITING = timedelta(days=14)
CLEANUP_SECONDS = 60 * 60

logger = logging.getLogger(__name__)


class ReceiptAddress(Struct):
    address: str | None
    shortcut_url: str
    shortcut_icloud_url: str | None = None


def _receipt_address(settings: Settings, local_part: str) -> ReceiptAddress:
    email_address = (
        f"{local_part}@{settings.email_ingest_mail_domain}"
        if settings.email_ingest_mail_domain is not None
        else None
    )
    shortcut_url = f"{settings.public_url}/api/inbound/{local_part}/receipt"
    return ReceiptAddress(email_address, shortcut_url, settings.shortcut_icloud_url)


class ReceiptAddressController(Controller):
    """The household's secret receipt address for forwarded eBons and the iOS shortcut."""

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
) -> Response[None]:
    """A raw mail from the Cloudflare Email Worker. Each PDF receipt it carries waits for review
    in the household that owns the recipient address, when a member sent it or a member's
    mailbox forwarded it. A mail service's request to confirm a member's forwarding waits for
    the household too. Any other mail answers 204 too and stores nothing, so the answer tells
    nothing about addresses or members. Speis never replies to a mail.

    Waiting receipts push every member of the household, and a confirmation pushes the member
    whose mailbox asks. The push goes out after the session commits and the 204 is sent, so a
    mail that was not kept pushes nobody and a slow push service never holds up the answer."""
    expected = f"Bearer {settings.email_ingest_secret}".encode()
    given = request.headers.get("authorization", "").encode()
    if settings.email_ingest_secret is None or not hmac.compare_digest(expected, given):
        raise NotAuthorizedException()
    outcome = await _take_mail(request, recipient, envelope_from, settings, db_session, collector)
    # The 204 is the same whatever happened, so this line is the only trace of a mail.
    logger.info("%s", outcome.summary, extra=outcome.fields)
    notice = outcome.notice
    if notice is None or push is None:
        return Response(None, status_code=204)
    return Response(
        None, status_code=204, background=BackgroundTask(push_quietly, sessions, notice, push)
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
) -> Response[ShortcutReceiptResult | ShortcutError | bytes]:
    """Structured receipt JSON posted by the household's iOS shortcut. Unknown or malformed
    secrets answer with an empty 404 before reading the body."""
    local_part = secret.strip().lower()
    if not SECRET_PATTERN.fullmatch(local_part):
        return Response(b"", status_code=404)
    household_id = await db_session.scalar(
        select(Household.id).where(Household.receipt_address == local_part)
    )
    if household_id is None:
        return Response(b"", status_code=404)
    german = is_german(request.headers.get("accept-language"))
    raw = await request.body()
    try:
        receipt = parse_shortcut_receipt(raw)
    except ReceiptTooLarge:
        return Response(
            ShortcutError("receipt_too_large", error_message("receipt_too_large", german=german)),
            status_code=413,
        )
    except NotAReceipt:
        return Response(
            ShortcutError("unreadable_receipt", error_message("unreadable_receipt", german=german)),
            status_code=422,
        )
    household = await db_session.scalar(
        select(Household).where(Household.id == household_id).with_for_update()
    )
    if household is None or household.receipt_address != local_part:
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
        return Response(
            ShortcutError(
                "daily_limit_reached", error_message("daily_limit_reached", german=german)
            ),
            status_code=429,
        )
    row = waiting_receipt(household_id, receipt)
    db_session.add(row)
    await db_session.flush()
    everyone = await db_session.scalars(
        select(Membership.user_id).where(Membership.household_id == household_id)
    )
    notice = Notice(
        user_ids=list(everyone),
        message=ReceiptArrived(
            count=1,
            store=STORE_NAMES.get(receipt.store),
            items=len(receipt.lines),
        ),
        url=f"/h/{household_id}/add",
        tag=f"receipt:{household_id}",
    )
    logger.info(
        "Kept shortcut receipt: %s (%d lines)",
        receipt.store,
        len(receipt.lines),
        extra={"household_id": household_id},
    )
    result = ShortcutReceiptResult(
        row.id,
        receipt.store,
        len(receipt.lines),
        accepted_message(len(receipt.lines), german=german),
    )
    if push is None:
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
    except ClientException as error:
        return str(error.detail)


async def _take_mail(
    request: Request,
    recipient: str,
    envelope_from: str,
    settings: Settings,
    db_session: AsyncSession,
    collector: Collector | None = None,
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
    receipts: list[StoreReceipt] = []
    parsed: list[tuple[StoreReceipt, UUID | None]] = []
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
        for task in reads:
            result = task.result()
            if isinstance(result, str):
                refused.append(result)
                continue
            parsed.append(result)
    # Parsing can take seconds. Never hold a household write lock during that work.
    if not await _mail_arrived(db_session, household_id, local_part, senders):
        return _dropped("receipt authorization expired")
    if not pdfs:
        return _dropped(
            "the mail carries no PDF",
            household_id=household_id,
            parts=sorted({part.get_content_type() for part in message.walk()}),
        )
    for receipt, capture_id in parsed:
        receipts.append(receipt)
        db_session.add(waiting_receipt(household_id, receipt, capture_id))
    if not receipts:
        return _dropped(
            f"no PDF is a readable receipt: {', '.join(refused)}",
            household_id=household_id,
            refused=refused,
        )
    first = receipts[0]
    everyone = await db_session.scalars(
        select(Membership.user_id).where(Membership.household_id == household_id)
    )
    notice = Notice(
        user_ids=list(everyone),
        message=ReceiptArrived(
            count=len(receipts),
            store=STORE_NAMES.get(first.store),
            items=len(first.lines),
        ),
        url=f"/h/{household_id}/add",
        tag=f"receipt:{household_id}",
    )
    kept = ", ".join(f"{receipt.store} ({len(receipt.lines)} lines)" for receipt in receipts)
    refused_part = f"; not kept: {', '.join(refused)}" if refused else ""
    return _Outcome(
        f"Kept receipt mail: {kept}{refused_part}",
        {"household_id": household_id, "refused": refused},
        notice,
    )


async def _mail_arrived(
    db: AsyncSession, household_id: UUID, local_part: str, senders: set[str]
) -> bool:
    """Recheck the destination and senders under the same lock as rotation and removal."""
    household = await db.scalar(
        select(Household).where(Household.id == household_id).with_for_update()
    )
    if household is None or household.receipt_address != local_part:
        return False
    if senders.isdisjoint(await db.scalars(authorized_senders(household_id))):
        return False
    if household.receipt_mail_at is None:
        household.receipt_mail_at = datetime.now().astimezone()
    return True


async def forget_old_receipts(db: AsyncSession) -> None:
    """Receipts nobody reviewed in KEEP_WAITING go away, and so do requests to confirm
    forwarding."""
    for table in (WaitingReceipt, ForwardingConfirmation):
        await db.execute(sql_delete(table).where(table.received_at < func.now() - KEEP_WAITING))


def forget_old_receipts_hourly(
    alchemy: SQLAlchemyAsyncConfig,
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Runs forget_old_receipts at start and every hour while the app runs. Every worker runs
    it, which is harmless, and a failed run waits for the next."""

    async def run() -> None:
        while True:
            try:
                async with alchemy.get_session() as db, db.begin():
                    await forget_old_receipts(db)
            except Exception as error:
                logger.error("Forgetting old waiting receipts failed (%s)", type(error).__name__)
            await anyio.sleep(CLEANUP_SECONDS)

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run)
            yield
            tasks.cancel_scope.cancel()

    return lifespan
