"""Tests for the photo of an incompletely read receipt: when it waits with the receipt, who sees
it, and how long it can be restored."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from alembic import command as alembic
from msgspec.structs import replace
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from speis.config import Settings
from speis.db.models import WaitingReceipt
from speis.receipts import inbound, routes
from speis.receipts.inbound import forget_old_receipts
from speis.receipts.lines import ItemsMissing, ReceiptLine, UnreadPrices
from speis.receipts.locate import PhotoBox
from speis.receipts.photo import Photo, Word
from speis.receipts.stores import StoreReceipt, read_receipt
from speis.receipts.waiting_photos import expire_photos, pages_to_keep
from tests.conftest import MakeUser
from tests.stock_helpers import MILK, Home, command, join, receipt_pdf
from tests.test_impact import at, spending
from tests.test_migrations import alembic_config

type Sessions = async_sessionmaker[AsyncSession]
type Reads = Callable[..., None]

MILK_LINE = ReceiptLine(text="H-MILCH", name="H-MILCH", units=1, unit_price_cents=189)
CREAM_LINE = ReceiptLine(text="SCHLAGSAHNE", name="SCHLAGSAHNE", units=1, unit_price_cents=99)
INCOMPLETE = StoreReceipt(
    store="rewe", lines=[MILK_LINE, CREAM_LINE], missing=ItemsMissing(2), total_cents=617
)
COMPLETE = StoreReceipt(store="rewe", lines=[MILK_LINE, CREAM_LINE])


def jpeg(shade: int = 255) -> bytes:
    out = BytesIO()
    Image.new("RGB", (60, 80), (shade, shade, shade)).save(out, "JPEG")
    return out.getvalue()


def printed(name: str, top: float, page: int = 0) -> list[Word]:
    corners = ((0.1, top), (0.5, top), (0.5, top + 0.02), (0.1, top + 0.02))
    return [Word(name, 0, 0, 0, boxes=(PhotoBox(page, corners),))]


@pytest.fixture
def reads(monkeypatch: pytest.MonkeyPatch) -> Reads:
    """`reads(receipt, *rows)` is what our reader finds on every photo from then on."""

    def set_read(receipt: StoreReceipt, *rows: Sequence[Word]) -> None:
        async def in_worker(*_: object) -> object:
            return receipt, rows

        monkeypatch.setattr(routes, "in_worker", in_worker)

    return set_read


async def scan(home: Home, *images: bytes, save: bool = True) -> dict[str, Any]:
    response = await home.client.post(
        f"/api/households/{home.id}/receipts/photo",
        params={"save": str(save).lower()},
        files=[("file", ("bon.jpg", image, "image/jpeg")) for image in images],
    )
    assert response.status_code == 200, response.text
    return response.json()


def waiting_url(home_id: str, receipt_id: str) -> str:
    return f"/api/households/{home_id}/receipts/waiting/{receipt_id}"


async def reopened(home: Home, receipt_id: str) -> dict[str, Any]:
    return await home.get_json(f"receipts/waiting/{receipt_id}")


def tops(receipt: dict[str, Any]) -> list[list[tuple[int, float]]]:
    """The page and top edge of each item's boxes."""
    return [
        [(box["page"], box["corners"][0][1]) for box in item.get("boxes", [])]
        for item in receipt["items"]
    ]


async def saved_photos(sessions: Sessions) -> int:
    async with sessions() as db:
        return (await db.execute(text("select count(*) from waiting_receipt_photos"))).scalar_one()


