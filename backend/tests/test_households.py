import asyncio
import re
import uuid

import pytest
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from speis.config import Settings
from speis.households.invites import hash_code
from tests.conftest import FakeGoogle, MakeUser, main_household, sign_in
from tests.stock_helpers import Home, command


async def test_first_sign_in_creates_a_main_household(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    me = (await anna.get("/api/me")).json()
    household = (await anna.get(f"/api/households/{me['main_household_id']}")).json()

    assert me["households"] == [
        {
            "id": me["main_household_id"],
            "name": "Haushalt von Anna",
            "role": "owner",
            "notify_expiry": True,
            "notify_trips": True,
            "member_count": 1,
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

    assert household["name"] == "Ben's household"
    assert [loc["name"] for loc in household["locations"]] == ["Fridge", "Freezer", "Pantry"]


async def test_signing_in_again_keeps_the_same_household(
    client: AsyncTestClient, fake_google: FakeGoogle
) -> None:
    await sign_in(client, fake_google)
    first = (await client.get("/api/me")).json()

    await sign_in(client, fake_google)
    second = (await client.get("/api/me")).json()

    assert second["main_household_id"] == first["main_household_id"]
    assert len(second["households"]) == 1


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


async def test_an_invite_lets_a_second_person_join(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    household_id = await main_household(anna)
    code = await invite(anna)

    preview = (await ben.get(f"/api/invites/{code}")).json()
    accepted = await ben.post(f"/api/invites/{code}/accept")

    assert preview | {"expires_at": None} == {
        "household_id": household_id,
        "household_name": "Haushalt von Anna",
        "invited_by": "Anna",
        "expires_at": None,
        "already_member": False,
    }
    assert accepted.status_code == 201
    assert accepted.json()["role"] == "member"
    assert accepted.json()["notify_expiry"] is True
    household = (await ben.get(f"/api/households/{household_id}")).json()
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


async def test_an_invite_works_only_once(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    carol = await make_user("Carol")
    code = await invite(anna)
    await ben.post(f"/api/invites/{code}/accept")

    assert (await carol.get(f"/api/invites/{code}")).status_code == 404
    assert (await carol.post(f"/api/invites/{code}/accept")).status_code == 404


async def test_an_expired_invite_is_not_found(make_user: MakeUser, settings: Settings) -> None:
    anna = await make_user("Anna")
    ben = await make_user("Ben")
    code = await invite(anna)
    engine = create_async_engine(settings.database_url)
    async with engine.begin() as connection:
        await connection.execute(
            text("update invites set expires_at = now() - interval '1 second'")
        )
    await engine.dispose()

    assert (await ben.post(f"/api/invites/{code}/accept")).status_code == 404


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
    assert [h["name"] for h in me["households"]] == ["Haushalt von Anna", "Ferienhaus"]


async def test_an_owner_who_is_removed_or_demoted_loses_their_unused_invites(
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
    assert home["notify_trips"] and not home["notify_expiry"]
    await anna.patch(url, json={"notify_trips": False})
    [home] = (await anna.get("/api/me")).json()["households"]
    assert not home["notify_expiry"] and not home["notify_trips"]


async def test_changes_from_a_previous_login_are_rejected(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    me = (await anna.get("/api/me")).json()
    response = await anna.put(
        "/api/me", json={"digest_time": "09:00"}, headers={"x-speis-user": str(uuid.uuid4())}
    )
    assert response.status_code == 401
    assert (await anna.get("/api/me", headers={"x-speis-user": me["id"]})).json() == me


async def test_two_invites_for_one_join_consume_only_one_code(make_user: MakeUser) -> None:
    anna, ben = await make_user("Anna"), await make_user("Ben")
    codes = [await invite(anna), await invite(anna)]
    joined = await asyncio.gather(*(ben.post(f"/api/invites/{code}/accept") for code in codes))
    assert all(r.is_success for r in joined)
    assert len((await ben.get("/api/me")).json()["households"]) == 2
    previews = [await anna.get(f"/api/invites/{code}") for code in codes]
    assert sorted(r.status_code for r in previews) == [200, 404]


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
