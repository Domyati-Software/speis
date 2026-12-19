"""Cached fetcher and parser for the official BVL food recall RSS feed (lebensmittelwarnung.de)."""

from __future__ import annotations

import hashlib
import html
import logging
import re
import xml.etree.ElementTree as ET
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import anyio
import httpx
import msgspec
from litestar import Litestar
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.off import user_agent
from speis.config import Settings
from speis.db.models import FoodRecall, RecallFeedState

logger = logging.getLogger(__name__)

FEED_SOURCE = "lebensmittelwarnung"
# BVL's RSS feed advertises <ttl>60</ttl>.
CACHE_TTL = timedelta(minutes=60)
RETRY_COOLDOWN = timedelta(minutes=10)
ACTIVE_WINDOW = timedelta(days=60)
TIMEOUT_SECONDS = 4.0
MAX_FEED_BYTES = 2 * 1024 * 1024

_BOLD_FIELD = re.compile(r"<b>\s*([^<]+?)\s*</b>", re.IGNORECASE)
_HTML_TAG = re.compile(r"<[^>]+>")
_BR_TAG = re.compile(r"<br\s*/?>", re.IGNORECASE)


class ParsedRecall(msgspec.Struct, frozen=True):
    id: str
    external_id: str
    title: str
    product_description: str
    manufacturer: str | None
    reason: str | None
    packaging: str | None
    best_before: str | None
    lot_number: str | None
    states: tuple[str, ...]
    link: str
    published_at: datetime


def recall_id_for(external_id: str) -> str:
    return hashlib.sha256(external_id.encode("utf-8")).hexdigest()[:24]


def _clean_html_value(raw: str) -> str | None:
    text = _BR_TAG.sub("\n", raw)
    text = _HTML_TAG.sub(" ", text)
    text = html.unescape(text).replace("\xa0", " ")
    lines = [" ".join(line.split()) for line in text.splitlines()]
    cleaned = "\n".join(line for line in lines if line).strip(" :")
    return cleaned or None


def _collapse_inline(value: str | None) -> str | None:
    if value is None:
        return None
    collapsed = " ".join(value.split())
    return collapsed or None


def _parse_description(description: str) -> dict[str, str]:
    """Extracts structured <b>Label:</b> value pairs from BVL's RSS CDATA HTML."""
    matches = list(_BOLD_FIELD.finditer(description))
    fields: dict[str, str] = {}
    for index, match in enumerate(matches):
        label = html.unescape(match.group(1)).strip().rstrip(":").casefold()
        start = match.end()
        end = matches[index + 1].start() if index + 1 < len(matches) else len(description)
        value = _clean_html_value(description[start:end])
        if value:
            fields[label] = value
    return fields


def _field_starting(fields: dict[str, str], prefix: str) -> str | None:
    for key, value in fields.items():
        if key.startswith(prefix):
            return value
    return None


def _parse_states(raw: str | None) -> tuple[str, ...]:
    if not raw:
        return ()
    seen: dict[str, None] = {}
    for part in raw.split(","):
        state = " ".join(part.split())
        if state:
            seen[state] = None
    return tuple(seen)


def _valid_http_url(url: str) -> bool:
    parsed = urlsplit(url)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _parse_pub_date(raw: str | None, fallback: datetime) -> datetime:
    if not raw:
        return fallback
    try:
        parsed = parsedate_to_datetime(raw.strip())
    except (TypeError, ValueError):
        return fallback
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def parse_rss(xml_bytes: bytes, *, now: datetime | None = None) -> list[ParsedRecall]:
    """Parses the official BVL lebensmittelwarnung.de RSS 2.0 XML into structured recalls."""
    if len(xml_bytes) > MAX_FEED_BYTES:
        raise ValueError("Recall feed exceeds size limit")
    root = ET.fromstring(xml_bytes)
    channel = root.find("channel")
    if channel is None:
        raise ValueError("Missing RSS channel element")

    fallback_now = (now or datetime.now(UTC)).astimezone(UTC)
    items: list[ParsedRecall] = []
    seen_ids: set[str] = set()

    for element in channel.findall("item"):
        title = _collapse_inline(html.unescape(element.findtext("title") or ""))
        link = (element.findtext("link") or "").strip()
        if not title or not link or not _valid_http_url(link):
            continue
        external_id = (element.findtext("guid") or link).strip()
        item_id = recall_id_for(external_id)
        if item_id in seen_ids:
            continue
        seen_ids.add(item_id)

        fields = _parse_description(element.findtext("description") or "")
        product_description = (
            _collapse_inline(_field_starting(fields, "produktbezeichnung")) or title
        )
        items.append(
            ParsedRecall(
                id=item_id,
                external_id=external_id,
                title=title,
                product_description=product_description,
                manufacturer=_collapse_inline(_field_starting(fields, "hersteller")),
                reason=_collapse_inline(_field_starting(fields, "grund der meldung")),
                packaging=_collapse_inline(_field_starting(fields, "verpackungseinheit")),
                best_before=_field_starting(fields, "haltbarkeit"),
                lot_number=_collapse_inline(_field_starting(fields, "chargennummer")),
                states=_parse_states(_field_starting(fields, "betroffene bundesl")),
                link=link,
                published_at=_parse_pub_date(element.findtext("pubDate"), fallback_now),
            )
        )
    return items


