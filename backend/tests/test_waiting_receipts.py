"""Tests for saving, listing, opening, adding, throwing away and validating waiting receipts."""

from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from speis.logs import STANDARD_ATTRIBUTES
from speis.receipts import routes
from speis.receipts.lines import MAX_SEARCH_KEYS
from speis.receipts.stores import PHOTO_PARSERS, StoreReceipt, parse_text
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS
from speis.stock.commands import RECEIPT_TEXT_LENGTH
from speis.stock.state import stored_state
from tests.conftest import Logged, MakeUser
from tests.stock_helpers import MILK, Home, command, join, receipt_pdf

CORPUS = Path(__file__).parent / "receipts" / "corpus"


async def test_parking_a_receipt_lists_and_opens_it_with_live_aliases(anna: Home) -> None:
    capture_id = str(uuid4())
    parked = await anna.client.post(
        f"/api/households/{anna.id}/receipts/waiting",
        json={
            "store": "rewe",
            "lines": [
                {
                    "text": "H-MILCH MINUS L",
                    "name": "H-MILCH MINUS L",
                    "units": 2,
                    "unit_price_cents": 189,
                },
                {
                    "text": "SCHLAGSAHNE",
                    "name": "SCHLAGSAHNE",
                    "units": 1,
                    "unit_price_cents": 99,
                },
            ],
            "missing": {"type": "items_missing", "count": 2},
            "capture_id": capture_id,
        },
    )
    assert parked.status_code == 201, parked.text
    summary = parked.json()
    assert summary["store"] == "rewe"
    assert summary["lines"] == 2
    assert summary["received_at"]

    listed = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting")
    assert listed.status_code == 200
    assert [entry["id"] for entry in listed.json()] == [summary["id"]]

    # A link made after parking applies when the receipt is opened later.
    await anna.send(command("link_receipt_text", text="H-MILCH MINUS L", food_id=MILK))

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{summary['id']}")
    assert opened.status_code == 200
    body = opened.json()
    assert body["store"] == "rewe"
    assert body["missing"] == {"type": "items_missing", "count": 2}
    assert body["total_cents"] is None
    assert body["capture_id"] == capture_id
    assert body["items"][0]["match"] == {"type": "known", "food_id": MILK, "variant": None}
    assert body["items"][0]["units"] == 2
    assert body["items"][0]["unit_price_cents"] == 189
    assert body["items"][1]["text"] == "SCHLAGSAHNE"


@pytest.mark.parametrize(
    ("payload", "status", "detail"),
    [
        ({"store": "rewe", "lines": []}, 422, "empty_receipt"),
        (
            {
                "store": "rewe",
                "lines": [
                    {"text": f"ITEM {n}", "name": f"ITEM {n}", "units": 1}
                    for n in range(MAX_SEARCH_KEYS + 1)
                ],
            },
            413,
            "receipt_too_large",
        ),
    ],
)
async def test_parking_a_receipt_enforces_receipt_limits(
    anna: Home, payload: dict[str, object], status: int, detail: str
) -> None:
    response = await anna.client.post(f"/api/households/{anna.id}/receipts/waiting", json=payload)

    assert response.status_code == status
    assert response.json()["detail"] == detail


