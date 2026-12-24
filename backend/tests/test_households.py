import asyncio
import re
import uuid
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.households.invites import InviteWindow, hash_code, invite_window
from tests.conftest import MakeUser
from tests.stock_helpers import Home, command, main_household


async def test_first_sign_in_creates_a_main_household(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    me = (await anna.get("/api/me")).json()
    household = (await anna.get(f"/api/households/{me['main_household_id']}")).json()

    assert me["households"] == [
        {
            "id": me["main_household_id"],
            "name": "Zuhause",
            "icon": "cottage",
            "role": "owner",
            "notify_expiry": True,
            "expiry_warning_days": [2, 0, -1],
            "notify_check": True,
            "check_every_days": 7,
            "combine_check_with_expiry": True,
            "notify_freezer": True,
            "freezer_after_months": 3,
            "freezer_every_days": 30,
            "notify_trips": True,
            "notify_receipts": True,
            "receipt_push_silent": True,
            "member_count": 1,
            "owner_count": 1,
            "can_personalize": True,
            "check_remind_at": None,
            "show_after_shop": True,
            "check_reminder_delay_minutes": 60,
        }
    ]
    assert [(loc["name"], loc["kind"]) for loc in household["locations"]] == [
        ("Kühlschrank", "fridge"),
        ("Gefrierfach", "freezer"),
        ("Vorratskammer", "pantry"),
    ]
    assert [m["display_name"] for m in household["members"]] == ["Anna"]


async def test_default_locations_follow_the_browser_language(make_user: MakeUser) -> None:
    ben = await make_user("Ben", locale="en")

    household = (await ben.get(f"/api/households/{await main_household(ben)}")).json()

    assert household["name"] == "Home"
    assert [loc["name"] for loc in household["locations"]] == ["Fridge", "Freezer", "Pantry"]


async def test_only_untouched_places_offer_translations(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    url = f"/api/households/{await main_household(anna)}/locations"
    added = await anna.post(url, json={"name": "Pantry", "kind": "pantry"})
    fridge, freezer, pantry, custom = added.json()["locations"]
    assert fridge["default_names"] == {"de": "Kühlschrank", "en": "Fridge"}
    assert freezer["default_names"] == {"de": "Gefrierfach", "en": "Freezer"}
    assert pantry["default_names"] == {"de": "Vorratskammer", "en": "Pantry"}
    assert custom["default_names"] is None

    await anna.patch(f"{url}/{fridge['id']}", json={"name": "Fridge"})
    reordered = await anna.put(
        f"{url}/order",
        json={"location_ids": [loc["id"] for loc in (pantry, fridge, freezer, custom)]},
    )
    first, renamed, *_ = reordered.json()["locations"]
    assert first["default_names"] == pantry["default_names"]
    assert renamed["name"] == "Fridge"
    assert renamed["default_names"] is None


@pytest.mark.parametrize(("locale", "fallback"), [("de", "Gefrierfach"), ("en", "Freezer")])
async def test_kind_changes_keep_default_names_consistent(
    make_user: MakeUser, locale: str, fallback: str
) -> None:
    anna = await make_user("Anna", locale=locale)
    home = f"/api/households/{await main_household(anna)}"
    fridge = (await anna.get(home)).json()["locations"][0]
    url = f"{home}/locations/{fridge['id']}"

    await anna.patch(url, json={"kind": "freezer"})
    changed = (await anna.get(home)).json()["locations"][0]
    assert changed["name"] == fallback
    assert changed["default_names"] == {"de": "Gefrierfach", "en": "Freezer"}

    other = (await anna.patch(url, json={"kind": "other"})).json()["locations"][0]
    assert other["name"] == fallback
    assert other["default_names"] is None
    restored = (await anna.patch(url, json={"kind": "fridge"})).json()["locations"][0]
    assert restored["name"] == fallback
    assert restored["default_names"] is None


async def test_custom_name_wins_across_kind_changes(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    home = f"/api/households/{await main_household(anna)}"
    fridge = (await anna.get(home)).json()["locations"][0]
    url = f"{home}/locations/{fridge['id']}"
    await anna.patch(url, json={"kind": "freezer", "name": "Cellar"})
    changed = (await anna.patch(url, json={"kind": "pantry"})).json()["locations"][0]
    assert changed["name"] == "Cellar"
    assert changed["default_names"] is None


@pytest.mark.parametrize(
    "path",
    [
        "",
        "/stock",
        "/foods",
        "/foods/search?q=milch",
        "/events",
        "/stats",
        "/barcodes",
        "/barcodes/4006381333931/resolve",
    ],
)
async def test_another_households_routes_are_not_found(make_user: MakeUser, path: str) -> None:
    anna = await make_user("Anna")
    mallory = await make_user("Mallory")
    household_id = await main_household(anna)

    assert (await mallory.get(f"/api/households/{household_id}{path}")).status_code == 404
    assert (await mallory.get(f"/api/households/{uuid.uuid4()}{path}")).status_code == 404


async def test_a_command_to_another_household_is_not_found(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    mallory = await make_user("Mallory")

    response = await mallory.post(f"/api/households/{await main_household(anna)}/commands", json=[])

    assert response.status_code == 404


async def invite(owner: AsyncTestClient) -> str:
    response = await owner.post(f"/api/households/{await main_household(owner)}/invites")
    assert response.status_code == 201
    return response.json()["code"]


async def test_solo_owner_can_resume_inviting_after_a_code_expires(
    make_user: MakeUser, settings: Settings
) -> None:
    anna = await make_user("Anna")
    household_id = await main_household(anna)
    url = f"/api/households/{household_id}"
    assert (await anna.get(url)).json()["needs_invite"] is True
    await invite(anna)
    assert (await anna.get(url)).json()["needs_invite"] is False

    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update invites set expires_at = now() where household_id = :id"),
            {"id": household_id},
        )
    await engine.dispose()
    assert (await anna.get(url)).json()["needs_invite"] is True


async def test_an_invite_lets_a_second_person_join(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    code = await invite(anna)

    preview = (await ben.get(f"/api/invites/{code}")).json()
    accepted = await ben.post(f"/api/invites/{code}/accept")

    assert preview | {"expires_at": None} == {
        "household_id": household_id,
        "household_name": "Zuhause",
        "invited_by": "Anna",
        "expires_at": None,
        "already_member": False,
    }
    assert accepted.status_code == 201
    assert accepted.json()["role"] == "member"
    assert accepted.json()["notify_expiry"] is False
    household = (await ben.get(f"/api/households/{household_id}")).json()
    assert household["needs_invite"] is False
    assert [m["display_name"] for m in household["members"]] == ["Anna", "Ben"]
    ben_me = (await ben.get("/api/me")).json()
    assert ben_me["main_household_id"] != household_id
    assert len(ben_me["households"]) == 2


async def test_an_invite_code_is_forgiving_about_case_and_dashes(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    code = await invite(anna)

    response = await ben.post(f"/api/invites/{code.replace('-', '').lower()}/accept")

    assert response.status_code == 201


async def test_an_invite_code_has_80_random_bits_and_older_short_codes_still_work(
    make_user: MakeUser, settings: Settings
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    code = await invite(anna)
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update invites set code_hash = :old"), {"old": hash_code("4KQ7M2XD")}
        )
    await engine.dispose()

    accepted = await ben.post("/api/invites/4kq7-m2xd/accept")

    assert re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}", code)
    assert accepted.status_code == 201


async def test_everyone_with_the_link_joins_through_the_same_code(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    household_id = await main_household(anna)
    code = await invite(anna)

    joined = [await guest.post(f"/api/invites/{code}/accept") for guest in (ben, carol)]

    assert [response.status_code for response in joined] == [201, 201]
    assert [response.json()["role"] for response in joined] == ["member", "member"]
    household = (await anna.get(f"/api/households/{household_id}")).json()
    assert [m["display_name"] for m in household["members"]] == ["Anna", "Ben", "Carol"]


async def test_joining_again_through_the_same_code_says_already_in(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    code = await invite(anna)
    first = await ben.post(f"/api/invites/{code}/accept")

    preview = (await ben.get(f"/api/invites/{code}")).json()
    again = await ben.post(f"/api/invites/{code}/accept")

    assert preview["already_member"] is True
    assert (again.status_code, again.json()) == (201, first.json())
    assert again.json()["member_count"] == 2
    household = (await anna.get(f"/api/households/{household_id}")).json()
    assert [m["display_name"] for m in household["members"]] == ["Anna", "Ben"]


async def test_a_double_tap_on_join_joins_once(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    code = await invite(anna)

    taps = await asyncio.gather(
        *(asyncio.to_thread(asyncio.run, ben.post(f"/api/invites/{code}/accept")) for _ in range(4))
    )

    assert {response.status_code for response in taps} == {201}
    household = (await anna.get(f"/api/households/{household_id}")).json()
    assert [m["display_name"] for m in household["members"]] == ["Anna", "Ben"]


@pytest.mark.parametrize(
    ("created", "last_day", "expires"),
    [
        ("2026-12-17T14:30+01:00", "2026-12-18", "2026-12-19T00:00+01:00"),
        ("2026-12-17T00:00+01:00", "2026-12-18", "2026-12-19T00:00+01:00"),
        ("2026-12-17T23:59+01:00", "2026-12-18", "2026-12-19T00:00+01:00"),
        # Already the next day in the household.
        ("2026-12-17T23:30+00:00", "2026-12-19", "2026-12-20T00:00+01:00"),
        # The night the clocks go forward: 23.5 hours to the second midnight.
        ("2027-03-27T23:30+01:00", "2027-03-28", "2027-03-29T00:00+02:00"),
        ("2027-03-28T03:30+02:00", "2027-03-29", "2027-03-30T00:00+02:00"),
        # The night the clocks go back: 48.5 hours to the second midnight.
        ("2027-10-30T00:30+02:00", "2027-10-31", "2027-11-01T00:00+01:00"),
        ("2027-10-31T02:30+01:00", "2027-11-01", "2027-11-02T00:00+01:00"),
    ],
)
def test_an_invite_works_through_the_next_day_in_the_household(
    created: str, last_day: str, expires: str
) -> None:
    window = invite_window(datetime.fromisoformat(created), ZoneInfo("Europe/Berlin"))

    assert window == InviteWindow(date.fromisoformat(last_day), datetime.fromisoformat(expires))


async def test_an_invite_closes_at_midnight_in_the_household(
    make_user: MakeUser, settings: Settings
) -> None:
    berlin = ZoneInfo("Europe/Berlin")
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    household_id = await main_household(anna)
    before = datetime.now(berlin).date()
    response = await anna.post(f"/api/households/{household_id}/invites")
    after = datetime.now(berlin).date()
    code = response.json()["code"]
    expires_at = datetime.fromisoformat(response.json()["expires_at"]).astimezone(berlin)
    last_day = date.fromisoformat(response.json()["last_day"])
    engine = create_async_engine(settings.database_url)

    async def close_in(left: timedelta) -> None:
        async with engine.begin() as connection:
            await connection.execute(
                text("update invites set expires_at = now() + :left"), {"left": left}
            )

    await close_in(timedelta(minutes=1))
    assert (await ben.post(f"/api/invites/{code}/accept")).status_code == 201
    await close_in(timedelta(0))
    await engine.dispose()

    assert last_day - timedelta(days=1) in {before, after}
    assert (expires_at.date(), expires_at.time()) == (last_day + timedelta(days=1), time(0))
    assert (await carol.get(f"/api/invites/{code}")).status_code == 404
    assert (await carol.post(f"/api/invites/{code}/accept")).status_code == 404


async def test_only_an_owner_can_invite_and_rename(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    await ben.post(f"/api/invites/{await invite(anna)}/accept")

    assert (await ben.post(f"/api/households/{household_id}/invites")).status_code == 403
    rename = await ben.patch(f"/api/households/{household_id}", json={"name": "Bens"})
    assert rename.status_code == 403
    renamed = await anna.patch(f"/api/households/{household_id}", json={"name": "Zuhause"})
    assert renamed.json()["name"] == "Zuhause"


async def test_setup_after_an_invite_cannot_personalize_a_shared_home(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    home = f"/api/households/{household_id}"
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    await ben.put("/api/me", json={"main_household_id": household_id})
    anna_id = (await anna.get("/api/me")).json()["id"]
    ben_id = (await ben.get("/api/me")).json()["id"]
    await anna.patch(f"{home}/members/{ben_id}", json={"role": "owner"})
    await anna.patch(f"{home}/members/{anna_id}", json={"role": "member"})

    # Neither a new owner nor the demoted original owner can apply a stale preview.
    for client in (ben, anna):
        households = (await client.get("/api/me")).json()["households"]
        shared = next(h for h in households if h["id"] == household_id)
        assert not shared["can_personalize"]
        body = {"onboarded": True, "starter_household_name": "Stale preview"}
        assert (await client.put("/api/me", json=body)).json()["onboarded"]
    assert (await anna.get(home)).json()["name"] == "Zuhause"


@pytest.mark.parametrize(
    "starter",
    ["untouched", "renamed", "location", "shared", "stock", "shopping", "history", "onboarded"],
)
async def test_joining_during_setup_discards_only_an_unused_starter(
    make_user: MakeUser, starter: str
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    home = await Home.of(ben)
    joined = await main_household(anna)
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    body = {"main_household_id": joined, "onboarded": True, "discard_starter_id": home.id}
    if starter == "renamed":
        await ben.patch(f"/api/households/{home.id}", json={"name": "Zuhause"})
    elif starter == "location":
        url = f"/api/households/{home.id}/locations/{home.fridge}"
        assert (await ben.patch(url, json={"name": "Cellar"})).status_code == 200
    elif starter == "shared":
        await anna.post(f"/api/invites/{await invite(ben)}/accept")
    elif starter == "stock":
        await home.send(home.add())
    elif starter == "shopping":
        await home.send(command("shopping_add", text="Brot"))
    elif starter == "history":
        await home.send(home.add(), command("use_up", lot=home.key()))
    elif starter == "onboarded":
        await ben.put("/api/me", json={"onboarded": True})

    saved = (await ben.put("/api/me", json=body)).json()
    assert saved["onboarded"]
    assert saved["main_household_id"] == joined
    expected = {joined} if starter == "untouched" else {joined, home.id}
    assert {h["id"] for h in saved["households"]} == expected
    assert (await ben.put("/api/me", json=body)).json() == saved


async def test_a_member_can_make_another_household_their_main(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    await ben.post(f"/api/invites/{await invite(anna)}/accept")

    response = await ben.put("/api/me", json={"main_household_id": household_id})

    assert response.json()["main_household_id"] == household_id
    other = await ben.put("/api/me", json={"main_household_id": str(uuid.uuid4())})
    assert other.status_code == 404


async def test_leaving_the_main_household_falls_back_to_another(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    own_household = await main_household(ben)
    household_id = await main_household(anna)
    ben_id = (await ben.get("/api/me")).json()["id"]
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    await ben.put("/api/me", json={"main_household_id": household_id})

    response = await ben.delete(f"/api/households/{household_id}/members/{ben_id}")

    assert response.status_code == 204
    assert (await ben.get("/api/me")).json()["main_household_id"] == own_household
    assert (await ben.get(f"/api/households/{household_id}")).status_code == 404


async def test_membership_rules_for_leaving_and_removing(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    household_id = await main_household(anna)
    anna_id = (await anna.get("/api/me")).json()["id"]
    carol_id = (await carol.get("/api/me")).json()["id"]
    for person in (ben, carol):
        await person.post(f"/api/invites/{await invite(anna)}/accept")
    members = f"/api/households/{household_id}/members"

    assert (await ben.delete(f"{members}/{carol_id}")).status_code == 403
    last_owner = await anna.delete(f"{members}/{anna_id}")
    assert (last_owner.status_code, last_owner.json()["detail"]) == (409, "last_owner")
    assert (await anna.delete(f"{members}/{carol_id}")).status_code == 204
    assert (await carol.get(f"/api/households/{household_id}")).status_code == 404


async def test_the_only_household_cannot_be_left(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    me = (await anna.get("/api/me")).json()

    response = await anna.delete(f"/api/households/{me['main_household_id']}/members/{me['id']}")

    assert (response.status_code, response.json()["detail"]) == (409, "only_household")


async def test_a_new_household_belongs_to_its_creator(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    created = await anna.post("/api/households", json={"name": "Ferienhaus"})

    assert created.status_code == 201
    assert created.json()["role"] == "owner"
    assert len(created.json()["locations"]) == 3
    me = (await anna.get("/api/me")).json()
    assert [h["name"] for h in me["households"]] == ["Zuhause", "Ferienhaus"]


async def test_an_owner_who_is_removed_or_demoted_loses_their_invites(
    make_user: MakeUser,
) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    household_id = await main_household(anna)
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    await carol.post(f"/api/invites/{await invite(anna)}/accept")
    ids = {
        m["display_name"]: m["user_id"]
        for m in (await anna.get(f"/api/households/{household_id}")).json()["members"]
    }
    codes = {}
    for name in ("Ben", "Carol"):
        await anna.patch(
            f"/api/households/{household_id}/members/{ids[name]}", json={"role": "owner"}
        )
        client = ben if name == "Ben" else carol
        codes[name] = (await client.post(f"/api/households/{household_id}/invites")).json()["code"]
    annas_code = await invite(anna)

    removed = await anna.delete(f"/api/households/{household_id}/members/{ids['Ben']}")
    demoted = await anna.patch(
        f"/api/households/{household_id}/members/{ids['Carol']}", json={"role": "member"}
    )

    assert (removed.status_code, demoted.status_code) == (204, 200)
    assert (await ben.post(f"/api/invites/{codes['Ben']}/accept")).status_code == 404
    assert (await ben.post(f"/api/invites/{codes['Carol']}/accept")).status_code == 404
    assert (await ben.post(f"/api/invites/{annas_code}/accept")).status_code == 201


async def test_members_add_rename_and_reorder_locations(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    base = f"/api/households/{household_id}/locations"

    added = await ben.post(base, json={"name": " Keller ", "kind": "pantry"})
    cellar = added.json()["locations"][-1]
    renamed = await ben.patch(f"{base}/{cellar['id']}", json={"name": "Vorratskeller"})
    ids = [loc["id"] for loc in renamed.json()["locations"]]
    reordered = await ben.put(f"{base}/order", json={"location_ids": [ids[-1], *ids[:-1]]})

    assert added.status_code == 201
    assert (cellar["name"], cellar["kind"], cellar["sort_order"]) == ("Keller", "pantry", 3)
    assert [loc["name"] for loc in reordered.json()["locations"]] == [
        "Vorratskeller",
        "Kühlschrank",
        "Gefrierfach",
        "Vorratskammer",
    ]
    partial = await ben.put(f"{base}/order", json={"location_ids": ids[:2]})
    assert partial.status_code == 400


async def test_only_an_empty_location_can_be_deleted(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    home = await Home.of(anna)
    base = f"/api/households/{home.id}/locations"
    await home.send(home.add(location_id=home.pantry))

    full = await anna.delete(f"{base}/{home.pantry}")
    deleted = await anna.delete(f"{base}/{home.freezer}")

    assert (full.status_code, full.json()["detail"]) == (409, "location_not_empty")
    assert deleted.status_code == 200
    assert [loc["kind"] for loc in deleted.json()["locations"]] == ["fridge", "pantry"]
    await anna.delete(f"{base}/{home.fridge}")
    await home.send(command("use_up", lot=home.key(location_id=home.pantry)))
    last = await anna.delete(f"{base}/{home.pantry}")
    assert (last.status_code, last.json()["detail"]) == (409, "last_location")


async def test_another_households_location_is_not_found(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    mallory = await make_user("Mallory")
    annas = await Home.of(anna)
    mallory_household = await main_household(mallory)
    base = f"/api/households/{mallory_household}/locations/{annas.fridge}"

    assert (await mallory.patch(base, json={"name": "Meins"})).status_code == 404
    assert (await mallory.delete(base)).status_code == 404


async def test_an_owner_hands_over_the_household_and_then_can_leave(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    anna_id = (await anna.get("/api/me")).json()["id"]
    ben_id = (await ben.get("/api/me")).json()["id"]
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    members = f"/api/households/{household_id}/members"

    assert (await ben.patch(f"{members}/{anna_id}", json={"role": "member"})).status_code == 403
    demote_self = await anna.patch(f"{members}/{anna_id}", json={"role": "member"})
    promoted = await anna.patch(f"{members}/{ben_id}", json={"role": "owner"})
    stepped_down = await anna.patch(f"{members}/{anna_id}", json={"role": "member"})

    assert (demote_self.status_code, demote_self.json()["detail"]) == (409, "last_owner")
    assert {m["display_name"]: m["role"] for m in promoted.json()["members"]} == {
        "Anna": "owner",
        "Ben": "owner",
    }
    assert stepped_down.json()["role"] == "member"
    await anna.post("/api/households", json={"name": "Wohnung"})
    assert (await anna.delete(f"{members}/{anna_id}")).status_code == 204


async def test_blank_names_are_rejected_after_trimming(make_user: MakeUser) -> None:
    home = await Home.of(await make_user("Anna"))
    path = f"/api/households/{home.id}"
    assert (await home.client.post("/api/households", json={"name": " "})).status_code == 400
    assert (await home.client.patch(path, json={"name": " "})).status_code == 400
    assert (
        await home.client.post(f"{path}/locations", json={"name": " ", "kind": "other"})
    ).status_code == 400
    assert (
        await home.client.patch(f"{path}/locations/{home.fridge}", json={"name": " "})
    ).status_code == 400


async def test_removing_a_newcomer_gives_them_a_private_household(make_user: MakeUser) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    old, shared = await main_household(ben), await main_household(anna)
    ben_id = (await ben.get("/api/me")).json()["id"]
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    await ben.put("/api/me", json={"main_household_id": shared})
    assert (await ben.delete(f"/api/households/{old}/members/{ben_id}")).status_code == 204
    assert (await anna.delete(f"/api/households/{shared}/members/{ben_id}")).status_code == 204
    assert (await ben.get(f"/api/households/{shared}")).status_code == 404
    assert (await ben.post(f"/api/households/{shared}/invites")).status_code == 404
    me = (await ben.get("/api/me")).json()
    [home] = me["households"]
    assert home["id"] == me["main_household_id"] and home["id"] not in (old, shared)
    assert home["role"] == "owner" and home["member_count"] == 1


async def test_concurrent_demotions_preserve_an_owner(make_user: MakeUser) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    home = f"/api/households/{await main_household(anna)}"
    first, second = [
        f"{home}/members/{m['user_id']}" for m in (await anna.get(home)).json()["members"]
    ]
    assert (await anna.patch(second, json={"role": "owner"})).status_code == 200
    changes = await asyncio.gather(
        anna.patch(second, json={"role": "member"}), ben.patch(first, json={"role": "member"})
    )
    assert sorted(r.status_code for r in changes) == [200, 403]
    assert sum(m["role"] == "owner" for m in (await anna.get(home)).json()["members"]) == 1


async def test_expiry_and_trip_notifications_are_independent(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    url = f"/api/households/{await main_household(anna)}/membership"
    response = await anna.patch(url, json={"notify_expiry": False})
    [home] = response.json()["households"]
    assert home["notify_trips"] and home["notify_check"] and not home["notify_expiry"]
    await anna.patch(url, json={"notify_check": False})
    [home] = (await anna.get("/api/me")).json()["households"]
    assert home["notify_trips"] and not home["notify_expiry"] and not home["notify_check"]
    await anna.patch(url, json={"notify_check": True, "notify_trips": False})
    [home] = (await anna.get("/api/me")).json()["households"]
    assert not home["notify_expiry"] and home["notify_check"] and not home["notify_trips"]


async def test_freezer_reminder_settings_update_and_validate_bounds(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    url = f"/api/households/{await main_household(anna)}/membership"

    updated = await anna.patch(
        url,
        json={"notify_freezer": False, "freezer_after_months": 6, "freezer_every_days": 14},
    )
    assert updated.status_code == 200
    [home] = updated.json()["households"]
    assert (
        home["notify_freezer"],
        home["freezer_after_months"],
        home["freezer_every_days"],
    ) == (False, 6, 14)

    for bad in (
        {"freezer_after_months": 0},
        {"freezer_after_months": 25},
        {"freezer_every_days": 0},
        {"freezer_every_days": 366},
    ):
        assert (await anna.patch(url, json=bad)).status_code == 400


async def test_changes_from_a_previous_login_are_rejected(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    me = (await anna.get("/api/me")).json()
    response = await anna.put(
        "/api/me", json={"digest_times": ["09:00"]}, headers={"x-speis-user": str(uuid.uuid4())}
    )
    assert response.status_code == 401
    assert (await anna.get("/api/me", headers={"x-speis-user": me["id"]})).json() == me


@pytest.mark.parametrize("operation", ["rename", "stock"])
async def test_writes_recheck_access_after_waiting(
    make_user: MakeUser, monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession

    from speis.db.models import Household
    from speis.households import service

    anna, ben = await make_user("Anna"), await make_user("Ben")
    await ben.post(f"/api/invites/{await invite(anna)}/accept")
    shared = await Home.of(anna)
    path = f"/api/households/{shared.id}"
    member = f"{path}/members/{(await ben.get('/api/me')).json()['id']}"
    assert (await anna.patch(member, json={"role": "owner"})).is_success
    lock = service.lock_household

    async def change_access_first(
        db: AsyncSession, household_id: uuid.UUID, *, resource: str | None = None
    ) -> Household:
        monkeypatch.setattr(service, "lock_household", lock)
        if operation == "rename":
            assert (await anna.patch(member, json={"role": "member"})).is_success
        else:
            assert (await anna.delete(member)).is_success
        return await lock(db, household_id, resource=resource)

    monkeypatch.setattr(service, "lock_household", change_access_first)
    if operation == "rename":
        assert (await ben.patch(path, json={"name": "Changed"})).status_code == 403
        assert (await anna.get(path)).json()["name"] != "Changed"
    else:
        response = await ben.post(f"{path}/commands", json=[shared.add()])
        assert response.status_code == 404
        assert await shared.lots() == []


async def test_new_households_pick_unused_icons_and_accept_explicit_icon(
    make_user: MakeUser,
) -> None:
    anna = await make_user("Anna")

    second = await anna.post("/api/households", json={"name": "Wohnung"})
    assert second.status_code == 201

    third = await anna.post("/api/households", json={"name": "Strandhaus", "icon": "beach"})
    assert third.status_code == 201

    me = (await anna.get("/api/me")).json()
    assert {h["name"]: h["icon"] for h in me["households"]} == {
        "Zuhause": "cottage",
        "Wohnung": "apartment",
        "Strandhaus": "beach",
    }

    for i in range(9):
        created = await anna.post("/api/households", json={"name": f"Haus {i}"})
        assert created.status_code == 201
    all_homes = (await anna.get("/api/me")).json()["households"]
    assert all_homes[-1]["icon"] == "cottage"


async def test_members_choose_their_own_home_icons_independently(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)

    joined = await ben.post(f"/api/invites/{await invite(anna)}/accept")
    assert joined.status_code == 201
    assert joined.json()["icon"] == "apartment"

    await anna.patch(f"/api/households/{household_id}/membership", json={"notify_trips": False})
    anna_updated = await anna.patch(
        f"/api/households/{household_id}/membership", json={"icon": "cats"}
    )
    assert anna_updated.status_code == 200
    assert anna_updated.json()["households"][0]["icon"] == "cats"
    assert anna_updated.json()["households"][0]["notify_trips"] is False
    assert anna_updated.json()["households"][0]["can_personalize"] is True

    ben_updated = await ben.patch(
        f"/api/households/{household_id}/membership", json={"icon": "dogs"}
    )
    assert ben_updated.status_code == 200
    ben_by_id = {h["id"]: h["icon"] for h in ben_updated.json()["households"]}
    assert ben_by_id[household_id] == "dogs"

    anna_me = (await anna.get("/api/me")).json()["households"]
    assert {h["id"]: h["icon"] for h in anna_me}[household_id] == "cats"

    invalid = await anna.patch(
        f"/api/households/{household_id}/membership", json={"icon": "castle"}
    )
    assert invalid.status_code == 400
    invalid_new = await anna.post("/api/households", json={"name": "Burg", "icon": "castle"})
    assert invalid_new.status_code == 400


async def test_onboarding_sets_starter_household_icon_atomically(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    response = await anna.put(
        "/api/me",
        json={
            "onboarded": True,
            "starter_household_name": "Annas Zuhause",
            "starter_household_icon": "pets",
        },
    )
    assert response.status_code == 200
    home = response.json()["households"][0]
    assert home["name"] == "Annas Zuhause"
    assert home["icon"] == "pets"
    assert response.json()["onboarded"] is True