async def test_every_member_reopens_an_incomplete_receipt_with_its_photo(
    anna: Home, make_user: MakeUser, reads: Reads
) -> None:
    ben = await join(anna, await make_user("Ben"))
    reads(INCOMPLETE, printed("H-MILCH", 0.3), printed("SCHLAGSAHNE", 0.2, page=1))
    pages = [jpeg(200), jpeg(100)]

    scanned = await scan(anna, *pages)
    opened = await reopened(ben, scanned["waiting_id"])

    assert tops(scanned) == [[(0, 0.3)], [(1, 0.2)]]
    assert opened == scanned
    assert opened["total_cents"] == 617
    assert len(opened["photos"]) == 2
    for photo_id, page in zip(opened["photos"], pages, strict=True):
        shown = await ben.client.get(
            f"{waiting_url(ben.id, scanned['waiting_id'])}/photos/{photo_id}"
        )
        assert shown.status_code == 200
        assert shown.content == page
        assert shown.headers["content-type"] == "image/jpeg"
        assert shown.headers["cache-control"] == "private, no-store"
        assert shown.headers["x-content-type-options"] == "nosniff"


async def test_a_photo_answers_strangers_like_an_unknown_receipt(
    anna: Home, make_user: MakeUser, reads: Reads
) -> None:
    stranger = await Home.of(await make_user("Mallory"))
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    scanned = await scan(anna, jpeg())
    receipt_id, (photo_id,) = scanned["waiting_id"], scanned["photos"]

    unknown = await stranger.client.get(f"{waiting_url(anna.id, str(uuid4()))}/photos/{uuid4()}")
    assert unknown.status_code == 404
    for path in (waiting_url(anna.id, receipt_id), waiting_url(stranger.id, receipt_id)):
        answer = await stranger.client.get(f"{path}/photos/{photo_id}")
        assert (answer.status_code, answer.json()) == (404, unknown.json())
    # The address of a page holds only under its own receipt.
    elsewhere = await anna.client.get(f"{waiting_url(anna.id, str(uuid4()))}/photos/{photo_id}")
    assert elsewhere.status_code == 404


@pytest.mark.parametrize(
    ("receipt", "rows"),
    [
        (COMPLETE, [printed("H-MILCH", 0.3)]),
        (INCOMPLETE, [printed("Danke", 0.3)]),
        (INCOMPLETE, []),
    ],
    ids=["nothing missing", "no line found on the photo", "no words"],
)
async def test_a_photo_that_helps_nobody_is_not_kept(
    receipt: StoreReceipt, rows: list[list[Word]], anna: Home, reads: Reads, sessions: Sessions
) -> None:
    reads(receipt, *rows)

    scanned = await scan(anna, jpeg())

    assert await saved_photos(sessions) == 0
    opened = await reopened(anna, scanned["waiting_id"])
    assert opened == scanned
    assert "photos" not in opened
    assert all("boxes" not in item for item in opened["items"])


async def test_a_photo_read_without_saving_leaves_nothing_behind(
    anna: Home, reads: Reads, sessions: Sessions
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))

    scanned = await scan(anna, jpeg(), save=False)

    assert await saved_photos(sessions) == 0
    assert "photos" not in scanned


async def throw_away(home: Home, receipt_id: str, _: Sessions) -> None:
    assert (await home.client.delete(waiting_url(home.id, receipt_id))).status_code == 204


async def wait_two_weeks(_: Home, __: str, sessions: Sessions) -> None:
    async with sessions.begin() as db:
        await db.execute(text("update waiting_receipts set received_at = now() - interval '15 d'"))
        await forget_old_receipts(db)


async def delete_account(home: Home, _: str, __: Sessions) -> None:
    assert (await home.client.delete("/api/me")).status_code == 204