@pytest.mark.parametrize(
    "payload",
    [
        {"store": "rewe", "lines": [{"text": "MILCH", "name": "MILCH", "units": 0}]},
        {"store": "rewe", "lines": [{"text": "MILCH", "name": "MILCH", "units": MAX_UNITS + 1}]},
        {"store": "rewe", "lines": [{"text": "MILCH", "name": "", "units": 1}]},
        {"store": "rewe", "lines": [{"text": "MILCH", "name": "x" * 501, "units": 1}]},
        {"store": "rewe", "lines": [{"text": "", "name": "MILCH", "units": 1}]},
        {
            "store": "rewe",
            "lines": [{"text": "x" * (RECEIPT_TEXT_LENGTH + 1), "name": "MILCH", "units": 1}],
        },
        {
            "store": "rewe",
            "lines": [{"text": "MILCH", "name": "MILCH", "units": 1, "unit_price_cents": 0}],
        },
        {
            "store": "rewe",
            "lines": [{"text": "MILCH", "name": "MILCH", "units": 1, "unit_price_cents": -1}],
        },
        {
            "store": "rewe",
            "lines": [
                {
                    "text": "MILCH",
                    "name": "MILCH",
                    "units": 1,
                    "unit_price_cents": MAX_UNIT_PRICE_CENTS + 1,
                }
            ],
        },
        {"store": "", "lines": [{"text": "MILCH", "name": "MILCH", "units": 1}]},
        {"store": "x" * 21, "lines": [{"text": "MILCH", "name": "MILCH", "units": 1}]},
        {
            "store": "rewe",
            "lines": [{"text": "MILCH", "name": "MILCH", "units": 1}],
            "missing": {"type": "items_missing", "count": 0},
        },
        {
            "store": "rewe",
            "lines": [{"text": "MILCH", "name": "MILCH", "units": 1}],
            "missing": {"type": "amount_missing", "cents": 0},
        },
    ],
)
async def test_parking_a_receipt_validates_field_bounds(
    anna: Home, payload: dict[str, object]
) -> None:
    response = await anna.client.post(f"/api/households/{anna.id}/receipts/waiting", json=payload)

    assert response.status_code == 400


async def test_parking_a_photo_reads_and_saves_a_waiting_receipt(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        routes,
        "in_worker",
        AsyncMock(
            return_value=(
                parse_text(
                    "REWE\nEUR\n"
                    "H-MILCH MINUS L     1,89 B\n"
                    "SCHLAGSAHNE         0,99 B\n"
                    "SUMME EUR           2,88\n",
                    PHOTO_PARSERS,
                ),
                [],
            )
        ),
    )
    photo = (CORPUS / "rewe-torn-single-item" / "1.jpg").read_bytes()

    parked = await anna.client.post(
        f"/api/households/{anna.id}/receipts/waiting/photo",
        files=[("file", ("bon.jpg", photo, "image/jpeg"))],
    )
    assert parked.status_code == 201, parked.text
    summary = parked.json()
    assert summary["store"] == "rewe"
    assert summary["lines"] == 2

    listed = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting")
    assert listed.status_code == 200
    assert [entry["id"] for entry in listed.json()] == [summary["id"]]

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{summary['id']}")
    assert opened.status_code == 200
    assert [item["text"] for item in opened.json()["items"]] == ["H-MILCH MINUS L", "SCHLAGSAHNE"]


async def test_parking_an_empty_photo_is_rejected(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        routes, "in_worker", AsyncMock(return_value=(StoreReceipt(store="rewe", lines=[]), []))
    )
    photo = (CORPUS / "rewe-torn-single-item" / "1.jpg").read_bytes()

    response = await anna.client.post(
        f"/api/households/{anna.id}/receipts/waiting/photo",
        files=[("file", ("bon.jpg", photo, "image/jpeg"))],
    )

    assert response.status_code == 422
    assert response.json()["detail"] == "empty_receipt"


