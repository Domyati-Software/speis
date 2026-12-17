"""Keep each user's reminder schedule and the last scheduled local time sent."""

from alembic import op

revision = "b73cde01f462"
down_revision = "5d3b9e1f7a24"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET CONSTRAINTS fk_users_main_household_memberships IMMEDIATE")
    op.execute("ALTER TABLE memberships ADD COLUMN last_digest_slot timestamp")
    op.execute("""
        UPDATE memberships m SET last_digest_slot = m.digest_sent_on + u.digest_time
        FROM users u WHERE u.id = m.user_id AND m.digest_sent_on IS NOT NULL
    """)
    op.drop_column("memberships", "digest_sent_on")
    op.execute("""
        ALTER TABLE users
        ALTER COLUMN digest_time DROP DEFAULT,
        ALTER COLUMN digest_time TYPE time[] USING ARRAY[digest_time],
        ALTER COLUMN digest_time SET DEFAULT '{08:00}'
    """)
    op.alter_column("users", "digest_time", new_column_name="digest_times")
    op.create_check_constraint("digest_times", "users", "cardinality(digest_times) > 0")
    op.execute("SET CONSTRAINTS fk_users_main_household_memberships DEFERRED")


def downgrade() -> None:
    op.drop_constraint(op.f("ck_users_digest_times"), "users", type_="check")
    op.execute("""
        ALTER TABLE users
        ALTER COLUMN digest_times DROP DEFAULT,
        ALTER COLUMN digest_times TYPE time USING digest_times[1],
        ALTER COLUMN digest_times SET DEFAULT '08:00'
    """)
    op.alter_column("users", "digest_times", new_column_name="digest_time")
    op.execute("ALTER TABLE memberships ALTER COLUMN last_digest_slot TYPE date")
    op.alter_column("memberships", "last_digest_slot", new_column_name="digest_sent_on")
