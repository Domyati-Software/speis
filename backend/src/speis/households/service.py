from uuid import UUID, uuid4

from litestar.exceptions import NotFoundException
from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from speis.db.models import Household, Location, Membership, User
from speis.domain import Locale, LocationKind

DEFAULT_LOCATIONS: dict[Locale, list[tuple[LocationKind, str]]] = {
    "de": [("fridge", "Kühlschrank"), ("freezer", "Gefrierfach"), ("pantry", "Vorratskammer")],
    "en": [("fridge", "Fridge"), ("freezer", "Freezer"), ("pantry", "Pantry")],
}


def household_name(display_name: str, locale: Locale) -> str:
    first_name = display_name.split()[0] if display_name.split() else display_name
    return f"{first_name}'s household" if locale == "en" else f"Haushalt von {first_name}"


async def _insert_household(
    db: AsyncSession, household_id: UUID, name: str, locale: Locale
) -> None:
    await db.execute(insert(Household).values(id=household_id, name=name))
    await db.execute(
        insert(Location),
        [
            {
                "id": uuid4(),
                "household_id": household_id,
                "name": label,
                "kind": kind,
                "sort_order": i,
            }
            for i, (kind, label) in enumerate(DEFAULT_LOCATIONS[locale])
        ],
    )


async def create_household(
    db: AsyncSession, *, name: str, locale: Locale, owner_id: UUID, notify_expiry: bool
) -> UUID:
    household_id = uuid4()
    await _insert_household(db, household_id, name, locale)
    await db.execute(
        insert(Membership).values(
            user_id=owner_id, household_id=household_id, role="owner", notify_expiry=notify_expiry
        )
    )
    return household_id


async def create_user(
    db: AsyncSession,
    *,
    google_sub: str,
    email: str,
    display_name: str,
    avatar_url: str | None,
    locale: Locale,
) -> UUID:
    """A new user with their own main household. The main household FK is checked at commit."""
    user_id = uuid4()
    household_id = uuid4()
    await _insert_household(db, household_id, household_name(display_name, locale), locale)
    await db.execute(
        insert(User).values(
            id=user_id,
            google_sub=google_sub,
            email=email,
            display_name=display_name,
            avatar_url=avatar_url,
            locale=locale,
            main_household_id=household_id,
        )
    )
    await db.execute(
        insert(Membership).values(
            user_id=user_id, household_id=household_id, role="owner", notify_expiry=True
        )
    )
    return user_id


async def find_membership(db: AsyncSession, user_id: UUID, household_id: UUID) -> Membership | None:
    return await db.scalar(
        select(Membership).where(
            Membership.user_id == user_id, Membership.household_id == household_id
        )
    )


async def lock_household(
    db: AsyncSession, household_id: UUID, *, resource: str | None = None
) -> Household:
    """Lock a whole household, or just one resource within it, until commit.

    A row lock cannot cover a lot or shopping entry before its first insert. For
    one resource, take a transaction advisory lock and a shared household lock.
    An exclusive household lock conflicts with all of these, so a multi-resource
    batch never has to acquire individual locks in a particular order.
    """
    query = select(Household).where(Household.id == household_id)
    if resource is None:
        household = await db.scalar(query.with_for_update())
    else:
        key = func.hashtextextended(f"{household_id}:{resource}", 0)
        household = await db.scalar(
            query.add_columns(func.pg_advisory_xact_lock(key)).with_for_update(read=True)
        )
    if household is None:
        raise NotFoundException()
    return household