async def sync_recalls(
    db: AsyncSession,
    feed_url: str,
    public_url: str,
    *,
    force: bool = False,
    now: datetime | None = None,
) -> bool:
    """Refreshes the cached food recalls from `feed_url` when stale.

    Coordinates across processes via `recall_feed_state` with `FOR UPDATE SKIP LOCKED`.
    Never raises on network, HTTP, or XML errors so offline or degraded upstream states
    never break household requests. Returns True if a refresh succeeded (200 or 304).
    """
    current = (now or datetime.now(UTC)).astimezone(UTC)
    await db.execute(pg_insert(RecallFeedState).values(source=FEED_SOURCE).on_conflict_do_nothing())
    state = (
        await db.scalars(
            select(RecallFeedState)
            .where(RecallFeedState.source == FEED_SOURCE)
            .with_for_update(skip_locked=True)
        )
    ).one_or_none()
    if state is None:
        return False

    if not force:
        if state.last_fetched_at is not None and current - state.last_fetched_at < CACHE_TTL:
            return False
        if state.last_attempt_at is not None and current - state.last_attempt_at < RETRY_COOLDOWN:
            return False

    state.last_attempt_at = current
    headers = {
        "user-agent": user_agent(public_url),
        "accept": "application/rss+xml, application/xml",
    }
    if not force and state.etag:
        headers["if-none-match"] = state.etag
    if not force and state.last_modified:
        headers["if-modified-since"] = state.last_modified

    try:
        async with httpx.AsyncClient(
            timeout=TIMEOUT_SECONDS, follow_redirects=True, headers=headers
        ) as http:
            response = await http.get(feed_url)
        if response.status_code == 304:
            state.last_fetched_at = current
            return True
        response.raise_for_status()
        parsed = parse_rss(response.content, now=current)
    except (httpx.HTTPError, ET.ParseError, ValueError) as error:
        logger.warning("Food recall feed refresh failed: %s", error)
        return False

    cutoff = current - ACTIVE_WINDOW
    active_ids: list[str] = []
    for item in parsed:
        is_active = item.published_at >= cutoff
        if is_active:
            active_ids.append(item.id)
        await db.execute(
            pg_insert(FoodRecall)
            .values(
                id=item.id,
                external_id=item.external_id,
                title=item.title,
                product_description=item.product_description,
                manufacturer=item.manufacturer,
                reason=item.reason,
                packaging=item.packaging,
                best_before=item.best_before,
                lot_number=item.lot_number,
                states=list(item.states),
                link=item.link,
                published_at=item.published_at,
                fetched_at=current,
                active=is_active,
            )
            .on_conflict_do_update(
                index_elements=[FoodRecall.id],
                set_={
                    "title": item.title,
                    "product_description": item.product_description,
                    "manufacturer": item.manufacturer,
                    "reason": item.reason,
                    "packaging": item.packaging,
                    "best_before": item.best_before,
                    "lot_number": item.lot_number,
                    "states": list(item.states),
                    "link": item.link,
                    "published_at": item.published_at,
                    "fetched_at": current,
                    "active": is_active,
                },
            )
        )

    deactivate = update(FoodRecall).where(FoodRecall.active.is_(True))
    if active_ids:
        deactivate = deactivate.where(FoodRecall.id.notin_(active_ids))
    await db.execute(deactivate.values(active=False))

    state.last_fetched_at = current
    state.etag = response.headers.get("etag")
    state.last_modified = response.headers.get("last-modified")
    return True


def refresh_recalls_hourly(
    sessionmaker: Callable[[], AsyncSession],
    settings: Settings,
) -> Callable[[Litestar], AbstractAsyncContextManager[None]]:
    """Refreshes the cached BVL food recall feed every hour in the background.

    Waits one interval first so startup is never blocked and short-lived test apps make no
    network calls. Multiple workers share state through `recall_feed_state`.
    """

    @asynccontextmanager
    async def lifespan(_: Litestar) -> AsyncIterator[None]:
        feed_url = settings.recall_feed_url
        if feed_url is None:
            yield
            return

        async def run() -> None:
            while True:
                await anyio.sleep(CACHE_TTL.total_seconds())
                try:
                    async with sessionmaker() as db, db.begin():
                        await sync_recalls(db, feed_url, settings.public_url)
                except Exception:
                    logger.exception("Background food recall refresh failed")

        async with anyio.create_task_group() as tasks:
            tasks.start_soon(run)
            yield
            tasks.cancel_scope.cancel()

    return lifespan
