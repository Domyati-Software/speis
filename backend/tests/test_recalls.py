from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import respx
from sqlalchemy import update
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.db.models import RecallFeedState
from speis.foods.catalog import built_in_food_id
from speis.recalls.feed import FEED_SOURCE, parse_rss
from speis.recalls.matching import RecallTarget, StockedFood, match_recall_to_stock
from speis.recalls.routes import _catalog_single_tokens
from tests.conftest import (
    EMAIL_INGEST_MAIL_DOMAIN,
    EMAIL_INGEST_SECRET,
    PUBLIC_URL,
    VAPID_PRIVATE_KEY,
    VAPID_PUBLIC_KEY,
    MakeUser,
)
from tests.stock_helpers import MILK, Home, command

FIXTURE_XML = (Path(__file__).parent / "fixtures" / "lebensmittelwarnung.xml").read_bytes()
FEED_URL = "https://www.lebensmittelwarnung.de/test-feed/lebensmittel.xml"


def test_parse_rss_extracts_structured_fields_and_deduplicates_states() -> None:
    items = parse_rss(FIXTURE_XML, now=datetime(2026, 12, 19, tzinfo=UTC))
    assert len(items) == 6

    salami = items[0]
    assert salami.title == "Fenchelsalami 150 Gramm"
    assert salami.product_description == "Ökoland Fenchelsalami 150 Gramm"
    assert salami.manufacturer == "Ökoland GmbH Nord, Georgstrasse 3-5, 31515 Wunstorf"
    assert salami.reason == "Fremdkörper"
    assert salami.packaging == "150 Gramm Schlauchblisterverpackung"
    assert salami.lot_number == "3819988, 3819989"
    assert salami.best_before == "25.12.2026 / 3819988\n29.12.2026 / 3819989"
    assert salami.states == ("Baden-Württemberg", "Bayern", "Berlin", "Niedersachsen")
    assert salami.link.startswith("https://www.lebensmittelwarnung.de/")
    assert salami.published_at == datetime(2026, 12, 18, 14, 10, tzinfo=UTC)

    knackwurst = items[5]
    assert knackwurst.title == "Knackwurst ohne Kümmel"


def test_parse_rss_skips_unsafe_links_and_rejects_malformed_xml() -> None:
    xml = b"""<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item><title>Bad Link</title><link>javascript:alert(1)</link></item>
      <item><title>Valid Item</title><link>https://www.lebensmittelwarnung.de/ok.html</link></item>
    </channel></rss>"""
    items = parse_rss(xml)
    assert [item.title for item in items] == ["Valid Item"]

    with pytest.raises(ValueError, match="Missing RSS channel"):
        parse_rss(b"<notrss />")


