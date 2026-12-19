"""Household food recall alerts API."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from functools import cache
from typing import Any
from uuid import UUID

from litestar import Controller, Request, delete, get, post
from litestar.datastructures import State
from litestar.di import NamedDependency
from litestar.params import FromPath
from msgspec import Struct
from sqlalchemy import delete as sql_delete
from sqlalchemy import exists, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.config import Settings
from speis.db.models import Food, FoodRecall, LotRow, RecallDismissal, User
from speis.foods.catalog import load_catalog
from speis.recalls.feed import sync_recalls
from speis.recalls.matching import (
    RecallTarget,
    StockedFood,
    _meaningful_tokens,
    match_recall_to_stock,
)


class MatchedFood(Struct):
    food_id: UUID
    variants: list[str]


class RecallAlert(Struct):
    id: str
    title: str
    product_description: str
    manufacturer: str | None
    reason: str | None
    packaging: str | None
    best_before: str | None
    lot_number: str | None
    states: list[str]
    link: str
    published_at: datetime
    matched_foods: list[MatchedFood]


@cache
def _catalog_single_tokens() -> frozenset[str]:
    """Single-word normalized terms from built-in foods, so compound-suffix matching does not
    let a generic food like Milch match a distinct built-in food like Hafermilch."""
    tokens: set[str] = set()
    for food in load_catalog().foods:
        for text in (food.name.de, food.name.en, *food.aliases):
            words = _meaningful_tokens(text)
            if len(words) == 1:
                tokens.add(words[0])
    return frozenset(tokens)


async def _stocked_foods(db: AsyncSession, household_id: UUID) -> list[StockedFood]:
    rows = (
        await db.execute(
            select(Food, LotRow.variant, LotRow.receipt_text)
            .join(LotRow, LotRow.food_id == Food.id)
            .where(LotRow.household_id == household_id)
        )
    ).all()
    if not rows:
        return []

    foods_by_id: dict[UUID, Food] = {}
    variants_by_id: dict[UUID, dict[str, None]] = defaultdict(dict)
    receipts_by_id: dict[UUID, dict[str, None]] = defaultdict(dict)
    for food, variant, receipt_text in rows:
        foods_by_id[food.id] = food
        if variant:
            variants_by_id[food.id][variant] = None
        if receipt_text:
            receipts_by_id[food.id][receipt_text] = None

    return [
        StockedFood(
            food_id=food_id,
            name_de=food.name_de,
            name_en=food.name_en,
            aliases=tuple(food.aliases),
            needs_variant=food.needs_variant,
            variants=tuple(variants_by_id[food_id]),
            receipt_texts=tuple(receipts_by_id[food_id]),
        )
        for food_id, food in foods_by_id.items()
    ]


class RecallsController(Controller):
    path = "/recalls"

    @get("")
    async def list_recalls(
        self,
        household_id: FromPath[UUID],
        db_session: NamedDependency[AsyncSession],
        settings: NamedDependency[Settings],
    ) -> list[RecallAlert]:
        """Active official German food recalls matching this household's current stock."""
        if settings.recall_feed_url is not None:
            await sync_recalls(db_session, settings.recall_feed_url, settings.public_url)

        stocked = await _stocked_foods(db_session, household_id)
        if not stocked:
            return []

        dismissed = exists().where(
            RecallDismissal.household_id == household_id,
            RecallDismissal.recall_id == FoodRecall.id,
        )
        recalls = list(
            await db_session.scalars(
                select(FoodRecall)
                .where(FoodRecall.active.is_(True), ~dismissed)
                .order_by(FoodRecall.published_at.desc(), FoodRecall.id.asc())
            )
        )
        if not recalls:
            return []

        catalog_tokens = _catalog_single_tokens()
        alerts: list[RecallAlert] = []
        for recall in recalls:
            matches = match_recall_to_stock(
                RecallTarget(
                    id=recall.id,
                    title=recall.title,
                    product_description=recall.product_description,
                ),
                stocked,
                catalog_single_tokens=catalog_tokens,
            )
            if not matches:
                continue
            alerts.append(
                RecallAlert(
                    id=recall.id,
                    title=recall.title,
                    product_description=recall.product_description,
                    manufacturer=recall.manufacturer,
                    reason=recall.reason,
                    packaging=recall.packaging,
                    best_before=recall.best_before,
                    lot_number=recall.lot_number,
                    states=list(recall.states),
                    link=recall.link,
                    published_at=recall.published_at,
                    matched_foods=[
                        MatchedFood(food_id=item.food_id, variants=list(item.variants))
                        for item in matches
                    ],
                )
            )
        return alerts

    @post("/{recall_id:str}/dismiss", status_code=204)
    async def dismiss_recall(
        self,
        household_id: FromPath[UUID],
        recall_id: FromPath[str],
        request: Request[User, Any, State],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Dismisses a recall notice for this household."""
        await db_session.execute(
            pg_insert(RecallDismissal)
            .values(
                household_id=household_id,
                recall_id=recall_id,
                dismissed_by=request.user.id,
            )
            .on_conflict_do_nothing()
        )

    @delete("/{recall_id:str}/dismiss", status_code=204)
    async def restore_recall(
        self,
        household_id: FromPath[UUID],
        recall_id: FromPath[str],
        db_session: NamedDependency[AsyncSession],
    ) -> None:
        """Restores a previously dismissed recall notice for this household."""
        await db_session.execute(
            sql_delete(RecallDismissal).where(
                RecallDismissal.household_id == household_id,
                RecallDismissal.recall_id == recall_id,
            )
        )
