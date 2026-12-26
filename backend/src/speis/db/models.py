from datetime import date, datetime, time
from typing import ClassVar
from uuid import UUID, uuid4

from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    ColumnElement,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Identity,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    PrimaryKeyConstraint,
    SmallInteger,
    Text,
    Time,
    UniqueConstraint,
    Uuid,
    func,
    or_,
)
from sqlalchemy import (
    text as sql_text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as UUIDType
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from speis.domain import (
    HOME_ICONS,
    Category,
    DateKind,
    HomeIcon,
    Level,
    Locale,
    LocationKind,
    NudgeKind,
    NudgeState,
    PriceSource,
    Prompt,
    Role,
)


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(column_0_label)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )
    type_annotation_map: ClassVar = {datetime: DateTime(timezone=True), str: Text()}


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("cardinality(digest_times) > 0", name="digest_times"),
        CheckConstraint("locale in ('de', 'en')", name="locale"),
        ForeignKeyConstraint(
            ["id", "main_household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name="fk_users_main_household_memberships",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    google_sub: Mapped[str] = mapped_column(unique=True)
    email: Mapped[str]
    display_name: Mapped[str]
    avatar_url: Mapped[str | None]
    locale: Mapped[Locale] = mapped_column(Text())
    main_household_id: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    onboarded_at: Mapped[datetime | None]
    digest_times: Mapped[list[time]] = mapped_column(ARRAY(Time()), server_default="{08:00}")
    # The last day, in household time, without reminders, digests or trip pushes for this person.
    reminders_paused_until: Mapped[date | None]


class UserSession(Base):
    __tablename__ = "sessions"

    token_hash: Mapped[bytes] = mapped_column(LargeBinary(), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime]
    last_seen_at: Mapped[datetime]
    expires_at: Mapped[datetime]


class ClosedPrompt(Base):
    """An offer this person closed, so no device of theirs shows it again."""

    __tablename__ = "closed_prompts"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    prompt: Mapped[Prompt] = mapped_column(Text(), primary_key=True)
    closed_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Nudge(Base):
    """A push a person asked for once in a household, about one lot at one slot. `nudges.py`
    holds the moves between its states. Each person gets a kind at most once per household, and
    the household has at most one that is not cancelled: the first to book it gets it."""

    __tablename__ = "nudges"
    __table_args__ = (
        CheckConstraint("kind in ('first_check')", name="kind"),
        CheckConstraint(
            "state in ('booked', 'sent', 'landed', 'cancelled', 'dropped')", name="state"
        ),
        CheckConstraint("(sent_at is not null) = (state in ('sent', 'landed'))", name="sent"),
        CheckConstraint("(landed_at is not null) = (state = 'landed')", name="landed"),
        UniqueConstraint("user_id", "household_id", "kind", name="uq_nudges_once"),
        Index(
            "uq_nudges_household",
            "household_id",
            "kind",
            unique=True,
            postgresql_where=sql_text("state <> 'cancelled'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    kind: Mapped[NudgeKind] = mapped_column(Text())
    # The lot's natural key. A lot that moved, merged or went is no longer the one booked.
    food_id: Mapped[UUID]
    location_id: Mapped[UUID]
    expires_on: Mapped[date | None]
    variant: Mapped[str | None]
    # The household-local wall time to send at.
    due_slot: Mapped[datetime] = mapped_column(DateTime(timezone=False))
    state: Mapped[NudgeState] = mapped_column(Text())
    booked_at: Mapped[datetime]
    sent_at: Mapped[datetime | None]
    landed_at: Mapped[datetime | None]


class PushSubscription(Base):
    """One phone's browser that receives pushes for its user. The last person signed in on that
    browser owns it."""

    __tablename__ = "push_subscriptions"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    endpoint: Mapped[str] = mapped_column(unique=True)
    p256dh: Mapped[str]
    auth: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_sent_at: Mapped[datetime | None]


class Household(Base):
    __tablename__ = "households"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str]
    timezone: Mapped[str] = mapped_column(server_default="Europe/Berlin")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    receipt_address: Mapped[str | None] = mapped_column(unique=True)
    # When mail from a member first reached the receipt address, so forwarding is set up.
    receipt_mail_at: Mapped[datetime | None]
    auto_add_ebons: Mapped[bool] = mapped_column(server_default="false")
    # When the last push about a shopping trip went out, so one goes out at most every 30 minutes.
    trip_pushed_at: Mapped[datetime | None]
    # Households from before the first check shipped never get it.
    offers_first_check: Mapped[bool] = mapped_column(server_default="true")
    # When a member last started or ended a shopping trip.
    last_trip_at: Mapped[datetime | None]


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (
        CheckConstraint("role in ('owner', 'member')", name="role"),
        CheckConstraint(
            f"icon in ({', '.join(repr(icon) for icon in HOME_ICONS)})",
            name="icon",
        ),
        CheckConstraint(
            "cardinality(expiry_warning_days) > 0",
            name="expiry_warning_days_nonempty",
        ),
        CheckConstraint("check_every_days between 1 and 60", name="check_every_days"),
        CheckConstraint(
            "check_reminder_delay_minutes between 15 and 1440",
            name="check_reminder_delay_minutes",
        ),
        CheckConstraint("freezer_after_months between 1 and 24", name="freezer_after_months"),
        CheckConstraint("freezer_every_days between 1 and 365", name="freezer_every_days"),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[Role] = mapped_column(Text())
    icon: Mapped[HomeIcon] = mapped_column(Text(), server_default="cottage")
    has_starter_name: Mapped[bool] = mapped_column(server_default="false")
    notify_expiry: Mapped[bool | None]
    expiry_warning_days: Mapped[list[int]] = mapped_column(
        ARRAY(SmallInteger()),
        server_default="{2,0,-1}",
    )
    notify_check: Mapped[bool] = mapped_column(server_default="true")
    check_every_days: Mapped[int] = mapped_column(SmallInteger(), server_default="7")
    combine_check_with_expiry: Mapped[bool] = mapped_column(server_default="true")
    notify_freezer: Mapped[bool] = mapped_column(server_default="true")
    freezer_after_months: Mapped[int] = mapped_column(SmallInteger(), server_default="3")
    freezer_every_days: Mapped[int] = mapped_column(SmallInteger(), server_default="30")
    notify_trips: Mapped[bool] = mapped_column(server_default="true")
    notify_receipts: Mapped[bool] = mapped_column(server_default="true")
    receipt_push_silent: Mapped[bool] = mapped_column(server_default="true")
    joined_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_digest_slot: Mapped[datetime | None] = mapped_column(DateTime(timezone=False))
    unsure_nudged_on: Mapped[date | None]
    frozen_nudged_on: Mapped[date | None]
    # When to send the fridge check reminder this member asked for. Cleared when it is claimed or
    # cancelled.
    check_remind_at: Mapped[datetime | None]
    show_after_shop: Mapped[bool] = mapped_column(server_default="true")
    check_reminder_delay_minutes: Mapped[int] = mapped_column(SmallInteger(), server_default="60")
    shortcut_token: Mapped[str | None] = mapped_column(unique=True)

    @classmethod
    def is_main(cls) -> ColumnElement[bool]:
        return cls.household_id == User.main_household_id

    @classmethod
    def can_personalize(cls) -> ColumnElement[bool]:
        return (
            cls.has_starter_name
            & (cls.role == "owner")
            & cls.is_main()
            & User.onboarded_at.is_(None)
        )

    @classmethod
    def expiry_reminders_enabled(cls) -> ColumnElement[bool]:
        return func.coalesce(cls.notify_expiry, cls.is_main())

    def reminds_of_expiry(self, user: User) -> bool:
        """`expiry_reminders_enabled` for a loaded membership of `user`."""
        if self.notify_expiry is not None:
            return self.notify_expiry
        return self.household_id == user.main_household_id

    @classmethod
    def reminders_enabled(cls) -> ColumnElement[bool]:
        return or_(cls.expiry_reminders_enabled(), cls.notify_check, cls.notify_freezer)


class ShoppingTrip(Base):
    """A member at the store. It runs until `ends_at`, two hours after it started or was last
    extended, unless the member ends it sooner. Leaving the household ends it."""

    __tablename__ = "shopping_trips"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            ondelete="CASCADE",
        ),
    )

    household_id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(primary_key=True)
    started_at: Mapped[datetime]
    ends_at: Mapped[datetime]


class Invite(Base):
    __tablename__ = "invites"

    code_hash: Mapped[bytes] = mapped_column(LargeBinary(), primary_key=True)
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    created_by: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    expires_at: Mapped[datetime]


class Location(Base):
    __tablename__ = "locations"
    __table_args__ = (
        CheckConstraint("kind in ('fridge', 'freezer', 'pantry', 'other')", name="kind"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str]
    kind: Mapped[LocationKind] = mapped_column(Text())
    sort_order: Mapped[int]
    uses_default_name: Mapped[bool] = mapped_column(server_default="false")


class FoodCategory(Base):
    __tablename__ = "food_categories"
    __table_args__ = (
        Index(
            "uq_food_categories_household_name",
            "household_id",
            func.lower(sql_text("name")),
            unique=True,
        ),
    )

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]


class Food(Base):
    __tablename__ = "foods"
    __table_args__ = (
        CheckConstraint("(key is null) = (household_id is not null)", name="built_in_xor_custom"),
        CheckConstraint("date_kind in ('use_by', 'best_before')", name="date_kind"),
        CheckConstraint(
            "location_kind in ('fridge', 'freezer', 'pantry', 'other')", name="location_kind"
        ),
        CheckConstraint("pack_size > 0", name="pack_size"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    key: Mapped[str | None] = mapped_column(unique=True)
    household_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    name_de: Mapped[str]
    name_en: Mapped[str]
    short_de: Mapped[str]
    short_en: Mapped[str]
    aliases: Mapped[list[str]] = mapped_column(ARRAY(Text()), server_default="{}")
    category: Mapped[Category] = mapped_column(Text())
    location_kind: Mapped[LocationKind] = mapped_column(Text())
    shelf_life_days: Mapped[dict[str, int]] = mapped_column(JSONB(), server_default="{}")
    opened_days: Mapped[int | None]
    date_kind: Mapped[DateKind] = mapped_column(Text())
    off_categories: Mapped[list[str]] = mapped_column(ARRAY(Text()), server_default="{}")
    off_name_words: Mapped[list[str]] = mapped_column(ARRAY(Text()), server_default="{}")
    variants: Mapped[list[str]] = mapped_column(ARRAY(Text()), server_default="{}")
    # The variety is what tells two of this food apart, as with spices, so the add sheet asks.
    needs_variant: Mapped[bool] = mapped_column(server_default="false")
    # Set for a food counted by the piece, such as eggs: the pieces in a usual pack.
    pack_size: Mapped[int | None]

    @classmethod
    def visible_to(cls, household_id: UUID) -> ColumnElement[bool]:
        """Built-in foods and the household's own custom foods."""
        return or_(cls.household_id.is_(None), cls.household_id == household_id)


class HouseholdImpactSettings(Base):
    """Country and currency for a household's impact calculations. Absent rows default to DE/EUR."""

    __tablename__ = "household_impact_settings"

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    country: Mapped[str] = mapped_column(Text(), server_default="DE")
    currency: Mapped[str] = mapped_column(Text(), server_default="EUR")


class FoodImpact(Base):
    """Legacy estimates retained for compatibility with the previous release."""

    __tablename__ = "food_impacts"

    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("foods.id", ondelete="CASCADE"), primary_key=True
    )
    avg_weight_g: Mapped[int]
    co2e_g: Mapped[int]
    water_l: Mapped[int]


class FoodReferencePrice(Base):
    """Regional reference price per typical unit/pack of a food. Seeded for DE from foods.yaml,
    and extensible to AT/CH or eBon-derived medians without schema changes."""

    __tablename__ = "food_reference_prices"
    __table_args__ = (CheckConstraint("unit_price_cents > 0", name="unit_price_cents"),)

    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("foods.id", ondelete="CASCADE"), primary_key=True
    )
    country: Mapped[str] = mapped_column(Text(), primary_key=True)
    currency: Mapped[str] = mapped_column(Text(), server_default="EUR")
    unit_price_cents: Mapped[int]
    source: Mapped[str] = mapped_column(Text(), server_default="catalog")
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now())


class FoodPriceHabit(Base):
    """Recent receipt unit prices a household paid for a food, used as a learned local median."""

    __tablename__ = "food_price_habits"

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("foods.id", ondelete="CASCADE"), primary_key=True
    )
    recent_unit_prices_cents: Mapped[list[int]] = mapped_column(JSONB(), server_default="[]")


class LotPrice(Base):
    """Exact receipt price attached to an active lot key until it is consumed or discarded."""

    __tablename__ = "lot_prices"
    __table_args__ = (
        UniqueConstraint(
            "household_id",
            "food_id",
            "location_id",
            "expires_on",
            "variant",
            name="uq_lot_prices_natural_key",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint("unit_price_cents > 0", name="unit_price_cents"),
        CheckConstraint("price_source in ('receipt', 'habit', 'catalog')", name="price_source"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    food_id: Mapped[UUID] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    location_id: Mapped[UUID] = mapped_column(ForeignKey("locations.id", ondelete="CASCADE"))
    expires_on: Mapped[date | None]
    variant: Mapped[str | None]
    unit_price_cents: Mapped[int]
    currency: Mapped[str] = mapped_column(Text(), server_default="EUR")
    price_source: Mapped[PriceSource] = mapped_column(Text())


class EventImpact(Base):
    """Value saved or wasted at the time of a stock change or a skipped purchase."""

    __tablename__ = "event_impacts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["household_id", "event_id"],
            ["events.household_id", "events.id"],
            ondelete="CASCADE",
        ),
    )

    household_id: Mapped[UUID] = mapped_column(primary_key=True)
    event_id: Mapped[UUID] = mapped_column(primary_key=True)
    value_cents: Mapped[int]
    currency: Mapped[str] = mapped_column(Text(), server_default="EUR")
    # Legacy estimates remain readable for downgrades. New events leave these unset.
    co2e_g: Mapped[int | None]
    weight_g: Mapped[int | None]
    water_l: Mapped[int | None]
    value_exact: Mapped[bool] = mapped_column(server_default="false")
    rescued: Mapped[bool] = mapped_column(server_default="false")


class FoodTerm(Base):
    __tablename__ = "food_terms"
    __table_args__ = (
        Index(
            "ix_food_terms_term_trgm",
            "term",
            postgresql_using="gin",
            postgresql_ops={"term": "gin_trgm_ops"},
        ),
    )

    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("foods.id", ondelete="CASCADE"), primary_key=True
    )
    household_id: Mapped[UUID | None] = mapped_column(index=True)
    term: Mapped[str] = mapped_column(primary_key=True)


class FoodHabit(Base):
    __tablename__ = "food_habits"
    __table_args__ = (
        CheckConstraint("pack_size > 0", name="pack_size"),
        CheckConstraint("min_quantity >= 0", name="min_quantity"),
        CheckConstraint(
            "date_kind is null or date_kind in ('use_by', 'best_before')", name="date_kind"
        ),
    )

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    food_id: Mapped[UUID] = mapped_column(
        ForeignKey("foods.id", ondelete="CASCADE"), primary_key=True
    )
    default_location_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("locations.id", ondelete="SET NULL")
    )
    recent_shelf_lives: Mapped[dict[str, list[int]]] = mapped_column(JSONB(), server_default="{}")
    # Days from opening to the dates the household typed for opened lots, the last five.
    recent_opened_days: Mapped[list[int]] = mapped_column(JSONB(), server_default="[]")
    # Days the household set for this food by location id. They win over any estimate.
    fixed_shelf_lives: Mapped[dict[str, int]] = mapped_column(JSONB(), server_default="{}")
    add_count: Mapped[int] = mapped_column(Integer(), server_default="0")
    last_added_at: Mapped[datetime | None]
    recent_add_days: Mapped[list[str]] = mapped_column(JSONB(), server_default="[]")
    # The units always wanted at home: pieces for a food counted by the piece, else containers.
    # Below it, the food goes on the shopping list.
    min_quantity: Mapped[int] = mapped_column(Integer(), server_default="1")
    # The pieces in the pack this household added last, for a food counted by the piece.
    pack_size: Mapped[int | None]
    variant_pack_sizes: Mapped[dict[str, int]] = mapped_column(JSONB(), server_default="{}")
    count_by_piece: Mapped[bool | None]
    # Household-learned date kind override ("use_by" / "best_before") over the catalog default.
    date_kind: Mapped[DateKind | None] = mapped_column(Text())
    # Household-chosen icon override over the catalog or category default.
    icon: Mapped[str | None] = mapped_column(Text())


