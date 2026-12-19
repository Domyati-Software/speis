"""Index the records touched by active events, including existing history."""

from alembic import op

revision = "d643f3ca09ab"
down_revision = "b37c4a71d286"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Each snapshot is a list of [key, previous value] pairs. Project just the key.
    # JSON arrays preserve field boundaries and treat missing legacy variants as null.
    op.execute("""
        CREATE FUNCTION speis_undo_keys(home uuid, food uuid, snapshot jsonb)
        RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE COST 1000 AS $$
          SELECT ARRAY(
            SELECT jsonb_build_array(home, 'lot', k->>'food_id', k->>'location_id',
                                     k->>'expires_on', k->>'variant')::text
            FROM (
              SELECT item->0 AS k FROM jsonb_array_elements(snapshot->'lots') item
              UNION ALL
              SELECT item->0 FROM jsonb_array_elements(snapshot->'prices') item
            ) lots
            UNION ALL
            SELECT jsonb_build_array(home, 'shopping', item->0->>'food_id',
                                     lower(item->0->>'text'), item->0->>'variant')::text
            FROM jsonb_array_elements(snapshot->'shopping') item
            UNION ALL
            SELECT jsonb_build_array(home, 'link', item->0->>'source', item->0->>'key')::text
            FROM jsonb_array_elements(snapshot->'links') item
            UNION ALL
            SELECT jsonb_build_array(home, 'minimum', food)::text
            WHERE snapshot->>'previous_min_quantity' IS NOT NULL
               OR snapshot->'habit'->>'min_quantity' IS NOT NULL
            UNION ALL
            SELECT jsonb_build_array(home, 'recent_shelf_life', food, loc)::text
            FROM jsonb_object_keys(
              COALESCE(snapshot->'habit'->'recent_shelf_lives', '{}'::jsonb)
            ) loc
            UNION ALL
            SELECT jsonb_build_array(home, 'fixed_shelf_life', food, loc)::text
            FROM jsonb_object_keys(
              COALESCE(snapshot->'habit'->'fixed_shelf_lives', '{}'::jsonb)
            ) loc
          )
        $$
    """)
    # Avoid a pending list of unrelated entries on the locked read path.
    op.execute("""
        CREATE INDEX ix_events_undo_keys ON events USING gin
        (speis_undo_keys(household_id, food_id, payload))
        WITH (fastupdate = off) WHERE undone_by IS NULL
    """)


def downgrade() -> None:
    op.drop_index("ix_events_undo_keys", table_name="events")
    op.execute("DROP FUNCTION speis_undo_keys(uuid, uuid, jsonb)")
