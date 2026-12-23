import asyncio
import json
from contextlib import aclosing
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from speis.auth.sessions import SESSION_COOKIE, hash_token
from speis.config import Settings
from speis.notifications.push import Push
from speis.stock.live import StockEvents
from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import MILK, Home, command, join, signed_up


@pytest.fixture
async def ben(anna: Home, make_user: MakeUser) -> Home:
    return await join(anna, await make_user("Ben", locale="en"))


async def user_id(home: Home) -> str:
    return (await home.client.get("/api/me")).json()["id"]


async def start(home: Home) -> None:
    response = await home.client.put(f"/api/households/{home.id}/shopping/trip")
    assert response.status_code == 204, response.text


async def end(home: Home) -> None:
    response = await home.client.delete(f"/api/households/{home.id}/shopping/trip")
    assert response.status_code == 204, response.text


async def trips(home: Home) -> list[dict[str, Any]]:
    return (await home.stock())["trips"]


async def time_passes(settings: Settings, minutes: int) -> None:
    """Moves every trip and the last trip push this many minutes into the past."""
    engine = create_async_engine(settings.database_url)
    shift = {"minutes": minutes}
    ago = "- make_interval(mins => :minutes)"
    async with engine.begin() as connection:
        await connection.execute(
            text(
                f"update shopping_trips set started_at = started_at {ago}, ends_at = ends_at {ago}"
            ),
            shift,
        )
        await connection.execute(
            text(f"update households set trip_pushed_at = trip_pushed_at {ago}"), shift
        )
    await engine.dispose()


async def mute(home: Home, *, notify_trips: bool = False) -> dict[str, Any]:
    response = await home.client.patch(
        f"/api/households/{home.id}/membership", json={"notify_trips": notify_trips}
    )
    assert response.status_code == 200, response.text
    return next(h for h in response.json()["households"] if h["id"] == home.id)


async def test_a_trip_shows_for_every_member(anna: Home, ben: Home) -> None:
    before = datetime.now().astimezone()

    await start(anna)

    [trip] = await trips(ben)
    assert trip["user_id"] == await user_id(anna)
    assert datetime.fromisoformat(trip["started_at"]) >= before
    assert await trips(anna) == [trip]


async def test_starting_again_extends_the_trip_and_keeps_its_start(
    anna: Home, settings: Settings
) -> None:
    await start(anna)
    [first] = await trips(anna)
    await time_passes(settings, 90)

    await start(anna)
    await time_passes(settings, 90)

    [extended] = await trips(anna)
    started_at = datetime.fromisoformat(first["started_at"]) - timedelta(minutes=180)
    assert datetime.fromisoformat(extended["started_at"]) == started_at


async def test_fertig_ends_the_trip(anna: Home, ben: Home) -> None:
    await start(anna)

    await end(anna)

    assert await trips(ben) == []


async def test_a_trip_ends_by_itself_after_two_hours(anna: Home, settings: Settings) -> None:
    await start(anna)
    await time_passes(settings, 119)
    assert len(await trips(anna)) == 1

    await time_passes(settings, 2)

    assert await trips(anna) == []


async def test_a_trip_after_an_expired_one_starts_now(anna: Home, settings: Settings) -> None:
    await start(anna)
    await time_passes(settings, 150)
    before = datetime.now().astimezone()

    await start(anna)

    [trip] = await trips(anna)
    assert datetime.fromisoformat(trip["started_at"]) >= before


