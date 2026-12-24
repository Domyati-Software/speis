from datetime import UTC, datetime, timedelta
from uuid import uuid4

from tests.conftest import FakePush, MakeUser
from tests.stock_helpers import MILK, Home, command, join, receipt_pdf, signed_up
from tests.test_receipt_mail import (
    TWO_ITEMS,
    deliver,
    enable_auto,
    receipt_address,
    receipt_mail,
)
from tests.test_receipt_shortcut import shortcut_path


async def _patch_membership(home: Home, **settings: object) -> None:
    response = await home.client.patch(f"/api/households/{home.id}/membership", json=settings)
    assert response.status_code == 200, response.text


async def test_notify_receipts_off_suppresses_waiting_shortcut_and_auto_ebon_pushes(
    anna: Home, pushes: FakePush
) -> None:
    await signed_up(anna)
    address = await enable_auto(anna)
    shortcut = await shortcut_path(anna)
    await _patch_membership(anna, notify_receipts=False)

    # Waiting email receipt (unknown lines -> waits for review)
    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)
    # Shortcut receipt
    posted = await anna.client.post(shortcut, json={"store": "REWE", "lines": [{"text": "Milch"}]})
    assert posted.status_code == 201
    # Automatic eBon (known line -> auto-added)
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)

    assert pushes.sent == []


async def test_paused_reminders_suppress_waiting_shortcut_and_auto_ebon_pushes(
    anna: Home, pushes: FakePush
) -> None:
    await signed_up(anna)
    address = await enable_auto(anna)
    shortcut = await shortcut_path(anna)
    paused = await anna.client.put("/api/me", json={"pause_reminders": True})
    assert paused.status_code == 200

    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)
    posted = await anna.client.post(shortcut, json={"store": "REWE", "lines": [{"text": "Milch"}]})
    assert posted.status_code == 201
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)

    assert pushes.sent == []


async def test_waiting_receipt_pushes_only_unpaused_members_with_notify_receipts_on(
    anna: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    clara = await join(anna, await make_user("Clara", locale="de"))
    anna_ep = await signed_up(anna)
    await signed_up(ben)
    await signed_up(clara)
    await _patch_membership(ben, notify_receipts=False)
    assert (await clara.client.put("/api/me", json={"pause_reminders": True})).status_code == 200

    address = await receipt_address(anna)
    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)

    assert len(pushes.sent) == 1
    endpoint, push = pushes.sent[0]
    assert endpoint == anna_ep
    assert push.silent is None


async def test_auto_ebon_push_splits_by_show_after_shop_and_receipt_push_silent(
    anna: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    clara = await join(anna, await make_user("Clara", locale="de"))
    david = await join(anna, await make_user("David", locale="en"))
    anna_ep = await signed_up(anna)
    ben_ep = await signed_up(ben)
    await signed_up(clara)
    await signed_up(david)

    # Anna: defaults (notify_receipts=True, receipt_push_silent=True, show_after_shop=True)
    # Ben: audible, no after-shop question
    await _patch_membership(ben, receipt_push_silent=False, show_after_shop=False)
    # Clara: receipt pushes muted
    await _patch_membership(clara, notify_receipts=False)
    # David: reminders paused
    assert (await david.client.put("/api/me", json={"pause_reminders": True})).status_code == 200

    address = await enable_auto(anna)
    now = datetime.now(UTC)
    await anna.send(
        anna.add(MILK, expires_on=None, occurred_at=(now - timedelta(days=4)).isoformat()),
        {
            **command("set_level", lot=anna.key(expires_on=None), level="low"),
            "occurred_at": (now - timedelta(days=3)).isoformat(),
        },
    )

    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)

    by_endpoint = {endpoint: push for endpoint, push in pushes.sent}
    assert set(by_endpoint) == {anna_ep, ben_ep}
    anna_push = by_endpoint[anna_ep]
    assert anna_push.silent is True
    assert anna_push.body == "REWE · 1 Artikel automatisch hinzugefügt. Noch Milch von vorher da?"

    ben_push = by_endpoint[ben_ep]
    assert ben_push.silent is False
    assert ben_push.body == "REWE · 1 item added automatically"


async def test_auto_ebon_replacement_uses_category_opened_days_for_custom_food(
    anna: Home, pushes: FakePush
) -> None:
    await signed_up(anna)
    custom_id = str(uuid4())
    now = datetime.now(UTC)
    # Custom food in the dairy category (food.opened_days is None, but dairy's opened_days is 5),
    # stored in the pantry with a long 90-day shelf life. Only when opened_days(food, habit) is
    # used does opening drop the horizon below PERISHABLE_DAYS (21).
    await anna.send(
        command(
            "create_food",
            id=custom_id,
            name="Haferdrink Spezial",
            category="dairy",
            location_kind="pantry",
        ),
        command(
            "set_shelf_life",
            food_id=custom_id,
            location_id=anna.pantry,
            days=90,
        ),
        command("link_receipt_text", text="HAFERDRINK", food_id=custom_id),
        command(
            "add",
            food_id=custom_id,
            location_id=anna.pantry,
            expires_on=None,
            date_kind="best_before",
            occurred_at=(now - timedelta(days=5)).isoformat(),
        ),
        {
            **command(
                "open",
                lot=anna.key(food_id=custom_id, location_id=anna.pantry, expires_on=None),
                opened_on=(now - timedelta(days=4)).date().isoformat(),
            ),
            "occurred_at": (now - timedelta(days=4)).isoformat(),
        },
    )
    address = await enable_auto(anna)

    await deliver(
        anna.client, receipt_mail(("oat.pdf", receipt_pdf("HAFERDRINK  1,99 B"))), address
    )

    assert [push.body for _, push in pushes.sent] == [
        "REWE · 1 Artikel automatisch hinzugefügt. Noch Haferdrink Spezial von vorher da?"
    ]
