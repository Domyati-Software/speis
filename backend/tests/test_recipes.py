import uuid
from typing import Any

import pytest

from speis.foods.catalog import built_in_food_id
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, SALT, Home, command

MINCE = str(built_in_food_id("minced_meat"))
TOMATOES = str(built_in_food_id("tomatoes"))


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


def save(recipe_id: str | None = None, **fields: Any) -> dict[str, Any]:
    return command(
        "save_recipe",
        **{
            "recipe_id": recipe_id or str(uuid.uuid4()),
            "name": "Bolognese",
            "servings": 4,
            "steps": "Anbraten, köcheln.",
            "ingredients": [
                {"food_id": MINCE, "amount": "500 g"},
                {"food_id": TOMATOES, "amount": "2"},
                {"food_id": SALT, "staple": True},
            ],
            **fields,
        },
    )


async def recipes(home: Home) -> list[dict[str, Any]]:
    response = await home.client.get(f"/api/households/{home.id}/recipes")
    assert response.status_code == 200, response.text
    return response.json()


async def test_a_new_household_has_no_recipes(anna: Home) -> None:
    assert await recipes(anna) == []


async def test_a_saved_recipe_reads_back_with_its_ingredients_in_order(anna: Home) -> None:
    results = await anna.send(saved := save(steps="  Anbraten, köcheln.  "))

    assert results[0]["status"] == "applied"
    assert await recipes(anna) == [
        {
            "id": saved["recipe_id"],
            "name": "Bolognese",
            "servings": 4,
            "steps": "Anbraten, köcheln.",
            "ingredients": [
                {"food_id": MINCE, "amount": "500 g", "staple": False},
                {"food_id": TOMATOES, "amount": "2", "staple": False},
                {"food_id": SALT, "amount": "", "staple": True},
            ],
            "updated_at": "2026-12-04T17:30:00Z",
        }
    ]


async def test_saving_again_replaces_the_whole_recipe(anna: Home) -> None:
    first = save()
    again = save(
        first["recipe_id"], name="Chili", servings=2, ingredients=[{"food_id": MILK}], steps=""
    )

    await anna.send(first, again)

    [recipe] = await recipes(anna)
    assert (recipe["name"], recipe["servings"], recipe["steps"]) == ("Chili", 2, "")
    assert recipe["ingredients"] == [{"food_id": MILK, "amount": "", "staple": False}]


async def test_recipes_come_by_name(anna: Home) -> None:
    await anna.send(save(name="linsensuppe"), save(name="Chili"), save(name="Bolognese"))

    assert [r["name"] for r in await recipes(anna)] == ["Bolognese", "Chili", "linsensuppe"]


async def test_a_command_sent_twice_is_a_duplicate(anna: Home) -> None:
    saved = save()

    await anna.send(saved)
    results = await anna.send(saved)

    assert results[0]["status"] == "duplicate"
    assert len(await recipes(anna)) == 1


async def test_delete_removes_a_recipe_and_saving_restores_it(anna: Home) -> None:
    saved = save()
    deleted = command("delete_recipe", recipe_id=saved["recipe_id"])
    await anna.send(saved, deleted)
    assert await recipes(anna) == []

    results = await anna.send(deleted | {"id": str(uuid.uuid4())}, save(saved["recipe_id"]))

    assert [r["status"] for r in results] == ["applied", "applied"]
    assert [r["id"] for r in await recipes(anna)] == [saved["recipe_id"]]


async def test_a_custom_food_from_the_same_batch_can_be_an_ingredient(anna: Home) -> None:
    custom = command("create_food", name="Kokosmilch", category="pantry", location_kind="pantry")

    results = await anna.send(custom, save(ingredients=[{"food_id": custom["id"]}]))

    assert [r["status"] for r in results] == ["applied", "applied"]
    assert (await recipes(anna))[0]["ingredients"][0]["food_id"] == custom["id"]


async def test_bad_recipes_are_rejected_and_leave_nothing(anna: Home) -> None:
    unknown = save(ingredients=[{"food_id": str(uuid.uuid4())}])
    twice = save(ingredients=[{"food_id": MILK}, {"food_id": MILK, "amount": "1 l"}])
    blank = save(name="   ")

    results = await anna.send(unknown, twice, blank)

    assert [(r["status"], r["reason"]) for r in results] == [
        ("rejected", "food_not_found"),
        ("rejected", "invalid_entry"),
        ("rejected", "invalid_entry"),
    ]
    assert await recipes(anna) == []


async def test_a_malformed_recipe_is_a_bad_request(anna: Home) -> None:
    response = await anna.client.post(
        f"/api/households/{anna.id}/commands", json=[save(servings=0)]
    )

    assert response.status_code == 400


async def test_recipes_stay_in_their_household(anna: Home, make_user: MakeUser) -> None:
    ben = await Home.of(await make_user("Ben"))
    bens_food = command("create_food", name="Bens Brot", category="bread", location_kind="pantry")
    bens = save()
    await ben.send(bens_food, bens)

    results = await anna.send(
        command("delete_recipe", recipe_id=bens["recipe_id"]),
        save(bens["recipe_id"], name="Annas"),
        save(ingredients=[{"food_id": bens_food["id"]}]),
    )

    assert [(r["status"], r["reason"]) for r in results] == [
        ("applied", None),
        ("applied", None),
        ("rejected", "food_not_found"),
    ]
    assert [(r["id"], r["name"]) for r in await recipes(anna)] == [(bens["recipe_id"], "Annas")]
    assert [(r["name"], len(r["ingredients"])) for r in await recipes(ben)] == [
        ("Bolognese", len(bens["ingredients"]))
    ]
    other = await anna.client.get(f"/api/households/{ben.id}/recipes")
    assert other.status_code == 404


async def test_recipe_commands_show_in_the_history_and_cannot_be_undone(anna: Home) -> None:
    saved = save()
    await anna.send(saved)

    results = await anna.send(command("undo", event_id=saved["id"]))
    events = (await anna.client.get(f"/api/households/{anna.id}/events")).json()["events"]

    assert results[0]["reason"] == "cannot_undo"
    assert [e["kind"] for e in events] == ["save_recipe"]


async def test_longest_recipe_name_can_be_used_for_leftovers(anna: Home) -> None:
    name = "L" * 80
    food = command("create_food", name=name, category="leftovers", location_kind="fridge")
    results = await anna.send(save(name=name), food, anna.add(food_id=food["id"]))
    assert [r["status"] for r in results] == ["applied"] * 3