class LotRow(Base):
    __tablename__ = "lots"
    __table_args__ = (
        UniqueConstraint(
            "household_id",
            "food_id",
            "location_id",
            "expires_on",
            "variant",
            name="uq_lots_natural_key",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint("units > 0", name="units"),
        CheckConstraint(
            "bottle_pack_size > 0 AND missing_bottles >= 0 AND missing_bottles < bottle_pack_size",
            name="bottle_remainder",
        ),
        CheckConstraint("level in ('full', 'half', 'low')", name="level"),
        CheckConstraint("date_kind in ('use_by', 'best_before')", name="date_kind"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    food_id: Mapped[UUID] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    location_id: Mapped[UUID] = mapped_column(ForeignKey("locations.id", ondelete="CASCADE"))
    expires_on: Mapped[date | None]
    variant: Mapped[str | None]
    missing_bottles: Mapped[int] = mapped_column(server_default="0")
    bottle_pack_size: Mapped[int] = mapped_column(server_default="1")
    units: Mapped[int]
    level: Mapped[Level] = mapped_column(Text())
    date_kind: Mapped[DateKind] = mapped_column(Text())
    opened_on: Mapped[date | None]
    needs_review: Mapped[bool]
    estimated: Mapped[bool] = mapped_column(server_default="false")
    added_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    added_at: Mapped[datetime]
    last_confirmed_at: Mapped[datetime]
    last_confirmed_by: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # The barcode or receipt line the lot was added from, so a wrong match can be fixed later.
    barcode: Mapped[str | None]
    receipt_text: Mapped[str | None]
    # The day the lot went into a freezer. Null anywhere else.
    frozen_on: Mapped[date | None]


class EventRow(Base):
    __tablename__ = "events"
    __table_args__ = (
        CheckConstraint("source in ('app', 'alexa', 'mcp')", name="source"),
        Index("ix_events_household_seq", "household_id", "seq"),
        Index(
            "ix_events_undo_keys",
            sql_text("speis_undo_keys(household_id, food_id, payload)"),
            postgresql_using="gin",
            postgresql_with={"fastupdate": "off"},
            postgresql_where=sql_text("undone_by IS NULL"),
        ),
        Index("ix_events_household_food", "household_id", "food_id", "seq"),
        Index("ix_events_household_occurred", "household_id", "occurred_at"),
        # The client picks event ids, so they are unique per household: another household's
        # id is as new as any other.
        PrimaryKeyConstraint("household_id", "id"),
    )

    id: Mapped[UUID]
    seq: Mapped[int] = mapped_column(BigInteger(), Identity(always=True), unique=True)
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    source: Mapped[str] = mapped_column(server_default="app")
    kind: Mapped[str]
    payload: Mapped[dict[str, object]] = mapped_column(JSONB())
    occurred_at: Mapped[datetime]
    recorded_at: Mapped[datetime] = mapped_column(server_default=func.now())
    food_id: Mapped[UUID | None] = mapped_column(ForeignKey("foods.id", ondelete="SET NULL"))
    units: Mapped[int] = mapped_column(Integer(), server_default="0")
    lot_expires_on: Mapped[date | None]
    undone_by: Mapped[UUID | None]


class ShoppingEntryRow(Base):
    __tablename__ = "shopping_entries"
    __table_args__ = (
        CheckConstraint("(food_id is null) <> (text is null)", name="food_xor_text"),
        CheckConstraint("variant is null or food_id is not null", name="variant_requires_food"),
        CheckConstraint("quantity > 0", name="quantity"),
        # Who gets an entry matters only until it is in a basket.
        CheckConstraint("claimed_by is null or checked_at is null", name="claim_open"),
        Index(
            "uq_shopping_entries_food",
            "household_id",
            "food_id",
            "variant",
            unique=True,
            postgresql_nulls_not_distinct=True,
            postgresql_where=sql_text("food_id is not null"),
        ),
        Index(
            "uq_shopping_entries_text",
            "household_id",
            func.lower(sql_text("text")),
            unique=True,
            postgresql_where=sql_text("text is not null"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    food_id: Mapped[UUID | None] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    variant: Mapped[str | None]
    text: Mapped[str | None]
    quantity: Mapped[int]
    auto: Mapped[bool]
    added_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    added_at: Mapped[datetime]
    checked_at: Mapped[datetime | None]
    checked_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # The member who said they will get it, during a shopping trip.
    claimed_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class RetailBarcode(Base):
    __tablename__ = "retail_barcodes"

    barcode: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    name_de: Mapped[str | None]
    name_en: Mapped[str | None]
    brand: Mapped[str | None]
    quantity: Mapped[str | None]
    categories: Mapped[list[str]] = mapped_column(JSONB())


class BarcodeAlias(Base):
    __tablename__ = "barcode_aliases"
    __table_args__ = (CheckConstraint("pack_size > 0", name="pack_size"),)

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    barcode: Mapped[str] = mapped_column(primary_key=True)
    food_id: Mapped[UUID] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    variant: Mapped[str | None]
    # The pieces in this package, for a food counted by the piece.
    pack_size: Mapped[int | None]
    linked_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    linked_at: Mapped[datetime]
    # Always true for scanned barcodes confirmed by a member; only receipt lines can be guessed.
    picked: Mapped[bool]


class ReceiptAlias(Base):
    __tablename__ = "receipt_aliases"

    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), primary_key=True
    )
    text: Mapped[str] = mapped_column(primary_key=True)
    food_id: Mapped[UUID | None] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    variant: Mapped[str | None]
    linked_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    linked_at: Mapped[datetime]
    # A member chose the food; false: they kept the food Speis guessed.
    picked: Mapped[bool]
    # The store the line was last linked from, and its printed name, for the list of links:
    # None for an Aldi line known only by its article number.
    store: Mapped[str | None]
    name: Mapped[str | None]


class IdentifiedLine(Base):
    """What a language model said a printed receipt line is, kept for every household so that no
    line is asked about twice. No food and no category: the catalog does not cover the line."""

    __tablename__ = "identified_lines"
    __table_args__ = (
        CheckConstraint(
            "(category is null) = (food_name is null) and (food_id is null or category is null)",
            name="one_answer",
        ),
    )

    # `till_of(store)`: the same name can be another product at another store's till.
    till: Mapped[str] = mapped_column(primary_key=True)
    # The printed name, normalized for case and spaces.
    name: Mapped[str] = mapped_column(primary_key=True)
    food_id: Mapped[UUID | None] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    # A food the catalog lacks, and the category it belongs to.
    category: Mapped[Category | None] = mapped_column(Text())
    food_name: Mapped[str | None]
    # What the line says beyond the food: empty for nothing, null when the answer was not usable.
    variant: Mapped[str | None]
    model: Mapped[str]
    identified_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Recipe(Base):
    __tablename__ = "recipes"
    __table_args__ = (
        CheckConstraint("servings > 0", name="servings"),
        # The client picks recipe ids, so they are unique per household, like event ids.
        PrimaryKeyConstraint("household_id", "id"),
    )

    id: Mapped[UUID]
    # The primary key leads with household_id, so it serves the lookups an index would.
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    name: Mapped[str]
    servings: Mapped[int]
    steps: Mapped[str] = mapped_column(server_default="")
    created_at: Mapped[datetime]
    updated_at: Mapped[datetime]


class RecipeIngredient(Base):
    __tablename__ = "recipe_ingredients"
    __table_args__ = (
        PrimaryKeyConstraint("household_id", "recipe_id", "position"),
        ForeignKeyConstraint(
            ["household_id", "recipe_id"],
            ["recipes.household_id", "recipes.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("household_id", "recipe_id", "food_id", name="uq_recipe_ingredients_food"),
    )

    household_id: Mapped[UUID]
    recipe_id: Mapped[UUID]
    position: Mapped[int]
    food_id: Mapped[UUID] = mapped_column(ForeignKey("foods.id", ondelete="CASCADE"))
    amount: Mapped[str] = mapped_column(server_default="")
    staple: Mapped[bool] = mapped_column(server_default="false")


class FailedReceiptMail(Base):
    __tablename__ = "failed_receipt_mail"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    reason: Mapped[str]
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())


class WaitingReceipt(Base):
    """A receipt that arrived by email or the shortcut, or was read in the app, and waits until
    someone adds it or throws it away. Only the lines read from it and two fingerprints, never
    the mail or PDF. A photo that was read incompletely waits beside it in WaitingReceiptPhoto."""

    __tablename__ = "waiting_receipts"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    store: Mapped[str]
    lines: Mapped[list[dict[str, object]]] = mapped_column(JSONB())
    # What the receipt shows was not read, as `ParsedReceipt.missing`.
    missing: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    # The total it prints. None when none was read, or it arrived before Speis kept it.
    total_cents: Mapped[int | None] = mapped_column(default=None)
    capture_id: Mapped[UUID | None] = mapped_column(default=None)
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())
    # SHA-256 of the uploaded bytes and of the lines read, to find a repeated upload.
    upload_digest: Mapped[bytes | None] = mapped_column(LargeBinary(), default=None)
    content_digest: Mapped[bytes | None] = mapped_column(LargeBinary(), default=None)


class WaitingReceiptPhoto(Base):
    """One page of a waiting receipt that was read incompletely, so its members can find what is
    missing. It goes with the receipt. A better photo replaces all pages, and so their ids."""

    __tablename__ = "waiting_receipt_photos"
    __table_args__ = (
        UniqueConstraint("receipt_id", "page", name="uq_waiting_receipt_photos_page"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    receipt_id: Mapped[UUID] = mapped_column(ForeignKey("waiting_receipts.id", ondelete="CASCADE"))
    page: Mapped[int]
    # For each line of the receipt, the corners of its words on this page, as `PhotoBox.corners`.
    boxes: Mapped[list[list[list[list[float]]]]] = mapped_column(JSONB())
    # A JPEG without metadata.
    content: Mapped[bytes] = mapped_column(LargeBinary())


class ForwardingConfirmation(Base):
    """A mail service's request to confirm that a member's mailbox may forward to the
    household's receipt address. One per member's address; a newer request replaces it."""

    __tablename__ = "forwarding_confirmations"
    __table_args__ = (
        UniqueConstraint("household_id", "requester", name="uq_forwarding_confirmations_requester"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    # The key of the service in `FORWARDING_SERVICES`, such as `gmail`.
    service: Mapped[str]
    # The member's address that asks to forward, lower case.
    requester: Mapped[str]
    # Pre-migration confirmations have no verifiable destination and expire unseen.
    destination: Mapped[str | None]
    link: Mapped[str]
    code: Mapped[str | None]
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())


def stock_minimum(food: Food, habit: FoodHabit | None) -> int:
    """Leftovers are made at home, even when an older habit has the default of one."""
    if food.category == "leftovers":
        return 0
    return habit.min_quantity if habit else 1


def pack_size(food: Food, habit: FoodHabit | None) -> int | None:
    """The household's own pack size for a food counted by the piece, else the usual one."""
    if habit is not None and habit.count_by_piece is False:
        return None
    if habit is not None and habit.count_by_piece is True:
        return habit.pack_size or food.pack_size or 1
    if food.pack_size is None:
        return None
    return (habit.pack_size if habit else None) or food.pack_size


def variant_pack_size(
    food: Food, habit: FoodHabit | None, variant: str | None, fallback: int | None = None
) -> int | None:
    """The pack size for one variant, falling back to `fallback` or the food's pack size."""
    if variant and habit and (per_variant := habit.variant_pack_sizes.get(variant)):
        return per_variant
    return fallback if fallback is not None else pack_size(food, habit)


class ReceiptMailbox(Base):
    """Another mailbox of a member, such as one at web.de, whose mail counts as the member's
    at the household's receipt address. It goes when the member leaves."""

    __tablename__ = "receipt_mailboxes"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("address = lower(address)", name="lower_case"),
    )

    # Household first, so the primary key also finds a household's mailboxes.
    household_id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(primary_key=True)
    address: Mapped[str] = mapped_column(primary_key=True)


class McpToken(Base):
    """A connection of one member to an external MCP client (such as Claude or ChatGPT). Its
    token is stored as a SHA-256 hash. `McpTokenHousehold` says which households it reaches."""

    __tablename__ = "mcp_tokens"
    __table_args__ = (
        ForeignKeyConstraint(
            ["created_by", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            ondelete="SET NULL (household_id)",
        ),
        UniqueConstraint("id", "created_by", name="uq_mcp_tokens_owner"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    # For the app version that knew one household per token: the only connected one, or null.
    household_id: Mapped[UUID | None] = mapped_column(index=True)
    created_by: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str]
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(), unique=True)
    token_prefix: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]


class McpTokenHousehold(Base):
    """A household an MCP connection reaches. Goes when its member leaves the household."""

    __tablename__ = "mcp_token_households"
    __table_args__ = (
        ForeignKeyConstraint(
            ["token_id", "user_id"],
            ["mcp_tokens.id", "mcp_tokens.created_by"],
            name="fk_mcp_token_households_token",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            name="fk_mcp_token_households_membership",
            ondelete="CASCADE",
        ),
    )

    token_id: Mapped[UUID] = mapped_column(primary_key=True)
    household_id: Mapped[UUID] = mapped_column(primary_key=True, index=True)
    user_id: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class McpOAuthClient(Base):
    """An OAuth 2.1 client registered dynamically via RFC 7591 for MCP connections."""

    __tablename__ = "mcp_oauth_clients"
    __table_args__ = (
        CheckConstraint(
            "token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')",
            name="token_endpoint_auth_method",
        ),
    )

    client_id: Mapped[str] = mapped_column(primary_key=True)
    client_secret_hash: Mapped[bytes | None] = mapped_column(LargeBinary())
    client_name: Mapped[str]
    redirect_uris: Mapped[list[str]] = mapped_column(ARRAY(Text()))
    token_endpoint_auth_method: Mapped[str] = mapped_column(Text(), server_default="none")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    # Cleared after member consent so the same client can authorize again later.
    registration_expires_at: Mapped[datetime | None] = mapped_column(
        server_default=sql_text("now() + interval '24 hours'")
    )


class McpOAuthCode(Base):
    """A short-lived, single-use OAuth 2.1 PKCE authorization code for the chosen households."""

    __tablename__ = "mcp_oauth_codes"
    __table_args__ = (
        ForeignKeyConstraint(
            ["user_id", "household_id"],
            ["memberships.user_id", "memberships.household_id"],
            ondelete="CASCADE",
        ),
    )

    code_hash: Mapped[bytes] = mapped_column(LargeBinary(), primary_key=True)
    client_id: Mapped[str] = mapped_column(
        ForeignKey("mcp_oauth_clients.client_id", ondelete="CASCADE"), index=True
    )
    # The first chosen household. The app version before `household_ids` knows only this one.
    household_id: Mapped[UUID] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"))
    household_ids: Mapped[list[UUID] | None] = mapped_column(ARRAY(Uuid()))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    redirect_uri: Mapped[str]
    code_challenge: Mapped[str]
    scope: Mapped[str] = mapped_column(Text(), server_default="mcp")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(index=True)
    used_at: Mapped[datetime | None]


class EbonImport(Base):
    __tablename__ = "ebon_imports"
    __table_args__ = (UniqueConstraint("household_id", "upload_digest"),)

    id: Mapped[UUID] = mapped_column(primary_key=True)
    household_id: Mapped[UUID] = mapped_column(
        ForeignKey("households.id", ondelete="CASCADE"), index=True
    )
    store: Mapped[str]
    received_at: Mapped[datetime]
    upload_digest: Mapped[bytes]
    content_digest: Mapped[bytes]
    items: Mapped[list[dict[str, object]]] = mapped_column(JSONB())
    seen: Mapped[list[UUID]] = mapped_column(ARRAY(UUIDType()))
    undone: Mapped[bool] = mapped_column(default=False)