@pytest.mark.parametrize("end", [throw_away, wait_two_weeks, delete_account])
async def test_the_photo_goes_with_the_receipt(
    end: Callable[[Home, str, Sessions], Awaitable[None]],
    anna: Home,
    reads: Reads,
    sessions: Sessions,
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    scanned = await scan(anna, jpeg())
    assert await saved_photos(sessions) == 1

    await end(anna, scanned["waiting_id"], sessions)

    assert await saved_photos(sessions) == 0


@pytest.mark.parametrize("when", ["early", "expired", "cleaned"])
async def test_undo_restores_the_photo_only_within_24_hours_of_adding(
    when: str, anna: Home, reads: Reads, sessions: Sessions
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    original = await scan(anna, jpeg())
    receipt_id = original["waiting_id"]
    photo_url = f"{waiting_url(anna.id, receipt_id)}/photos/{original['photos'][0]}"
    taken = command("take_receipt", receipt_id=receipt_id)
    await anna.send(taken)

    assert (await anna.client.get(photo_url)).status_code == 404
    async with sessions.begin() as db:
        seconds = await db.scalar(
            text("select extract(epoch from (expires_at - now())) from waiting_receipt_photos")
        )
        assert seconds is not None and 86340 < seconds <= 86400
        assert await expire_photos(db) is not None
        if when != "early":
            await db.execute(
                text("update waiting_receipt_photos set expires_at = now() - interval '1 second'")
            )
        if when == "cleaned":
            await expire_photos(db)
    if when == "cleaned":
        assert await saved_photos(sessions) == 0

    await anna.send(command("undo", event_id=taken["id"]))
    opened = await reopened(anna, receipt_id)
    if when == "early":
        assert opened == original
        assert (await anna.client.get(photo_url)).content == jpeg()
    else:
        assert [item["name"] for item in opened["items"]] == ["H-MILCH", "SCHLAGSAHNE"]
        assert opened["missing"] == {"type": "items_missing", "count": 2}
        assert opened["total_cents"] == 617
        assert "photos" not in opened
        assert tops(opened) == [[], []]
        assert (await anna.client.get(photo_url)).status_code == 404


async def test_an_unpriced_photo_keeps_the_total_and_outlines_without_a_missing_item(
    anna: Home, reads: Reads
) -> None:
    reads(
        replace(
            INCOMPLETE,
            lines=[MILK_LINE, replace(CREAM_LINE, unit_price_cents=None)],
            missing=None,
            price_note=UnreadPrices(1),
        ),
        printed("H-MILCH", 0.3),
    )
    scanned = await scan(anna, jpeg())
    assert scanned["price_note"] == {"type": "unread_prices", "count": 1}
    assert scanned["missing"] is None
    assert scanned["total_cents"] == 617
    assert tops(scanned) == [[(0, 0.3)], []]
    assert await reopened(anna, scanned["waiting_id"]) == scanned


async def test_the_same_photo_again_finds_its_saved_places(anna: Home, reads: Reads) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    first = await scan(anna, jpeg())
    reads(INCOMPLETE, printed("H-MILCH", 0.9))

    assert await scan(anna, jpeg()) == first


async def test_another_photo_of_the_receipt_replaces_photo_and_places_together(
    anna: Home, reads: Reads, sessions: Sessions
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3), printed("SCHLAGSAHNE", 0.4))
    first = await scan(anna, jpeg(200), jpeg(201))
    reads(INCOMPLETE, printed("H-MILCH", 0.6))

    second = await scan(anna, jpeg(100))

    assert second["waiting_id"] == first["waiting_id"]
    assert tops(second) == [[(0, 0.6)], []]
    assert await reopened(anna, first["waiting_id"]) == second
    assert await scan(anna, jpeg(100)) == second
    assert await saved_photos(sessions) == 1
    url = waiting_url(anna.id, first["waiting_id"])
    # A device that still shows the first photo's places cannot load the second one under them.
    for outdated in first["photos"]:
        assert (await anna.client.get(f"{url}/photos/{outdated}")).status_code == 404
    shown = await anna.client.get(f"{url}/photos/{second['photos'][0]}")
    assert shown.content == jpeg(100)


async def test_another_photo_without_places_shows_none_and_keeps_the_saved_ones(
    anna: Home, reads: Reads
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    first = await scan(anna, jpeg(200))
    reads(INCOMPLETE)

    second = await scan(anna, jpeg(100))

    assert second["waiting_id"] == first["waiting_id"]
    assert "photos" not in second
    assert tops(second) == [[], []]
    assert await reopened(anna, first["waiting_id"]) == first


async def test_a_retry_shows_no_places_of_a_photo_that_replaced_its_own_meanwhile(
    anna: Home, reads: Reads, monkeypatch: pytest.MonkeyPatch
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    first = await scan(anna, jpeg(200))
    find = routes.waiting_upload

    async def replaced_after(
        db: AsyncSession, household_id: UUID, upload: bytes
    ) -> WaitingReceipt | None:
        found = await find(db, household_id, upload)
        async with async_sessionmaker(db.bind).begin() as other:
            await routes.keep_waiting(
                other,
                household_id,
                INCOMPLETE,
                via="photo",
                upload=b"another photo",
                photos=await pages_to_keep(
                    INCOMPLETE, [printed("H-MILCH", 0.9)], [Photo.checked(jpeg(100))]
                ),
            )
        return found

    monkeypatch.setattr(routes, "waiting_upload", replaced_after)
    retried = await scan(anna, jpeg(200))

    assert retried["waiting_id"] == first["waiting_id"]
    assert "photos" not in retried
    assert tops(retried) == [[], []]
    # Whoever opens the receipt gets the new photo with its own places.
    opened = await reopened(anna, first["waiting_id"])
    assert tops(opened) == [[(0, 0.9)], []]
    assert opened["photos"] != first["photos"]


async def test_the_same_lines_with_another_total_are_another_receipt(
    anna: Home, reads: Reads
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    first = await scan(anna, jpeg(200))
    reads(replace(INCOMPLETE, total_cents=717), printed("H-MILCH", 0.6))

    second = await scan(anna, jpeg(100))

    assert second["waiting_id"] != first["waiting_id"]
    assert second["total_cents"] == 717
    assert await reopened(anna, first["waiting_id"]) == first


@pytest.mark.parametrize(
    ("before", "after"), [(None, 617), (617, None)], ids=["learns the total", "keeps the total"]
)
async def test_a_read_without_a_total_is_the_same_receipt(
    before: int | None, after: int | None, anna: Home, reads: Reads
) -> None:
    reads(replace(INCOMPLETE, total_cents=before), printed("H-MILCH", 0.3))
    first = await scan(anna, jpeg(200))
    reads(replace(INCOMPLETE, total_cents=after), printed("H-MILCH", 0.6))

    second = await scan(anna, jpeg(100))

    assert second["waiting_id"] == first["waiting_id"]
    assert second["total_cents"] == 617
    assert await reopened(anna, first["waiting_id"]) == second


async def test_a_pdf_of_the_receipt_shows_no_photo(anna: Home) -> None:
    response = await anna.client.post(
        f"/api/households/{anna.id}/receipts",
        params={"save": "true"},
        files={"file": ("b.pdf", receipt_pdf("H-MILCH  1,89 B"), "application/pdf")},
    )

    assert "photos" not in response.json()


async def test_photo_and_items_added_by_hand_move_with_the_receipt(
    anna: Home, reads: Reads
) -> None:
    cabin = (await anna.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    there = await Home.of(anna.client, cabin)
    reads(INCOMPLETE, printed("H-MILCH", 0.3), printed("SCHLAGSAHNE", 0.4))
    scanned = await scan(anna, jpeg())
    receipt_id, (photo_id,) = scanned["waiting_id"], scanned["photos"]
    lines = [
        {"text": item["text"], "name": item["name"], "units": item["units"]}
        for item in scanned["items"]
    ]
    butter = {"text": None, "name": "Butter", "units": 2, "manual": True}
    move = f"{waiting_url(anna.id, receipt_id)}/move"

    moved = await anna.client.post(
        move, json={"destination_id": cabin, "lines": [*lines, butter], "opened_by_hand": []}
    )

    assert moved.status_code == 200, moved.text
    assert moved.json()["lines"] == 3
    opened = await reopened(there, receipt_id)
    assert [(i["name"], i["units"], i.get("manual")) for i in opened["items"]] == [
        ("H-MILCH", 1, None),
        ("SCHLAGSAHNE", 1, None),
        ("Butter", 2, True),
    ]
    assert tops(opened) == [[(0, 0.3)], [(0, 0.4)], []]
    assert opened["total_cents"] == 617
    shown = await anna.client.get(f"{waiting_url(cabin, receipt_id)}/photos/{photo_id}")
    assert shown.content == jpeg()
    gone = await anna.client.get(f"{waiting_url(anna.id, receipt_id)}/photos/{photo_id}")
    assert gone.status_code == 404

    # Moving back with another item by hand, and without the first, replaces them.
    salt = {"text": None, "name": "Salz", "units": 1, "manual": True}
    back = await anna.client.post(
        f"{waiting_url(cabin, receipt_id)}/move",
        json={"destination_id": anna.id, "lines": [*lines, salt], "opened_by_hand": ["Butter"]},
    )
    assert back.status_code == 200, back.text
    returned = await reopened(anna, receipt_id)
    assert [item["name"] for item in returned["items"]] == ["H-MILCH", "SCHLAGSAHNE", "Salz"]
    assert returned["photos"] == [photo_id]


async def test_a_move_refuses_more_items_by_hand_than_a_receipt_has(
    anna: Home, reads: Reads
) -> None:
    cabin = (await anna.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    reads(INCOMPLETE)
    receipt_id = (await scan(anna, jpeg()))["waiting_id"]
    lines = [{"text": name, "name": name, "units": 1} for name in ("H-MILCH", "SCHLAGSAHNE")]
    by_hand = {"text": None, "name": "Butter", "units": 1, "manual": True}
    many = [by_hand] * (routes.MAX_SEARCH_KEYS + 1)

    refused = await anna.client.post(
        f"{waiting_url(anna.id, receipt_id)}/move",
        json={"destination_id": cabin, "lines": [*lines, *many], "opened_by_hand": []},
    )

    assert refused.status_code == 413
    assert len((await reopened(anna, receipt_id))["items"]) == 2


async def with_butter(home: Home, reads: Reads) -> tuple[str, str, list[dict[str, Any]]]:
    """A waiting receipt that came to the cabin with two printed lines and butter by hand: the
    cabin, the receipt, and its lines as saved."""
    cabin = (await home.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    reads(INCOMPLETE)
    receipt_id = (await scan(home, jpeg()))["waiting_id"]
    lines = [{"text": name, "name": name, "units": 1} for name in ("H-MILCH", "SCHLAGSAHNE")]
    lines.append({"text": None, "name": "Butter", "units": 1, "manual": True})
    moved = await move(home, home.id, cabin, receipt_id, lines=lines, opened_by_hand=[])
    assert moved == 200
    return cabin, receipt_id, lines


async def move(home: Home, source: str, to: str, receipt_id: str, **body: object) -> int:
    answer = await home.client.post(
        f"{waiting_url(source, receipt_id)}/move", json={"destination_id": to, **body}
    )
    if answer.status_code == 409:
        assert answer.json()["detail"] == "receipt_changed"
    return answer.status_code


async def names(home: Home, household_id: str, receipt_id: str) -> list[tuple[str, bool]]:
    opened = await reopened(await Home.of(home.client, household_id), receipt_id)
    return [(item["name"], item.get("manual", False)) for item in opened["items"]]


async def test_an_outdated_review_cannot_move_a_receipt_and_drop_what_was_added_by_hand(
    anna: Home, reads: Reads
) -> None:
    cabin, receipt_id, lines = await with_butter(anna, reads)

    salt = {"text": None, "name": "Salz", "units": 1, "manual": True}

    added = await move(anna, cabin, anna.id, receipt_id, lines=lines[:2], opened_by_hand=[])
    swapped = await move(
        anna, cabin, anna.id, receipt_id, lines=[*lines[:2], salt], opened_by_hand=["Salz"]
    )

    assert (added, swapped) == (409, 409)
    assert await names(anna, cabin, receipt_id) == [
        ("H-MILCH", False),
        ("SCHLAGSAHNE", False),
        ("Butter", True),
    ]


async def test_an_item_by_hand_that_the_review_removed_stays_behind(
    anna: Home, reads: Reads
) -> None:
    cabin, receipt_id, lines = await with_butter(anna, reads)

    moved = await move(anna, cabin, anna.id, receipt_id, lines=lines[:2], opened_by_hand=["Butter"])

    assert moved == 200

    assert await names(anna, anna.id, receipt_id) == [("H-MILCH", False), ("SCHLAGSAHNE", False)]


async def test_an_older_app_moves_a_receipt_with_an_item_by_hand(anna: Home, reads: Reads) -> None:
    cabin, receipt_id, lines = await with_butter(anna, reads)
    # It does not know that one was added by hand.
    lines = [{key: line[key] for key in ("text", "name", "units")} for line in lines]

    assert await move(anna, cabin, anna.id, receipt_id, lines=lines[:2]) == 409
    assert await move(anna, cabin, anna.id, receipt_id, lines=lines) == 200

    assert await names(anna, anna.id, receipt_id) == [
        ("H-MILCH", False),
        ("SCHLAGSAHNE", False),
        ("Butter", True),
    ]


@pytest.mark.parametrize(
    "change",
    [
        {"units": 2},
        {"unit_price_cents": 129},
        {"edits": {"checked": False}},
        {"edits": {"variant": "gesalzen"}},
    ],
)
async def test_a_move_checks_all_saved_fields_of_items_added_by_hand(
    anna: Home, reads: Reads, change: dict[str, Any]
) -> None:
    cabin, receipt_id, lines = await with_butter(anna, reads)
    old = lines[-1]
    edited = {**old, **change}
    assert (
        await move(
            anna, cabin, anna.id, receipt_id, lines=[*lines[:2], edited], opened_by_hand=[old]
        )
        == 200
    )
    assert await move(anna, anna.id, cabin, receipt_id, lines=lines, opened_by_hand=[old]) == 409
    assert await move(anna, anna.id, cabin, receipt_id, lines=lines, opened_by_hand=[edited]) == 200


async def test_existing_pages_survive_the_migration_in_both_directions(
    anna: Home,
    reads: Reads,
    sessions: Sessions,
    settings: Settings,
) -> None:
    config = alembic_config(settings)
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    saved = await scan(anna, jpeg())
    reads(replace(INCOMPLETE, total_cents=777), printed("H-MILCH", 0.7))
    taken = await scan(anna, jpeg(200))
    await anna.send(command("take_receipt", receipt_id=taken["waiting_id"]))
    assert await saved_photos(sessions) == 2

    await asyncio.to_thread(alembic.downgrade, config, "6c24d9b8a10e")
    assert await saved_photos(sessions) == 1
    await asyncio.to_thread(alembic.upgrade, config, "head")
    assert await reopened(anna, saved["waiting_id"]) == saved


@pytest.mark.ocr
async def test_a_real_paper_photo_with_a_lost_price_can_be_checked_again(anna: Home) -> None:
    photo = Path(__file__).parent / "receipts/corpus/rewe-darmstadt-hand/1.jpg"
    scanned = await scan(anna, photo.read_bytes())
    assert scanned["price_note"] == {"type": "unread_prices", "count": 1}
    assert scanned["missing"] is None
    assert scanned["total_cents"] == 778
    assert [item["line_price_cents"] for item in scanned["items"]] == [479, None]
    assert len(scanned["photos"]) == 1
    assert all(tops(scanned))
    assert await reopened(anna, scanned["waiting_id"]) == scanned


@pytest.mark.parametrize(
    ("body", "total", "expected"),
    [
        ("MILCH  0,66 B\n2 Stk x  0,33\nMILCH  0,34 B", "1,00", 99),
        ("MILCH  0,66 B\n2 Stk x  0,33\nMILCH  0,34 B\nBROT", "2,99", 99),
        ("MILCH  0,66 B\n2 Stk x  0,33\nMILCH  0,34 B\nBROT", "0,60", 0),
        ("MILCH  0,66 B\n2 Stk x  0,33\nMILCH  0,34 B", "1,60", 0),
        ("MILCH  0,66 B\n2 Stk x  0,33\nMILCH  0,34 B", "0,60", 0),
    ],
)
async def test_only_trusted_receipt_prices_reach_spending_after_a_legacy_move_and_undo(
    anna: Home, reads: Reads, now: datetime, body: str, total: str, expected: int
) -> None:
    receipt = read_receipt(f"REWE\nEUR\n{body}\nSUMME EUR {total}", "photo")
    reads(receipt, printed("MILCH", 0.3))
    scanned = await scan(anna, jpeg())
    rid = scanned["waiting_id"]
    assert scanned["items"][0]["line_price_cents"] == 100
    assert scanned["items"][0]["unit_price_cents"] == (33 if expected else None)
    destination = (await anna.client.post("/api/households", json={"name": "Cabin"})).json()["id"]
    there = await Home.of(anna.client, destination)
    # The installed app sends neither the exact line price nor a snapshot of all manual fields.
    lines = [{k: item[k] for k in ("text", "name", "units")} for item in scanned["items"]]
    extra = {"text": None, "name": "Butter", "units": 1, "manual": True}
    assert await move(anna, anna.id, there.id, rid, lines=[*lines, extra], opened_by_hand=[]) == 200
    assert await move(anna, there.id, anna.id, rid, lines=lines, opened_by_hand=["Butter"]) == 200
    taken = command("take_receipt", receipt_id=rid)
    await anna.send(taken)
    await anna.send(command("undo", event_id=taken["id"]))
    restored = await reopened(anna, rid)
    assert restored["price_note"] == scanned["price_note"]
    line = restored["items"][0]
    assert (line["units"], line["line_price_cents"]) == (3, 100)
    take = command("take_receipt", receipt_id=rid)
    purchase = anna.add(MILK, units=line["units"], receipt=take["id"])
    if line["unit_price_cents"] is not None:
        purchase["unit_price_cents"] = line["unit_price_cents"]
    await anna.send(take, at(now, purchase))
    assert (await spending(anna))[-1]["cents"] == expected


async def test_idle_photo_expiry_retries_even_while_mail_cleanup_is_blocked(
    anna: Home, reads: Reads, sessions: Sessions, monkeypatch: pytest.MonkeyPatch
) -> None:
    reads(INCOMPLETE, printed("H-MILCH", 0.3))
    scanned = await scan(anna, jpeg())
    await anna.send(command("take_receipt", receipt_id=scanned["waiting_id"]))
    blocked = asyncio.Event()
    mail_started = asyncio.Event()
    cleaned = asyncio.Event()
    calls = 0

    @asynccontextmanager
    async def session() -> AsyncIterator[AsyncSession]:
        async with sessions() as db:
            yield db
        if not await saved_photos(sessions):
            cleaned.set()

    async def stalled_mail(db: AsyncSession) -> None:
        mail_started.set()
        await blocked.wait()

    async def fail_once(db: AsyncSession) -> float | None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise ConnectionError
        if calls == 2:
            await db.execute(
                text("update waiting_receipt_photos set expires_at = now() + interval '0.2 s'")
            )
        return await expire_photos(db)

    assert 0 < inbound.CLEANUP_RETRY_SECONDS <= 300
    monkeypatch.setattr(inbound, "CLEANUP_RETRY_SECONDS", 0.01)
    monkeypatch.setattr(inbound, "forget_old_receipts", stalled_mail)
    monkeypatch.setattr(inbound, "expire_photos", fail_once)
    worker = inbound.forget_old_receipts_hourly(MagicMock(get_session=session))
    async with asyncio.timeout(4), worker(MagicMock()):
        await mail_started.wait()
        await cleaned.wait()
    assert calls >= 3