def test_matching_is_conservative_and_uses_synonyms_and_varieties() -> None:
    catalog_tokens = _catalog_single_tokens()
    salami_food = StockedFood(
        food_id=built_in_food_id("salami"),
        name_de="Salami",
        name_en="Salami",
        aliases=("Rohwurst",),
    )
    milk_food = StockedFood(
        food_id=built_in_food_id("milk"),
        name_de="Milch",
        name_en="Fresh milk",
        aliases=("Frischmilch", "Vollmilch"),
    )
    oat_milk_food = StockedFood(
        food_id=built_in_food_id("oat_milk"),
        name_de="Haferdrink",
        name_en="Oat milk",
        aliases=("Hafermilch",),
    )
    butter_food = StockedFood(
        food_id=built_in_food_id("butter"),
        name_de="Butter",
        name_en="Butter",
    )
    yogurt_food = StockedFood(
        food_id=built_in_food_id("yogurt"),
        name_de="Joghurt",
        name_en="Yogurt",
        variants=("Vanille",),
    )
    spices_food = StockedFood(
        food_id=uuid4(),
        name_de="Gewürze",
        name_en="Spices",
        needs_variant=True,
        variants=("Chilli Powder", "Zimt"),
    )
    stocked = [salami_food, milk_food, oat_milk_food, butter_food, yogurt_food, spices_food]

    # German compound-head match: Salami matches Fenchelsalami.
    salami_matches = match_recall_to_stock(
        RecallTarget(
            id="r1",
            title="Fenchelsalami 150 Gramm",
            product_description="Ökoland Fenchelsalami 150 Gramm",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert [m.food_id for m in salami_matches] == [salami_food.food_id]

    # Distinct catalog food: Hafermilch matches oat_milk, NOT dairy milk.
    oat_matches = match_recall_to_stock(
        RecallTarget(
            id="r2",
            title="Bio Hafermilch Barista 1 Liter",
            product_description="Bio Hafermilch Barista 1 Liter",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert [m.food_id for m in oat_matches] == [oat_milk_food.food_id]

    # No false alarm: Erdnussbutter must NOT match dairy Butter.
    peanut_butter_matches = match_recall_to_stock(
        RecallTarget(
            id="r3",
            title="Cremige Erdnussbutter 350g",
            product_description="Cremige Erdnussbutter 350g",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert peanut_butter_matches == []

    # No false alarm: flavor-only variant "Vanille" on Joghurt must NOT match Vanille-Eis.
    ice_cream_matches = match_recall_to_stock(
        RecallTarget(
            id="r4",
            title="Vanille-Eis 500 ml",
            product_description="Bourbon Vanille Eiscreme",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert ice_cream_matches == []

    # needs_variant food matches via its variety ("Chilli Powder"), not generic "Gewürze".
    spice_matches = match_recall_to_stock(
        RecallTarget(
            id="r5",
            title="SCHANI Chilli Powder - Extra Hot",
            product_description="SCHANI Chilli Powder - Extra Hot",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert len(spice_matches) == 1
    assert spice_matches[0].food_id == spices_food.food_id
    assert spice_matches[0].variants == ("Chilli Powder",)

    # Reason/allergen text is never part of RecallTarget: Mochi with milk allergen must not match.
    mochi_matches = match_recall_to_stock(
        RecallTarget(
            id="r6",
            title="Mochi mit Kokos-Pandan-Geschmack, 180 Gramm",
            product_description="Mochi mit Kokos-Pandan-Geschmack",
        ),
        stocked,
        catalog_single_tokens=catalog_tokens,
    )
    assert mochi_matches == []


@pytest.fixture
def settings(clean_database: str) -> Settings:
    return Settings(
        database_url=clean_database,
        public_url=PUBLIC_URL,
        google_client_id="test-client-id",
        google_client_secret="test-client-secret",
        cookie_secret=b"test-cookie-secret-with-32-bytes",
        email_ingest_secret=EMAIL_INGEST_SECRET,
        email_ingest_mail_domain=EMAIL_INGEST_MAIL_DOMAIN,
        vapid_public_key=VAPID_PUBLIC_KEY,
        vapid_private_key=VAPID_PRIVATE_KEY,
        recall_feed_url=FEED_URL,
    )


async def _add_food(home: Home, food_id: str, variant: str | None = None) -> None:
    payload: dict[str, object] = {
        "food_id": food_id,
        "location_id": home.fridge,
        "expires_on": "2026-12-28",
        "date_kind": "best_before",
    }
    if variant is not None:
        payload["variant"] = variant
    await home.send(command("add", **payload))


@pytest.mark.asyncio
async def test_recalls_api_caches_matches_and_dismisses_per_household(
    make_user: MakeUser,
    respx_mock: respx.Router,
) -> None:
    feed_route = respx_mock.get(FEED_URL).respond(
        200,
        content=FIXTURE_XML,
        headers={"etag": '"v1"'},
    )

    anna = await make_user("Anna")
    home = await Home.of(anna)

    # Empty stock returns no alerts without error.
    empty = await anna.get(f"/api/households/{home.id}/recalls")
    assert empty.status_code == 200
    assert empty.json() == []
    assert feed_route.call_count == 1

    # Add Salami (matches Fenchelsalami) and Milk (must NOT match Hafermilch or Mochi allergen).
    salami_id = str(built_in_food_id("salami"))
    await _add_food(home, salami_id)
    await _add_food(home, MILK)

    # Second request within TTL serves from DB cache without re-fetching upstream.
    # Salami matches Fenchelsalami (by name) and Knackmettwurst (via Mettwurst alias), newest first.
    first = await anna.get(f"/api/households/{home.id}/recalls")
    assert first.status_code == 200
    alerts = first.json()
    assert [a["title"] for a in alerts] == ["Fenchelsalami 150 Gramm", "Knackwurst ohne Kümmel"]
    assert alerts[0]["reason"] == "Fremdkörper"
    assert [m["food_id"] for m in alerts[0]["matched_foods"]] == [salami_id]
    assert feed_route.call_count == 1

    # Dismiss Fenchelsalami for household A.
    recall_id = alerts[0]["id"]
    other_recall_id = alerts[1]["id"]
    dismiss = await anna.post(f"/api/households/{home.id}/recalls/{recall_id}/dismiss")
    assert dismiss.status_code == 204
    # Idempotent repeat dismiss.
    dismiss_again = await anna.post(f"/api/households/{home.id}/recalls/{recall_id}/dismiss")
    assert dismiss_again.status_code == 204

    after_dismiss = await anna.get(f"/api/households/{home.id}/recalls")
    assert after_dismiss.status_code == 200
    assert [a["id"] for a in after_dismiss.json()] == [other_recall_id]

    # Household B still sees both recalls (dismissals are per-household).
    ben = await make_user("Ben")
    ben_home = await Home.of(ben)
    await _add_food(ben_home, salami_id)
    ben_alerts = await ben.get(f"/api/households/{ben_home.id}/recalls")
    assert ben_alerts.status_code == 200
    assert [a["id"] for a in ben_alerts.json()] == [recall_id, other_recall_id]

    # Restore dismissal for household A.
    restore = await anna.delete(f"/api/households/{home.id}/recalls/{recall_id}/dismiss")
    assert restore.status_code == 204
    restored = await anna.get(f"/api/households/{home.id}/recalls")
    assert [a["id"] for a in restored.json()] == [recall_id, other_recall_id]


@pytest.mark.asyncio
async def test_recalls_api_degrades_gracefully_on_upstream_failure_and_304(
    make_user: MakeUser,
    settings: Settings,
    respx_mock: respx.Router,
) -> None:
    feed_route = respx_mock.get(FEED_URL).mock(
        side_effect=[
            httpx.ConnectTimeout("timeout"),
            httpx.Response(200, content=FIXTURE_XML, headers={"etag": '"v2"'}),
            httpx.Response(304),
        ]
    )

    clara = await make_user("Clara")
    home = await Home.of(clara)
    salami_id = str(built_in_food_id("salami"))
    await _add_food(home, salami_id)

    # First call fails upstream -> returns 200 with empty list, never 500.
    offline = await clara.get(f"/api/households/{home.id}/recalls")
    assert offline.status_code == 200
    assert offline.json() == []
    assert feed_route.call_count == 1

    # Immediate retry is rate-limited by RETRY_COOLDOWN.
    throttled = await clara.get(f"/api/households/{home.id}/recalls")
    assert throttled.status_code == 200
    assert feed_route.call_count == 1

    # Age last_attempt_at past cooldown -> next call succeeds and populates cache.
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.begin() as conn:
            await conn.execute(
                update(RecallFeedState)
                .where(RecallFeedState.source == FEED_SOURCE)
                .values(last_attempt_at=datetime.now(UTC) - timedelta(hours=2))
            )
        recovered = await clara.get(f"/api/households/{home.id}/recalls")
        assert recovered.status_code == 200
        assert len(recovered.json()) == 2
        assert feed_route.call_count == 2

        # Age cache past TTL -> sends If-None-Match and accepts 304 without losing cache.
        async with engine.begin() as conn:
            await conn.execute(
                update(RecallFeedState)
                .where(RecallFeedState.source == FEED_SOURCE)
                .values(
                    last_fetched_at=datetime.now(UTC) - timedelta(hours=2),
                    last_attempt_at=datetime.now(UTC) - timedelta(hours=2),
                )
            )
        not_modified = await clara.get(f"/api/households/{home.id}/recalls")
        assert not_modified.status_code == 200
        assert len(not_modified.json()) == 2
        assert feed_route.call_count == 3
        assert feed_route.calls[-1].request.headers.get("if-none-match") == '"v2"'
    finally:
        await engine.dispose()