async def test_the_first_trip_pushes_the_other_members_once(
    anna: Home, ben: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    stranger = await Home.of(await make_user("Carl"))
    await signed_up(anna)
    ben_phone = await signed_up(ben)
    await signed_up(stranger)

    await start(anna)

    url, tag = f"/h/{anna.id}/shopping", f"trip:{anna.id}"
    assert pushes.sent == [
        (ben_phone, Push("Shopping", "Anna is shopping. Anything to add?", url, tag))
    ]


async def test_the_push_speaks_the_members_language(
    anna: Home, ben: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    dora = await join(anna, await make_user("Dora"))
    dora_phone = await signed_up(dora)

    await start(ben)

    assert [(e, p.title, p.body) for e, p in pushes.sent] == [
        (dora_phone, "Einkauf", "Ben ist einkaufen. Noch was dazu?")
    ]


async def test_a_muted_member_gets_no_push(
    anna: Home, ben: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    dora = await join(anna, await make_user("Dora"))
    await signed_up(ben)
    dora_phone = await signed_up(dora)
    await mute(ben)

    await start(anna)

    assert [endpoint for endpoint, _ in pushes.sent] == [dora_phone]


async def test_a_second_trip_at_the_same_time_pushes_nobody(
    anna: Home, ben: Home, pushes: FakePush
) -> None:
    anna_phone = await signed_up(anna)
    ben_phone = await signed_up(ben)
    await start(anna)

    await start(ben)
    await start(anna)

    assert [endpoint for endpoint, _ in pushes.sent] == [ben_phone]
    assert anna_phone not in [endpoint for endpoint, _ in pushes.sent]
    assert len(await trips(anna)) == 2


async def test_at_most_one_push_per_household_in_30_minutes(
    anna: Home, ben: Home, pushes: FakePush, settings: Settings
) -> None:
    ben_phone = await signed_up(ben)
    await start(anna)
    await end(anna)

    await start(anna)
    await end(anna)
    await time_passes(settings, 29)
    await start(anna)
    assert [endpoint for endpoint, _ in pushes.sent] == [ben_phone]
    await end(anna)
    await time_passes(settings, 2)
    await start(anna)

    assert [endpoint for endpoint, _ in pushes.sent] == [ben_phone, ben_phone]


async def test_trip_notifications_are_on_until_turned_off(anna: Home) -> None:
    me = (await anna.client.get("/api/me")).json()
    assert [(h["notify_trips"], h["notify_expiry"]) for h in me["households"]] == [(True, True)]

    assert (await mute(anna))["notify_trips"] is False
    me = (await anna.client.get("/api/me")).json()
    assert [(h["notify_trips"], h["notify_expiry"]) for h in me["households"]] == [(False, True)]

    assert (await mute(anna, notify_trips=True))["notify_trips"] is True


async def test_muting_one_household_leaves_the_other(anna: Home, make_user: MakeUser) -> None:
    ben = await Home.of(await make_user("Ben"))
    in_bens = await join(ben, anna.client)

    await mute(in_bens)

    me = (await anna.client.get("/api/me")).json()
    assert {h["id"]: h["notify_trips"] for h in me["households"]} == {anna.id: True, ben.id: False}


def claim(claimed: bool = True, **target: Any) -> dict[str, Any]:
    return command("shopping_claim", claimed=claimed, **(target or {"food_id": MILK}))


async def claims(home: Home) -> dict[str, str | None]:
    return {
        entry["food_id"] or entry["text"]: entry["claimed_by"] for entry in await home.shopping()
    }


async def test_a_member_claims_an_entry_and_lets_it_go(anna: Home, ben: Home) -> None:
    await anna.send(command("shopping_add", food_id=MILK))

    await ben.send(claim())
    assert await claims(anna) == {MILK: await user_id(ben)}

    await ben.send(claim(claimed=False))
    assert await claims(anna) == {MILK: None}


async def test_only_the_claimer_lets_a_claim_go(anna: Home, ben: Home) -> None:
    await anna.send(command("shopping_add", food_id=MILK))
    await ben.send(claim())

    await anna.send(claim(claimed=False))

    assert await claims(anna) == {MILK: await user_id(ben)}


async def test_a_later_claim_takes_the_entry_over(anna: Home, ben: Home) -> None:
    await anna.send(command("shopping_add", food_id=MILK))
    await ben.send(claim())

    await anna.send(claim())

    assert await claims(ben) == {MILK: await user_id(anna)}


async def test_the_basket_clears_a_claim_and_a_claim_skips_the_basket(
    anna: Home, ben: Home
) -> None:
    await anna.send(command("shopping_add", food_id=MILK), command("shopping_add", text="Brot"))
    await ben.send(claim(), claim(text="Brot"))

    await anna.send(command("shopping_check", food_id=MILK))
    await anna.send(command("shopping_check", text="Brot"), claim(text="Brot"))
    await anna.send(command("shopping_check", text="Brot", checked=False))

    assert await claims(anna) == {MILK: None, "Brot": None}


async def test_claiming_an_entry_that_is_not_on_the_list_does_nothing(anna: Home) -> None:
    [result] = await anna.send(claim())

    assert result["status"] == "applied"
    assert await anna.shopping() == []


async def test_ending_a_trip_frees_the_shoppers_open_claims(anna: Home, ben: Home) -> None:
    await anna.send(
        command("shopping_add", food_id=MILK),
        command("shopping_add", text="Brot"),
        command("shopping_add", text="Eier"),
    )
    await start(ben)
    await ben.send(claim(), claim(text="Brot"))
    await anna.send(claim(text="Eier"))

    await end(ben)

    assert await claims(anna) == {MILK: None, "Brot": None, "Eier": await user_id(anna)}


async def test_a_new_round_of_shopping_starts_without_old_claims(
    anna: Home, ben: Home, settings: Settings
) -> None:
    await anna.send(command("shopping_add", food_id=MILK))
    await start(anna)
    await ben.send(claim())
    await time_passes(settings, 150)

    await start(anna)

    assert await claims(anna) == {MILK: None}


async def test_a_second_shopper_keeps_the_claims_of_the_round(anna: Home, ben: Home) -> None:
    await anna.send(command("shopping_add", food_id=MILK))
    await start(anna)
    await anna.send(claim())

    await start(ben)

    assert await claims(ben) == {MILK: await user_id(anna)}


async def test_leaving_the_household_ends_the_trip(anna: Home, ben: Home) -> None:
    await start(ben)
    ben_id = await user_id(ben)

    response = await anna.client.delete(f"/api/households/{anna.id}/members/{ben_id}")

    assert response.status_code == 204
    assert await trips(anna) == []


@pytest.mark.parametrize("restart", [False, True])
async def test_quantity_undo_keeps_claim_released_after_trip(
    anna: Home, ben: Home, restart: bool
) -> None:
    await start(anna)
    await anna.send(command("shopping_add", food_id=MILK), claim())
    change = command("shopping_set_quantity", food_id=MILK, quantity=3)
    await ben.send(change)
    assert await claims(anna) == {MILK: await user_id(anna)}
    await end(anna)
    if restart:
        await start(anna)
    [result] = await ben.send(command("undo", event_id=change["id"]))
    assert result["status"] == "applied"
    assert await claims(anna) == {MILK: None}
    assert (await anna.shopping())[0]["quantity"] == 1


@pytest.mark.parametrize(
    "case",
    json.loads((Path(__file__).parents[2] / "shared/shopping-merges.json").read_text()),
    ids=lambda c: c["name"],
)
async def test_variant_merge_preserves_claims(anna: Home, ben: Home, case: dict[str, Any]) -> None:
    shoppers = {"anna": anna, "ben": ben}
    await start(anna)
    await start(ben)
    await anna.send(
        command("shopping_add", food_id=MILK), command("shopping_add", food_id=MILK, variant="Bio")
    )
    if case["target"]:
        await shoppers[case["target"]].send(claim())
    if case["source"]:
        await shoppers[case["source"]].send(claim(food_id=MILK, variant="Bio"))
    before = await anna.shopping()
    [result] = await anna.send(
        command("shopping_set_variant", food_id=MILK, variant="Bio", new_variant=None)
    )
    if case["conflict"]:
        assert result["reason"] == "shopping_conflict"
        assert await anna.shopping() == before
    else:
        assert result["status"] == "applied"
        [item] = await anna.shopping()
        assert item["quantity"] == 2
        expected = case["expected"]
        assert item["claimed_by"] == (await user_id(shoppers[expected]) if expected else None)


@pytest.mark.parametrize("ended", [False, True])
async def test_undo_removal_only_restores_a_claim_during_its_trip(
    anna: Home, ben: Home, ended: bool
) -> None:
    await start(anna)
    await anna.send(command("shopping_add", food_id=MILK), claim())
    remove = command("shopping_remove", food_id=MILK)
    await ben.send(remove)
    assert await anna.shopping() == []
    if ended:
        await end(anna)
        await start(anna)
    [result] = await ben.send(command("undo", event_id=remove["id"]))
    assert result["status"] == "applied"
    assert await claims(anna) == {MILK: None if ended else await user_id(anna)}


async def test_live_stock_is_household_scoped(
    anna: Home, make_user: MakeUser, settings: Settings, sessions: async_sessionmaker[AsyncSession]
) -> None:
    outsider = await Home.of(await make_user("Clara"))
    denied = await outsider.client.get(f"/api/households/{anna.id}/events/stream")
    assert denied.status_code in (403, 404)
    live = StockEvents(settings.database_url, sessions)
    token = hash_token(anna.client.cookies[SESSION_COOKIE])
    events = live.stream(UUID(str(anna.id)), token)
    async with aclosing(events), asyncio.timeout(5):
        assert await anext(events) == "data: ready\n\n"
        await start(outsider)
        pending = asyncio.ensure_future(anext(events))
        await asyncio.sleep(0.05)
        assert not pending.done()
        await start(anna)
        assert await pending == "data: changed\n\n"
        await anna.send(command("shopping_add", food_id=MILK))
        assert await anext(events) == "data: changed\n\n"
        await end(anna)
        assert await anext(events) == "data: changed\n\n"
        second = live.stream(UUID(str(anna.id)), token)
        async with aclosing(second):
            connection = live.connection
            assert await anext(second) == "data: ready\n\n"
            assert live.connection is connection
        assert connection is not None and not connection.is_closed()
        assert (await anna.client.post("/api/auth/logout")).status_code == 204
        async with sessions.begin() as db:
            await db.execute(text("select pg_notify('speis_stock', :home)"), {"home": str(anna.id)})
        with pytest.raises(StopAsyncIteration):
            await anext(events)
    assert connection.is_closed()
