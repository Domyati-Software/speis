from tests.conftest import MakeUser


async def test_a_new_user_is_not_onboarded_until_they_say_so(make_user: MakeUser) -> None:
    anna = await make_user("Anna")

    before = (await anna.get("/api/me")).json()
    after = (await anna.put("/api/me", json={"onboarded": True})).json()
    ignored = (await anna.put("/api/me", json={"onboarded": False})).json()

    assert (before["onboarded"], after["onboarded"], ignored["onboarded"]) == (False, True, True)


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
