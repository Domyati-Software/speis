from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from msgspec import structs

from speis.receipts import inbound
from speis.receipts.stores import read_receipt
from speis.stock.drift import DriftLot, first_replaced_food
from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import MILK, Home, command, join, receipt_pdf, signed_up
from tests.test_receipt_mail import (
    TWO_ITEMS,
    deliver,
    enable_auto,
    receipt_address,
    receipt_mail,
    waiting,
)


async def test_auto_ebon_rejects_an_unchanged_suggestion(anna: Home) -> None:
    address = await enable_auto(anna)
    await anna.send(command("link_receipt_text", text="BUTTER", food_id=MILK, picked=False))
    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)
    assert len(await waiting(anna)) == 1
    assert not await anna.lots()
    assert not await anna.get_json("ebon-imports")


async def test_auto_ebon_requires_every_line(anna: Home) -> None:
    address = await enable_auto(anna)
    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)
    assert len(await waiting(anna)) == 1
    assert not await anna.lots()
    assert not await anna.get_json("ebon-imports")


@pytest.mark.parametrize("changed", [False, True])
async def test_auto_ebon_undo(anna: Home, changed: bool) -> None:
    address = await enable_auto(anna)
    await anna.send(command("link_receipt_text", text="BUTTER", food_id=MILK, variant="Butter"))
    raw = receipt_mail(("shop.pdf", TWO_ITEMS))
    for _ in range(2):
        response = await deliver(anna.client, raw, address)
        assert response.status_code == 204, response.text
    assert not await waiting(anna)
    [batch] = await anna.get_json("ebon-imports")
    assert batch["count"] == 2 and batch["can_undo"]
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    assert (await anna.client.post(path + "/dismiss")).status_code == 204
    assert (await anna.get_json("ebon-imports"))[0]["seen"]
    if changed:
        first = batch["items"][0]
        await anna.send(
            command(
                "add",
                food_id=MILK,
                location_id=first["location_id"],
                expires_on=first["expires_on"],
                date_kind="best_before",
            )
        )
        assert not (await anna.get_json("ebon-imports"))[0]["can_undo"]
        before = await anna.lots()
        assert (await anna.client.post(path + "/correct", json={"commands": []})).status_code == 409
        assert (await anna.client.post(path + "/undo")).status_code == 409
        assert await anna.lots() == before
    else:
        assert (await anna.client.post(path + "/undo")).status_code == 204
        assert not await anna.lots()
        assert (await anna.get_json("ebon-imports"))[0]["undone"]


