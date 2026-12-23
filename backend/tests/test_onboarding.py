import asyncio

import pytest
from alembic import command

from speis.config import Settings
from tests.conftest import MakeUser
from tests.stock_helpers import main_household
from tests.test_migrations import alembic_config


async def test_a_new_user_is_not_onboarded_until_they_say_so(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    before = (await anna.get("/api/me")).json()
    after = (await anna.put("/api/me", json={"onboarded": True})).json()
    ignored = (await anna.put("/api/me", json={"onboarded": False})).json()

    assert (before["onboarded"], after["onboarded"], ignored["onboarded"]) == (False, True, True)


async def test_starter_name_saves_only_on_first_completion(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    body = {"onboarded": True, "starter_household_name": "Anna's Home"}
    saved = (await anna.put("/api/me", json=body)).json()
    assert saved["onboarded"]
    assert saved["households"][0]["name"] == "Anna's Home"
    assert not saved["households"][0]["can_personalize"]
    retry = await anna.put("/api/me", json={**body, "starter_household_name": "Another"})
    assert retry.json() == saved


async def test_failed_setup_can_be_retried(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    before = (await anna.get("/api/me")).json()
    invalid = await anna.put("/api/me", json={"onboarded": True, "starter_household_name": " "})
    assert invalid.status_code == 400
    assert (await anna.get("/api/me")).json() == before
    retry = await anna.put("/api/me", json={"onboarded": True, "starter_household_name": "Home"})
    assert retry.json()["households"][0]["name"] == "Home"


async def test_concurrent_completions_agree_on_the_saved_name(make_user: MakeUser) -> None:
    anna = await make_user("Anna")
    replies = await asyncio.gather(
        *(
            asyncio.to_thread(
                asyncio.run,
                anna.put("/api/me", json={"onboarded": True, "starter_household_name": name}),
            )
            for name in ("Anna's Home", "Annas Zuhause")
        )
    )
    saved = (await anna.get("/api/me")).json()
    assert saved["households"][0]["name"] in ("Anna's Home", "Annas Zuhause")
    assert all(reply.json() == saved for reply in replies)


@pytest.mark.parametrize("name", ["Garden flat", "Zuhause"])
async def test_setup_preserves_an_explicit_rename(make_user: MakeUser, name: str) -> None:
    anna = await make_user("Anna")
    await anna.patch(f"/api/households/{await main_household(anna)}", json={"name": name})
    assert not (await anna.get("/api/me")).json()["households"][0]["can_personalize"]
    saved = await anna.put("/api/me", json={"onboarded": True, "starter_household_name": "Home"})
    assert saved.json()["onboarded"]
    assert saved.json()["households"][0]["name"] == name


async def test_setup_preserves_preexisting_names(make_user: MakeUser, settings: Settings) -> None:
    anna = await make_user("Anna")
    config = alembic_config(settings)
    await asyncio.to_thread(command.downgrade, config, "db2307ead61b")
    await asyncio.to_thread(command.upgrade, config, "head")

    saved = await anna.put("/api/me", json={"onboarded": True, "starter_household_name": "Home"})
    assert saved.json()["households"][0]["name"] == "Zuhause"


async def test_reminder_times_are_sorted_unique_hours_and_minutes(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    assert (await anna.get("/api/me")).json()["digest_times"] == ["08:00"]

    changed = await anna.put("/api/me", json={"digest_times": ["17:30", "08:05", "17:30"]})
    assert changed.status_code == 200
    assert changed.json()["digest_times"] == ["08:05", "17:30"]

    for invalid in ([], ["17:30:42"], ["24:00"], ["8:00"], ["08:00\n"], ["08:00", "x"]):
        response = await anna.put("/api/me", json={"digest_times": invalid})
        assert response.status_code == 400
    assert (await anna.get("/api/me")).json()["digest_times"] == ["08:05", "17:30"]
