"""Current forwarding authorizations shared by mail intake and membership changes."""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import Select, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.selectable import Subquery

from speis.db.models import ForwardingConfirmation, Membership, ReceiptMailbox, User


def _senders(household_id: UUID) -> Subquery:
    return (
        select(func.lower(User.email).label("address"), User.id.label("user_id"))
        .join(Membership, Membership.user_id == User.id)
        .where(Membership.household_id == household_id)
        .union_all(
            select(ReceiptMailbox.address, ReceiptMailbox.user_id).where(
                ReceiptMailbox.household_id == household_id
            )
        )
    ).subquery()


def authorized_senders(household_id: UUID) -> Select[str]:
    return select(_senders(household_id).c.address)


def sender_ids(household_id: UUID, address: str) -> Select[UUID]:
    senders = _senders(household_id)
    return select(senders.c.user_id).where(senders.c.address == address).distinct()


def matching_sender_ids(household_id: UUID, addresses: Collection[str]) -> Select[UUID]:
    senders = _senders(household_id)
    return select(senders.c.user_id).where(senders.c.address.in_(addresses)).distinct()


async def purge_confirmations(db: AsyncSession, household_id: UUID) -> None:
    """The household is locked. Another member may still authorize the same address."""
    await db.execute(
        delete(ForwardingConfirmation).where(
            ForwardingConfirmation.household_id == household_id,
            ForwardingConfirmation.requester.not_in(authorized_senders(household_id)),
        )
    )