async def test_auto_ebon_dismissal_is_personal_and_push_is_localized(
    anna: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    address = await enable_auto(anna)
    await signed_up(anna)
    await signed_up(ben)
    raw = receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B")))
    await deliver(anna.client, raw, address)
    [batch] = await anna.get_json("ebon-imports")
    assert {push.body for _, push in pushes.sent} == {
        "REWE · 1 Artikel automatisch hinzugefügt",
        "REWE · 1 item added automatically",
    }
    assert all(push.badge is None for _, push in pushes.sent)
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    assert (await anna.client.post(path + "/dismiss")).status_code == 204
    assert not (await ben.get_json("ebon-imports"))[0]["seen"]
    assert (await ben.client.post(path + "/undo")).status_code == 204
    assert (await anna.client.post(path + "/undo")).status_code == 204
    await deliver(anna.client, raw, address)
    assert not await anna.lots()
    assert not await waiting(anna)


TODAY = date(2026, 12, 18)


def stocked(
    lot_id: str, food: str = "milk", *, added_days_ago: int = 6, **fields: object
) -> DriftLot:
    """A half-full lot added a while ago, which is the kind a new purchase replaces."""
    lot = DriftLot(
        id=lot_id,
        food_id=food,
        location_kind="fridge",
        confirmed_on=TODAY - timedelta(days=5),
        added_on=TODAY - timedelta(days=added_days_ago),
        level="half",
        predicted_days=10,
    )
    return structs.replace(lot, **fields)


@pytest.mark.parametrize(
    ("lots", "bought", "expected"),
    [
        pytest.param(
            [stocked("butter-old", "butter"), stocked("milk-old", "milk", level="low")],
            [("salt", None), ("butter", None), ("milk", None)],
            "butter",
            id="first-matching-purchase-wins",
        ),
        pytest.param(
            [stocked("full", level="full")],
            [("milk", None)],
            None,
            id="a-full-sealed-lot-is-not-asked",
        ),
        pytest.param(
            [stocked("juice-old", "juice")],
            [("milk", None)],
            None,
            id="another-food-is-not-asked",
        ),
    ],
)
def test_first_replaced_food_picks_the_first_purchase_that_replaced_a_lot(
    lots: list[DriftLot], bought: list[tuple[str, str | None]], expected: str | None
) -> None:
    assert first_replaced_food(lots, {}, bought, TODAY) == expected


async def test_auto_ebon_push_asks_about_the_older_lot_it_replaced(
    anna: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    address = await enable_auto(anna)
    await signed_up(anna)
    await signed_up(ben)
    now = datetime.now(UTC)
    await anna.send(
        anna.add(MILK, expires_on=None, occurred_at=(now - timedelta(days=4)).isoformat()),
        {
            **command("set_level", lot=anna.key(expires_on=None), level="low"),
            "occurred_at": (now - timedelta(days=3)).isoformat(),
        },
    )

    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)

    assert {push.body for _, push in pushes.sent} == {
        "REWE · 1 Artikel automatisch hinzugefügt. Noch Milch von vorher da?",
        "REWE · 1 item added automatically. Still have the Fresh milk from before?",
    }


async def test_auto_ebon_does_not_repeat_a_manually_taken_receipt(anna: Home) -> None:
    address = await receipt_address(anna)
    raw = receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B")))
    await deliver(anna.client, raw, address)
    [receipt] = await waiting(anna)
    await anna.send(command("take_receipt", receipt_id=receipt["id"]))
    await enable_auto(anna)
    await deliver(anna.client, raw, address)
    assert not await anna.lots()
    assert not await waiting(anna)
    assert not await anna.get_json("ebon-imports")


async def test_correct_auto_ebon_atomically(anna: Home) -> None:
    address = await enable_auto(anna)
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)
    [batch] = await anna.get_json("ebon-imports")
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    original = await anna.lots()
    [add] = (await anna.client.get(path + "/review")).json()
    assert batch["store_key"] == "rewe" and batch["store"] == "REWE"
    assert add["receipt_text"] == "MILCH" and add["unit_price_cents"] == 119
    assert await anna.lots() == original
    unrelated = command("undo", event_id=add["id"])
    denied = await anna.client.post(path + "/correct", json={"commands": [unrelated]})
    assert denied.status_code == 400
    assert await anna.lots() == original
    # Even a failure after undoing the old lot leaves it intact.
    assert (await anna.client.post(path + "/correct", json={"commands": [add]})).status_code == 409
    assert await anna.lots() == original
    edit = {**add, **command("add", units=3, location_id=anna.pantry, variant="Bio")}
    link = command("link_receipt_text", text="MILCH", food_id=MILK, variant="Bio")
    body = {"commands": [edit, link]}
    assert (await anna.client.post(path + "/correct", json=body)).status_code == 204
    assert (await anna.client.post(path + "/correct", json=body)).status_code == 409
    [lot] = await anna.lots()
    assert lot["units"] == 3 and lot["location_id"] == anna.pantry
    [updated] = await anna.get_json("ebon-imports")
    assert updated["count"] == 3 and updated["items"][0]["variant"] == "Bio"
    [alias] = await anna.get_json("receipts/links")
    assert alias["variant"] == "Bio"
    undo = f"/api/households/{anna.id}/ebon-imports/{updated['id']}/undo"
    assert (await anna.client.post(undo)).status_code == 204
    assert not await anna.lots()


async def test_auto_ebon_waits_for_recent_stock_reconciliation(anna: Home) -> None:
    address = await enable_auto(anna)
    await anna.send(
        command(
            "add",
            occurred_at=datetime.now(UTC).isoformat(),
            food_id=MILK,
            location_id=anna.pantry,
            expires_on=None,
            date_kind="best_before",
        )
    )
    before = await anna.lots()
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)
    assert len(await waiting(anna)) == 1
    assert await anna.lots() == before
    assert not await anna.get_json("ebon-imports")


async def test_auto_add_uses_only_prices_trusted_for_stock(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    address = await enable_auto(anna)
    receipt = read_receipt("REWE\nEUR\nMILCH  1,19 B\nSUMME EUR 1,29", "photo")
    assert receipt.price_note and receipt.lines[0].unit_price_cents == 119
    monkeypatch.setattr(inbound, "read_pdf_receipt", AsyncMock(return_value=(receipt, None)))
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)
    [batch] = await anna.get_json("ebon-imports")
    [add] = await anna.get_json(f"ebon-imports/{batch['id']}/review")
    assert add["unit_price_cents"] is None
