from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_INSERT_TERMS = text(
    "insert into food_terms (food_id, household_id, term)"
    " select v.food_id, cast(:household_id as uuid), lower(unaccent(v.term))"
    " from unnest(cast(:food_ids as uuid[]), cast(:terms as text[])) as v (food_id, term)"
    " where btrim(v.term) <> ''"
    " on conflict do nothing"
)

_SEARCH = text(
    """
    with query as (
      select raw.q,
             case when length(raw.c) >= 4 and raw.c <> raw.q then raw.c end as q_compact
      from (
        select lower(unaccent(:q)) as q,
               regexp_replace(lower(unaccent(:q)), '[\\s-]+', '', 'g') as c
      ) raw
    )
    select t.food_id
    from food_terms t
    cross join query
    cross join lateral (
      select coalesce(starts_with(t.term, query.q_compact), false) as compact_prefix
    ) m
    left join food_habits h on h.food_id = t.food_id and h.household_id = :household_id
    where (t.household_id is null or t.household_id = :household_id)
      and t.food_id <> all(cast(:excluded as uuid[]))
      and (t.food_id = :preferred or t.term % query.q or query.q <% t.term
           or starts_with(t.term, query.q) or m.compact_prefix)
    group by t.food_id, h.add_count
    order by (cast(:preferred as uuid) is not null and bool_or(t.term = query.q)) desc,
      (t.food_id = :preferred) desc,
      max(
        greatest(
          similarity(t.term, query.q),
          word_similarity(query.q, t.term),
          case when m.compact_prefix then similarity(t.term, query.q_compact) else 0 end
        )
        + case when starts_with(t.term, query.q) or m.compact_prefix then 1.0
               when starts_with(query.q, t.term || ' ') then 0.5
               else 0 end
      ) desc,
      max(
        greatest(
          similarity(t.term, query.q),
          case when m.compact_prefix then similarity(t.term, query.q_compact) else 0 end
        )
      ) desc,
      coalesce(h.add_count, 0) desc,
      t.food_id
    limit :limit
    """
)


async def insert_terms(
    db: AsyncSession, household_id: UUID | None, terms: Iterable[tuple[UUID, str]]
) -> None:
    """Stores every name and alias normalized the way search normalizes a query."""
    pairs = list(terms)
    if pairs:
        await db.execute(
            _INSERT_TERMS,
            {
                "household_id": household_id,
                "food_ids": [food_id for food_id, _ in pairs],
                "terms": [term.strip() for _, term in pairs],
            },
        )


async def search_foods(
    db: AsyncSession,
    household_id: UUID,
    q: str,
    limit: int,
    *,
    preferred: UUID | None = None,
    excluded: frozenset[UUID] = frozenset(),
) -> list[UUID]:
    """Built-in and household foods whose terms resemble `q`, best match first. A term that `q`
    starts with as a whole word counts like a prefix, in typed search and on receipts alike: the
    first word names the product and the rest its variety, so "YOPRO BLAUBEERE" and "Gouda jung"
    find YoPro and Gouda, not Blaubeeren and Joghurt."""
    return list(
        await db.scalars(
            _SEARCH,
            {
                "q": q,
                "household_id": household_id,
                "limit": limit,
                "preferred": preferred,
                "excluded": list(excluded),
            },
        )
    )
