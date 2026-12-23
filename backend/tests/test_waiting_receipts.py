"""Tests for parking, listing, opening, and validating waiting receipts."""

from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from speis.receipts import routes
from speis.receipts.lines import MAX_SEARCH_KEYS
from speis.receipts.stores import PHOTO_PARSERS, StoreReceipt, parse_text
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS
from speis.stock.commands import RECEIPT_TEXT_LENGTH
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command

CORPUS = Path(__file__).parent / "receipts" / "corpus"


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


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
            return_value=parse_text(
                "REWE\nEUR\n"
                "H-MILCH MINUS L     1,89 B\n"
                "SCHLAGSAHNE         0,99 B\n"
                "SUMME EUR           2,88\n",
                PHOTO_PARSERS,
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
        routes, "in_worker", AsyncMock(return_value=StoreReceipt(store="rewe", lines=[]))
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