async def test_move_requires_both_memberships_and_rematches_without_copying(
    anna: Home, make_user: MakeUser
) -> None:
    other = await Home.of(await make_user("Other"))
    destination = (await anna.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    source = f"/api/households/{anna.id}/receipts/waiting"
    target = f"/api/households/{destination}/receipts/waiting"
    receipt = (
        await anna.client.post(
            source,
            json={
                "store": "rewe",
                "capture_id": str(uuid4()),
                "lines": [{"text": "XYZ", "name": "XYZ", "units": 2, "unit_price_cents": 189}],
            },
        )
    ).json()
    key = receipt["id"]
    await anna.send(command("link_receipt_text", text="XYZ", food_id=MILK))
    move = f"{source}/{key}/move"
    for home, status in [(other.id, 404), (anna.id, 422)]:
        assert (
            await anna.client.post(move, json={"destination_id": str(home)})
        ).status_code == status
    body = {"destination_id": destination}
    assert (await other.client.post(move, json=body)).status_code == 404
    assert (await anna.client.post(move, json=body)).json() == receipt
    assert (await anna.client.post(move, json=body)).status_code == 404
    assert (await anna.client.get(source)).json() == []
    assert (await anna.client.get(target)).json() == [receipt]
    opened = (await anna.client.get(f"{target}/{key}")).json()
    assert opened["capture_id"] is None
    assert opened["items"][0]["match"]["type"] != "known"
    assert opened["items"][0]["unit_price_cents"] == 189
    undo = await anna.client.post(f"{target}/{key}/move", json={"destination_id": str(anna.id)})
    assert undo.json() == receipt
    assert (await anna.client.get(target)).json() == []
    original = (await anna.client.get(f"{source}/{key}")).json()
    assert original["items"][0]["match"]["food_id"] == MILK


async def test_review_edits_move_atomically_and_survive_reopening_and_undo(anna: Home) -> None:
    destination = (await anna.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    source = f"/api/households/{anna.id}/receipts/waiting"
    target = f"/api/households/{destination}/receipts/waiting"
    line = {"name": "MILCH", "text": "MILCH", "units": 1}
    parked = await anna.client.post(source, json={"store": "rewe", "lines": [line, line]})
    key = parked.json()["id"]
    url = f"{source}/{key}/move"
    edits = {
        "choice": "food",
        "food_id": MILK,
        "variant": "Bio",
        "checked": False,
        "location_kind": "fridge",
        "location_name": "Kitchen",
        "pack_size": 4,
        "date_kind": "use_by",
        "expires_on": "2027-01-03",
    }
    changed = {**line, "units": 3, "unit_price_cents": 129, "edits": edits}
    for invalid in [[changed], [changed, {**line, "name": "Other"}]]:
        rejected = await anna.client.post(
            url, json={"destination_id": destination, "lines": invalid}
        )
        assert rejected.status_code == 409
    assert (await anna.client.get(target)).json() == []
    assert (await anna.client.get(f"{source}/{key}")).json()["items"][0]["units"] == 1
    moved = await anna.client.post(
        url, json={"destination_id": destination, "lines": [changed, line]}
    )
    assert moved.status_code == 200, moved.text
    for home in [target, source]:
        first, second = (await anna.client.get(f"{home}/{key}")).json()["items"]
        assert first["units"] == 3
        assert first["unit_price_cents"] == 129
        assert first["edits"] == edits
        assert "edits" not in second
        if home == target:
            undo = await anna.client.post(
                f"{target}/{key}/move", json={"destination_id": str(anna.id)}
            )
            assert undo.status_code == 200


MILK_AND_CREAM = receipt_pdf("H-MILCH MINUS L     1,89 B", "SCHLAGSAHNE         0,99 B")


async def read_and_save(home: Home, content: bytes = MILK_AND_CREAM) -> dict[str, Any]:
    response = await home.client.post(
        f"/api/households/{home.id}/receipts",
        params={"save": "true"},
        files={"file": ("ebon.pdf", content, "application/pdf")},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def waiting_ids(home: Home) -> list[str]:
    response = await home.client.get(f"/api/households/{home.id}/receipts/waiting")
    assert response.status_code == 200
    return [entry["id"] for entry in response.json()]


def take(receipt_id: str) -> dict[str, Any]:
    return command("take_receipt", receipt_id=receipt_id)


async def test_a_saved_read_waits_and_the_same_file_again_finds_it(anna: Home) -> None:
    unsaved = (await anna.read_receipt(MILK_AND_CREAM)).json()
    read = await read_and_save(anna)

    assert read == {**unsaved, "waiting_id": read["waiting_id"]}
    assert [item["text"] for item in read["items"]] == ["H-MILCH MINUS L", "SCHLAGSAHNE"]
    assert await waiting_ids(anna) == [read["waiting_id"]]
    again = await read_and_save(anna)
    assert again == read
    assert await waiting_ids(anna) == [read["waiting_id"]]


async def test_a_read_without_save_waits_nowhere_as_older_clients_expect(anna: Home) -> None:
    response = await anna.read_receipt(MILK_AND_CREAM)

    assert response.status_code == 200
    assert response.json()["waiting_id"] is None
    assert await waiting_ids(anna) == []


async def test_a_photo_without_lines_is_not_saved(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        routes, "in_worker", AsyncMock(return_value=(StoreReceipt(store="rewe", lines=[]), []))
    )
    photo = (CORPUS / "rewe-torn-single-item" / "1.jpg").read_bytes()

    response = await anna.client.post(
        f"/api/households/{anna.id}/receipts/photo",
        params={"save": "true"},
        files=[("file", ("bon.jpg", photo, "image/jpeg"))],
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "items": [],
        "missing": None,
        "store": "rewe",
        "total_cents": None,
        "price_note": None,
        "capture_id": None,
        "recent_adds": None,
        "waiting_id": None,
    }
    assert await waiting_ids(anna) == []


async def test_a_second_photo_of_the_same_receipt_finds_the_first(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    read = parse_text(
        "REWE\nEUR\nH-MILCH MINUS L     1,89 B\nSUMME EUR           1,89\n", PHOTO_PARSERS
    )
    monkeypatch.setattr(routes, "in_worker", AsyncMock(return_value=(read, [])))
    ids = []
    for corpus in ("rewe-torn-single-item", "aldi-sued"):
        photo = (CORPUS / corpus / "1.jpg").read_bytes()
        response = await anna.client.post(
            f"/api/households/{anna.id}/receipts/photo",
            params={"save": "true"},
            files=[("file", ("bon.jpg", photo, "image/jpeg"))],
        )
        assert response.status_code == 200, response.text
        ids.append(response.json()["waiting_id"])

    assert ids[0] is not None
    assert ids[0] == ids[1]
    assert await waiting_ids(anna) == [ids[0]]


async def test_a_retried_upload_opens_the_waiting_receipt_without_reading_again(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = await read_and_save(anna)
    reading = AsyncMock(side_effect=AssertionError("read again"))
    monkeypatch.setattr(routes, "read_pdf_receipt", reading)

    again = await read_and_save(anna)

    assert again["waiting_id"] == first["waiting_id"]
    reading.assert_not_called()


async def test_adding_a_waiting_receipt_takes_it_once_for_everyone(
    anna: Home, make_user: MakeUser, logged: Logged
) -> None:
    records = logged("speis.receipts.waiting")
    ben = await join(anna, await make_user("Ben"))
    receipt_id = (await read_and_save(anna))["waiting_id"]
    annas_take = take(receipt_id)
    annas = [
        annas_take,
        anna.add(units=2, receipt_text="H-MILCH MINUS L", receipt=annas_take["id"]),
        command(
            "link_receipt_text",
            text="H-MILCH MINUS L",
            food_id=MILK,
            store="rewe",
            receipt=annas_take["id"],
        ),
    ]
    bens_take = take(receipt_id)
    bens = [bens_take, ben.add(units=2, receipt=bens_take["id"])]

    assert [r["status"] for r in await anna.send(*annas)] == ["applied"] * 3
    # A retry of the same commands, such as after a lost answer, changes nothing.
    assert [r["status"] for r in await anna.send(*annas)] == ["duplicate"] * 3
    # Ben opened the same receipt before Anna added it, and adds it too.
    assert [(r["status"], r["reason"]) for r in await ben.send(*bens)] == [
        ("rejected", "receipt_gone"),
        ("rejected", "receipt_gone"),
    ]

    assert [(lot["food_id"], lot["units"]) for lot in await anna.lots()] == [(MILK, 2)]
    assert await waiting_ids(anna) == []
    steps = [(r.waiting_receipt, r.receipt_id) for r in records]  # type: ignore[attr-defined]
    assert steps == [
        ("saved", UUID(receipt_id)),
        ("added", UUID(receipt_id)),
        ("gone", UUID(receipt_id)),
    ]
    # The records name no store, item or price, only what counting the steps needs.
    for record in records:
        extra = set(vars(record)) - STANDARD_ATTRIBUTES
        assert extra <= {"waiting_receipt", "household_id", "receipt_id", "via", "lines"}


async def test_an_add_queued_offline_is_rejected_once_the_receipt_was_thrown_away(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await join(anna, await make_user("Ben"))
    receipt_id = (await read_and_save(anna))["waiting_id"]
    thrown = await anna.client.delete(f"/api/households/{anna.id}/receipts/waiting/{receipt_id}")
    assert thrown.status_code == 204

    bens_take = take(receipt_id)
    new_food = command(
        "create_food",
        name="Quarkspeise Waldbeere",
        category="dairy",
        location_kind="fridge",
        receipt=bens_take["id"],
    )
    results = await ben.send(bens_take, new_food, ben.add(receipt=bens_take["id"]))

    assert {(r["status"], r["reason"]) for r in results} == {("rejected", "receipt_gone")}
    assert await ben.lots() == []
    assert new_food["id"] not in {food["id"] for food in (await ben.foods())["foods"]}


async def test_a_take_and_its_adds_may_arrive_in_separate_batches(anna: Home) -> None:
    receipt_id = (await read_and_save(anna))["waiting_id"]
    taken = take(receipt_id)

    assert (await anna.send(taken))[0]["status"] == "applied"
    assert (await anna.send(anna.add(receipt=taken["id"])))[0]["status"] == "applied"
    assert len(await anna.lots()) == 1


async def test_a_receipt_add_naming_no_take_is_rejected(anna: Home) -> None:
    [result] = await anna.send(anna.add(receipt=str(uuid4())))

    assert (result["status"], result["reason"]) == ("rejected", "receipt_gone")


async def test_undoing_an_added_receipt_puts_it_back_to_add_again(
    anna: Home, logged: Logged
) -> None:
    records = logged("speis.receipts.waiting")
    receipt_id = (await read_and_save(anna))["waiting_id"]
    before = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{receipt_id}")
    taken = take(receipt_id)
    added = anna.add(receipt=taken["id"])
    await anna.send(taken, added)

    undone = await anna.send(
        command("undo", event_id=added["id"]), command("undo", event_id=taken["id"])
    )

    assert [r["status"] for r in undone] == ["applied", "applied"]
    assert await anna.lots() == []
    assert await waiting_ids(anna) == [receipt_id]
    again = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{receipt_id}")
    assert again.json() == before.json()
    retaken = take(receipt_id)
    assert [r["status"] for r in await anna.send(retaken, anna.add(receipt=retaken["id"]))] == [
        "applied",
        "applied",
    ]
    assert await waiting_ids(anna) == []
    steps = [r.waiting_receipt for r in records]  # type: ignore[attr-defined]
    assert steps == ["saved", "opened", "added", "undone", "opened", "added"]


def test_an_add_from_before_totals_were_kept_can_be_undone() -> None:
    taken = {
        "id": str(uuid4()),
        "store": "rewe",
        "lines": [],
        "missing": {"type": "amount_missing", "cents": 40},
        "capture_id": None,
        "received_at": "2027-01-18T09:00:00Z",
        "upload_digest": None,
        "content_digest": None,
    }

    waiting = stored_state({"waiting": taken}).waiting

    assert waiting is not None
    assert waiting.total_cents is None
