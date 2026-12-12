"""Add dedicated household impact analytics tables and regional reference prices."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "9a3f1c7e4b20"
down_revision = "4e562d8cab90"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "household_impact_settings",
        sa.Column("household_id", sa.UUID(), nullable=False),
        sa.Column("country", sa.Text(), server_default="DE", nullable=False),
        sa.Column("currency", sa.Text(), server_default="EUR", nullable=False),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name=op.f("fk_household_impact_settings_household_id_households"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("household_id", name=op.f("pk_household_impact_settings")),
    )

    op.create_table(
        "food_impacts",
        sa.Column("food_id", sa.UUID(), nullable=False),
        sa.Column("avg_weight_g", sa.Integer(), nullable=False),
        sa.Column("co2e_g", sa.Integer(), nullable=False),
        sa.Column("water_l", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["food_id"],
            ["foods.id"],
            name=op.f("fk_food_impacts_food_id_foods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("food_id", name=op.f("pk_food_impacts")),
    )

    op.create_table(
        "food_reference_prices",
        sa.Column("food_id", sa.UUID(), nullable=False),
        sa.Column("country", sa.Text(), nullable=False),
        sa.Column("currency", sa.Text(), server_default="EUR", nullable=False),
        sa.Column("unit_price_cents", sa.Integer(), nullable=False),
        sa.Column("source", sa.Text(), server_default="catalog", nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "unit_price_cents > 0",
            name=op.f("ck_food_reference_prices_unit_price_cents"),
        ),
        sa.ForeignKeyConstraint(
            ["food_id"],
            ["foods.id"],
            name=op.f("fk_food_reference_prices_food_id_foods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("food_id", "country", name=op.f("pk_food_reference_prices")),
    )

    op.create_table(
        "food_price_habits",
        sa.Column("household_id", sa.UUID(), nullable=False),
        sa.Column("food_id", sa.UUID(), nullable=False),
        sa.Column(
            "recent_unit_prices_cents",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name=op.f("fk_food_price_habits_household_id_households"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["food_id"],
            ["foods.id"],
            name=op.f("fk_food_price_habits_food_id_foods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("household_id", "food_id", name=op.f("pk_food_price_habits")),
    )

    op.create_table(
        "lot_prices",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("household_id", sa.UUID(), nullable=False),
        sa.Column("food_id", sa.UUID(), nullable=False),
        sa.Column("location_id", sa.UUID(), nullable=False),
        sa.Column("expires_on", sa.Date(), nullable=True),
        sa.Column("variant", sa.Text(), nullable=True),
        sa.Column("unit_price_cents", sa.Integer(), nullable=False),
        sa.Column("currency", sa.Text(), server_default="EUR", nullable=False),
        sa.Column("price_source", sa.Text(), nullable=False),
        sa.CheckConstraint("unit_price_cents > 0", name=op.f("ck_lot_prices_unit_price_cents")),
        sa.CheckConstraint(
            "price_source in ('receipt', 'habit', 'catalog')",
            name=op.f("ck_lot_prices_price_source"),
        ),
        sa.ForeignKeyConstraint(
            ["household_id"],
            ["households.id"],
            name=op.f("fk_lot_prices_household_id_households"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["food_id"],
            ["foods.id"],
            name=op.f("fk_lot_prices_food_id_foods"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["location_id"],
            ["locations.id"],
            name=op.f("fk_lot_prices_location_id_locations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lot_prices")),
        sa.UniqueConstraint(
            "household_id",
            "food_id",
            "location_id",
            "expires_on",
            "variant",
            name="uq_lot_prices_natural_key",
            postgresql_nulls_not_distinct=True,
        ),
    )

    op.create_table(
        "event_impacts",
        sa.Column("household_id", sa.UUID(), nullable=False),
        sa.Column("event_id", sa.UUID(), nullable=False),
        sa.Column("value_cents", sa.Integer(), nullable=False),
        sa.Column("currency", sa.Text(), server_default="EUR", nullable=False),
        sa.Column("co2e_g", sa.Integer(), nullable=False),
        sa.Column("weight_g", sa.Integer(), nullable=False),
        sa.Column("water_l", sa.Integer(), nullable=False),
        sa.Column("value_exact", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("rescued", sa.Boolean(), server_default="false", nullable=False),
        sa.ForeignKeyConstraint(
            ["household_id", "event_id"],
            ["events.household_id", "events.id"],
            name=op.f("fk_event_impacts_household_id_events"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("household_id", "event_id", name=op.f("pk_event_impacts")),
    )

    op.create_index(
        "ix_events_household_occurred",
        "events",
        ["household_id", "occurred_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_events_household_occurred", table_name="events")
    op.drop_table("event_impacts")
    op.drop_table("lot_prices")
    op.drop_table("food_price_habits")
    op.drop_table("food_reference_prices")
    op.drop_table("food_impacts")
    op.drop_table("household_impact_settings")
