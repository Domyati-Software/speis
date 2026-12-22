import json
import re
from unittest.mock import AsyncMock
from uuid import uuid4

import msgspec
import pytest
from litestar import Request
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.app import create_app
from speis.config import Settings
from speis.foods.catalog import built_in_food_id
from speis.notifications.push import Push
from speis.receipts import routes, waiting
from speis.receipts.inbound import MAX_DAILY_SHORTCUT_RECEIPTS, accepted_message, is_german
from speis.receipts.lines import (
    MAX_SEARCH_KEYS,
    AmountMissing,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    merged,
)
from speis.receipts.shortcut import (
    MAX_RAW_LINES,
    MAX_SHORTCUT_BYTES,
    _normalize_store,
    _parse_eur_cents,
    parse_shortcut_receipt,
)
from speis.receipts.stores import OTHER, ReceiptTooLarge
from tests.conftest import PUBLIC_URL, FakePush, Logged, MakeUser
from tests.stock_helpers import MILK, Home, command, join, signed_up


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def shortcut_path(home: Home) -> str:
    response = await home.client.get(f"/api/households/{home.id}/receipt-shortcut")
    assert response.status_code == 200
    return response.json()["url"].removeprefix(PUBLIC_URL)


# --- Pure unit tests ---


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (None, False),
        ("", False),
        ("en-US,en;q=0.9", False),
        ("en,de;q=0.8", False),
        ("de", True),
        ("de-DE,de;q=0.9,en;q=0.8", True),
        ("DE-AT", True),
        ("de_CH;q=0.9", True),
    ],
)
def test_is_german_reads_primary_accept_language(header: str | None, expected: bool) -> None:
    assert is_german(header) is expected


def test_localized_messages_cover_singular_and_plural() -> None:
    assert accepted_message(1, german=False) == "1 line is waiting in Speis for review."
    assert accepted_message(4, german=False) == "4 lines are waiting in Speis for review."
    assert accepted_message(1, german=True) == "1 Zeile wartet in Speis zur Prüfung."
    assert accepted_message(4, german=True) == "4 Zeilen warten in Speis zur Prüfung."


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("REWE", "rewe"),
        ("REWE Markt GmbH", "rewe"),
        ("Aldi Süd", "aldi"),
        ("ALDI Nord", "aldi"),
        ("dm-drogerie markt", "dm"),
        ("Müller", "mueller"),
        ("Mu\u0308ller", "mueller"),
        ("Müller Drogeriemarkt", "mueller"),
        ("Netto Marken-Discount", "netto"),
        ("Wolt Market", "wolt"),
        ("E-Center", "edeka"),
        ("INTERSPAR", "spar"),
        ("BILLA PLUS", "billa"),
        ("Tante Emma Laden", OTHER),
        (None, OTHER),
        (123, OTHER),
    ],
)
def test_normalize_store_maps_known_names_and_falls_back_to_other(
    raw: object, expected: str
) -> None:
    assert _normalize_store(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (2, 200),
        (-2, -200),
        (2.18, 218),
        (0.1 + 0.2, 30),
        (1.005, 101),
        ("1.005", 101),
        ("1.23,45", None),
        ("1,23.45", None),
        ("1,09", 109),
        ("1.09", 109),
        ("1,29 €", 129),
        ("EUR 12,50", 1250),
        ("-0,25", -25),
        ("\u22120,25 €", -25),
        ("1.234,56", 123456),
        ("1,234.56 EUR", 123456),
        (True, None),
        (False, None),
        (float("nan"), None),
        (float("inf"), None),
        ("", None),
        ("not-a-price", None),
        ("1.23.45", None),
        (10**12, None),
    ],
)
def test_parse_eur_cents_uses_decimal_and_rejects_invalid_values(
    raw: object, expected: int | None
) -> None:
    assert _parse_eur_cents(raw) == expected


def test_parse_shortcut_receipt_accepts_primary_shape_and_field_aliases() -> None:
    payload = {
        "store": "REWE Markt",
        "lines": [
            {"text": "H-Milch 3,5%", "units": 2, "amount": 2.18},
            {"name": "Butter", "quantity": "1", "price": "2,29 €"},
            {"name": "Joghurt", "count": 3, "unit_price_cents": 79},
            {"name": "Pfand 0,25", "amount": "0,25"},
            {"name": "Treuerabatt", "amount": "-0,50"},
            {"name": ""},
            "not-a-dict",
        ],
        "total": "6,59",
    }

    receipt = parse_shortcut_receipt(json.dumps(payload).encode())

    assert receipt.store == "rewe"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("H-MILCH 3,5%", "H-Milch 3,5%", 2, 109),
        ReceiptLine("BUTTER", "Butter", 1, 229),
        ReceiptLine("JOGHURT", "Joghurt", 3, 79),
    ]


def test_parse_shortcut_receipt_reports_amount_missing_when_total_exceeds_lines() -> None:
    payload = {
        "store": "EDEKA",
        "lines": [
            {"name": "Milch", "amount": "1,19"},
            {"name": "Pfand", "amount": "0,25"},
            {"name": "Coupon", "amount": "-0,10"},
        ],
        "total": "3,34",
    }

    receipt = parse_shortcut_receipt(json.dumps(payload).encode())

    assert receipt.missing == AmountMissing(200)


def test_parse_shortcut_receipt_skips_amount_missing_when_any_line_has_no_price() -> None:
    payload = {
        "store": "REWE",
        "lines": [
            {"name": "Milch", "amount": "1,19"},
            {"name": "Brot"},
        ],
        "total": "5,00",
    }

    receipt = parse_shortcut_receipt(json.dumps(payload).encode())

    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("MILCH", "Milch", 1, 119),
        ReceiptLine("BROT", "Brot", 1, None),
    ]


@pytest.mark.parametrize(
    "wrapped",
    [
        '```json\n{"store":"Lidl","lines":[{"name":"Milch","amount":"1,19"}]}\n```',
        '```\n{"store":"Lidl","lines":[{"name":"Milch","amount":"1,19"}]}\n```',
        '\ufeff{"store":"Lidl","lines":[{"name":"Milch","amount":"1,19"}]}',
    ],
)
def test_parse_shortcut_receipt_unwraps_markdown_fences_and_bom(wrapped: str) -> None:
    receipt = parse_shortcut_receipt(wrapped.encode())

    assert receipt.store == "lidl"
    assert receipt.lines == [ReceiptLine("MILCH", "Milch", 1, 119)]


def test_parse_shortcut_receipt_accepts_compact_model_read_shape() -> None:
    raw = json.dumps(
        {
            "r": True,
            "s": "dm",
            "l": ["Haferdrink Natur|2|115", "Duschgel|1|95"],
        }
    ).encode()

    receipt = parse_shortcut_receipt(raw)

    assert receipt.store == "dm"
    assert receipt.lines == [
        ReceiptLine("HAFERDRINK NATUR", "Haferdrink Natur", 2, 115),
        ReceiptLine("DUSCHGEL", "Duschgel", 1, 95),
    ]


def test_parse_shortcut_receipt_applies_aldi_edeka_and_billa_rules() -> None:
    aldi = parse_shortcut_receipt(
        json.dumps(
            {
                "store": "Aldi Süd",
                "lines": [{"name": "123456 Vollmilch 3,5%", "amount": 1.09}],
            }
        ).encode()
    )
    assert aldi.store == "aldi"
    assert aldi.lines == [ReceiptLine("ALDI 123456", "VOLLMILCH 3,5%", 1, 109)]

    edeka = parse_shortcut_receipt(
        json.dumps(
            {
                "store": "EDEKA",
                "lines": [{"name": "Beleg Wurst/Schinken BED / PREPACK", "amount": 3.5}],
            }
        ).encode()
    )
    assert edeka.store == "edeka"
    assert edeka.lines == [ReceiptLine(None, "BELEG WURST/SCHINKEN", 1, 350)]

    billa = parse_shortcut_receipt(
        json.dumps(
            {
                "store": "BILLA",
                "lines": [{"name": "IC CV VOLLMILCH 1L", "amount": 1.29}],
            }
        ).encode()
    )
    assert billa.store == "billa"
    assert billa.lines == [ReceiptLine("IC CV VOLLMILCH 1L", "CLEVER VOLLMILCH 1L", 1, 129)]


@pytest.mark.parametrize(
    "raw",
    [
        b"not json",
        rb'{"lines": [{"text": "Milk\u0000"}]}',
        rb'{"lines": [{"text": "Milch", "english": "Milk\u0000"}]}',
        b"\xff\xfe",
        b"[]",
        b'{"is_receipt": false, "lines": [{"name": "Milch", "amount": 1.19}]}',
        b'{"is_receipt": "yes", "lines": [{"name": "Milch", "amount": 1.19}]}',
        b'{"store": "rewe", "lines": []}',
        b'{"store": "rewe", "lines": [{"name": "Pfand 0,25", "amount": 0.25}]}',
        b'{"r": false, "s": "rewe", "l": []}',
        b'{"r": true, "s": "rewe", "l": []}',
        b'{"r": "bad", "s": "rewe", "l": []}',
    ],
)
def test_parse_shortcut_receipt_rejects_non_receipts(raw: bytes) -> None:
    with pytest.raises(NotAReceipt):
        parse_shortcut_receipt(raw)


def test_parse_shortcut_receipt_rejects_receipts_over_search_or_raw_budget() -> None:
    too_many_keys = json.dumps(
        {
            "store": "rewe",
            "lines": [{"name": f"Item {i}", "amount": 1.0} for i in range(MAX_SEARCH_KEYS + 1)],
        }
    ).encode()
    with pytest.raises(ReceiptTooLarge):
        parse_shortcut_receipt(too_many_keys)

    too_many_raw = json.dumps(
        {
            "store": "rewe",
            "lines": [{"name": "Milch", "amount": 1.0} for _ in range(MAX_RAW_LINES + 1)],
        }
    ).encode()
    with pytest.raises(ReceiptTooLarge):
        parse_shortcut_receipt(too_many_raw)


def test_parse_shortcut_receipt_preserves_optional_search_name_and_aliases() -> None:
    payload = {
        "store": "Mercadona",
        "lines": [
            {"text": "NARANJA MALLA 2KG", "english": "Oranges", "amount": 2.49},
            {"text": "LECHE ENTERA 1L", "search_name": "Whole milk", "amount": 0.95},
            {"text": "PAN DE MOLDE", "translation": "Sliced bread", "amount": 1.35},
            {"text": "QUESO MANCHEGO", "name": "Manchego cheese", "amount": 3.5},
            {"text": "Oranges", "english": "  oranges  ", "amount": 2.0},
            {"text": "YOGUR NATURAL", "english": "   ", "amount": 1.1},
        ],
    }

    receipt = parse_shortcut_receipt(json.dumps(payload).encode())

    assert receipt.store == OTHER
    assert receipt.lines == [
        ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 1, 249, search_name="Oranges"),
        ReceiptLine("LECHE ENTERA 1L", "LECHE ENTERA 1L", 1, 95, search_name="Whole milk"),
        ReceiptLine("PAN DE MOLDE", "PAN DE MOLDE", 1, 135, search_name="Sliced bread"),
        ReceiptLine("QUESO MANCHEGO", "QUESO MANCHEGO", 1, 350, search_name="Manchego cheese"),
        ReceiptLine("ORANGES", "Oranges", 1, 200),
        ReceiptLine("YOGUR NATURAL", "YOGUR NATURAL", 1, 110),
    ]


def test_merged_preserves_search_name_from_either_duplicate_line() -> None:
    first_has = merged(
        [
            ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 1, 249, search_name="Oranges"),
            ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 1, 249),
        ]
    )
    second_has = merged(
        [
            ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 1, 249),
            ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 1, 249, search_name="Oranges"),
        ]
    )

    expected = [
        ReceiptLine("NARANJA MALLA 2KG", "NARANJA MALLA 2KG", 2, 249, search_name="Oranges")
    ]
    assert first_has == expected
    assert second_has == expected


def test_parse_shortcut_receipt_unwraps_apple_shortcuts_rtf_and_escapes() -> None:
    rtf = (
        b"{\\rtf1\\ansi\\ansicpg1252\\cocoartf2908\n"
        b"\\cocoatextscaling1\\cocoaplatform1{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}\n"
        b"{\\colortbl;\\red255\\green255\\blue255;}\n"
        b"{\\*\\expandedcolortbl;;}\n"
        b"\\pard\\tx560\\pardirnatural\\partightenfactor0\n\n"
        b'\\f0\\fs24 \\cf0 \\{"is_receipt": true, "store": "nahkauf", "lines": ['
        b'\\{"text": "M\\\'fcller Milch", "english": "Milk", "units": 1, "amount": 1.29\\}, '
        b'\\{"text": "PI\\u209?A", "english": "Pineapple", "units": 2, "amount": 4.98\\}]\\}}'
    )

    receipt = parse_shortcut_receipt(rtf)

    assert receipt.store == "nahkauf"
    assert receipt.lines == [
        ReceiptLine("MÜLLER MILCH", "Müller Milch", 1, 129, search_name="Milk"),
        ReceiptLine("PIÑA", "PIÑA", 2, 249, search_name="Pineapple"),
    ]


def test_parse_shortcut_receipt_unwraps_fenced_json_with_leading_prose() -> None:
    raw = (
        b"Here is the receipt:\n"
        b'```json\n{"store": "Lidl", "lines": [{"text": "Milch", "amount": 1.19}]}\n```'
    )

    receipt = parse_shortcut_receipt(raw)

    assert receipt.store == "lidl"
    assert receipt.lines == [ReceiptLine("MILCH", "Milch", 1, 119)]


@pytest.mark.parametrize(
    "extra",
    [{}, {"search_name": None}, {"search_name": "Milk"}],
)
def test_waiting_lines_round_trip_without_changing_nullable_prices(
    extra: dict[str, str | None],
) -> None:
    row = {"text": "MILCH", "name": "Milch", "units": 1, "unit_price_cents": None, **extra}
    parsed = msgspec.convert({"lines": [row]}, ParsedReceipt)
    assert parsed.lines[0].search_name == extra.get("search_name", msgspec.UNSET)
    saved = waiting.waiting_receipt(
        uuid4(),
        parse_shortcut_receipt(msgspec.json.encode({"lines": [{"text": "Milch", **extra}]})),
    )
    assert saved.lines == [{k: v for k, v in row.items() if k != "search_name" or v is not None}]
    assert msgspec.convert(saved.lines, list[ReceiptLine]) == [
        ReceiptLine("MILCH", "Milch", 1, search_name=extra.get("search_name") or msgspec.UNSET)
    ]
    assert json.loads(msgspec.json.encode(parsed.lines)) == [row]


@pytest.mark.parametrize("field", ["amount", "unit_price_cents"])
def test_negative_prices_are_skipped_and_zero_keeps_an_unpriced_item(field: str) -> None:
    receipt = parse_shortcut_receipt(
        msgspec.json.encode({"lines": [{"text": "Milch", field: 0}, {"text": "Butter", field: -1}]})
    )
    assert receipt.lines == [ReceiptLine("MILCH", "Milch", 1)]


def test_compact_receipts_normalize_stores_and_exclude_deposits() -> None:
    receipt = parse_shortcut_receipt(
        b'{"r":true,"s":"REWE","l":["Pfand|1|100","Milk|1|0","Butter|1|-100"]}'
    )
    assert receipt.store == "rewe"
    assert receipt.lines == [ReceiptLine("MILK", "Milk", 1)]
    with pytest.raises(NotAReceipt):
        parse_shortcut_receipt(b'{"r":true,"s":"REWE","l":["Pfand|1|100"]}')


def test_malformed_quantities_and_prices_are_treated_as_unreadable() -> None:
    digits = "9" * 5000
    payload = {
        "lines": [
            {"text": "Milch", "units": "²", "unit_price_cents": digits},
            {"text": "Butter", "units": digits},
        ]
    }
    compact = {"r": True, "s": "rewe", "l": [f"Milch|{digits}|{digits}", f"Butter|1|{digits}.0"]}
    for raw in (payload, compact):
        assert parse_shortcut_receipt(msgspec.json.encode(raw)).lines == [
            ReceiptLine("MILCH", "Milch", 1),
            ReceiptLine("BUTTER", "Butter", 1),
        ]


def test_malformed_rtf_parameters_and_deep_json_are_rejected() -> None:
    for word in (rb"\u", rb"\uc"):
        with pytest.raises(NotAReceipt):
            parse_shortcut_receipt(rb"{\rtf1" + word + b"9" * 5000 + b"}")
    with pytest.raises(NotAReceipt):
        parse_shortcut_receipt(b"[" * 100000 + b"]" * 100000)


@pytest.mark.parametrize(
    ("rtf", "expected"),
    [
        (r"\uc0\u55357 \u56842 ", "😊"),
        (r"\u-10179?\u-8704?", "😀"),
        (r"\u55357?", ""),
        (r"\u56842?", ""),
        (r"{\*\hidden {nested} text}", ""),
    ],
)
def test_rtf_combines_utf16_pairs_and_drops_lone_surrogates(rtf: str, expected: str) -> None:
    raw = r'{\rtf1 \{"lines":[\{"text":"Milk' + rtf + r'!"\}]\}}'
    receipt = parse_shortcut_receipt(raw.encode())
    assert receipt.lines[0].name == f"Milk{expected}!"


# --- HTTP integration tests ---


async def test_shortcut_and_receipt_mail_rotate_independently(
    anna: Home, settings: Settings, client: AsyncTestClient
) -> None:
    icloud_url = "https://www.icloud.com/shortcuts/0123456789abcdef"
    configured = msgspec.structs.replace(settings, shortcut_icloud_url=icloud_url)
    mail = f"/api/households/{anna.id}/receipt-address"
    link = f"/api/households/{anna.id}/receipt-shortcut"
    payload = {"lines": [{"text": "Milch"}]}
    async with AsyncTestClient(app=create_app(configured), base_url=PUBLIC_URL) as authed:
        authed.cookies = anna.client.cookies
        authed.headers["origin"] = PUBLIC_URL
        address = (await authed.get(mail)).json()["address"]
        local_part = address.split("@")[0]
        rejected = await client.post(f"/api/inbound/{local_part}/receipt", json=payload)
        assert (rejected.status_code, rejected.content) == (404, b"")

        first = (await authed.get(link)).json()
        assert re.fullmatch(
            rf"{re.escape(PUBLIC_URL)}/api/inbound/sh-[0-9a-hjkmnp-tv-z]{{26}}/receipt",
            first["url"],
        )
        assert first["icloud_url"] == icloud_url
        new_address = (await authed.post(mail)).json()
        assert new_address["address"] != address
        assert (await authed.get(link)).json() == first
        assert (await client.post(first["url"], json=payload)).status_code == 201

        rotated = await authed.post(link)
        assert rotated.status_code == 200
        assert rotated.json()["url"] != first["url"]
        assert rotated.json()["icloud_url"] == icloud_url
        assert (await authed.get(mail)).json() == new_address


@pytest.mark.parametrize("removed", [True, False])
async def test_personal_shortcuts_are_revoked_on_removal_or_departure(
    anna: Home, make_user: MakeUser, client: AsyncTestClient, removed: bool
) -> None:
    ben = await join(anna, await make_user("Ben"))
    anna_path = await shortcut_path(anna)
    ben_path = await shortcut_path(ben)
    assert ben_path != anna_path

    await ben.client.post(f"/api/households/{anna.id}/receipt-shortcut")
    rotated = await shortcut_path(ben)
    assert rotated != ben_path
    assert await shortcut_path(anna) == anna_path
    payload = {"lines": [{"text": "Milch"}]}
    assert (await client.post(rotated, json=payload)).status_code == 201
    ben_id = (await ben.client.get("/api/me")).json()["id"]
    actor = anna if removed else ben
    await actor.client.delete(f"/api/households/{anna.id}/members/{ben_id}")
    rejected = await client.post(rotated, json=payload)
    assert (rejected.status_code, rejected.content) == (404, b"")
    assert (await client.post(anna_path, json=payload)).status_code == 201


@pytest.mark.parametrize("event", ["rotate", "remove"])
async def test_revocation_while_reading_the_body_stops_a_shortcut_post(
    anna: Home,
    make_user: MakeUser,
    client: AsyncTestClient,
    monkeypatch: pytest.MonkeyPatch,
    event: str,
) -> None:
    ben = await join(anna, await make_user("Ben"))
    path = await shortcut_path(ben)
    ben_id = (await ben.client.get("/api/me")).json()["id"]
    base = f"/api/households/{anna.id}"
    read = Request.body

    async def revoke_during_read(request: Request) -> bytes:
        if request.url.path == path:
            if event == "rotate":
                await ben.client.post(f"{base}/receipt-shortcut")
            else:
                await anna.client.delete(f"{base}/members/{ben_id}")
        return await read(request)

    monkeypatch.setattr(Request, "body", revoke_during_read)
    response = await client.post(path, json={"lines": [{"text": "Milch"}]})
    assert (response.status_code, response.content) == (404, b"")
    assert (await anna.client.get(f"{base}/receipts/waiting")).json() == []


async def test_shortcut_is_available_without_receipt_mail(anna: Home, settings: Settings) -> None:
    no_email = msgspec.structs.replace(
        settings, email_ingest_secret=None, email_ingest_mail_domain=None
    )
    async with AsyncTestClient(app=create_app(no_email), base_url=PUBLIC_URL) as authed:
        authed.cookies = anna.client.cookies
        authed.headers["origin"] = PUBLIC_URL
        base = f"/api/households/{anna.id}"
        assert (await authed.get(f"{base}/receipt-address")).status_code == 404
        assert (await authed.post(f"{base}/receipt-address")).status_code == 404
        response = await authed.get(f"{base}/receipt-shortcut")
        assert response.status_code == 200
        assert response.json()["icloud_url"] is None
        assert response.json()["url"].startswith(f"{PUBLIC_URL}/api/inbound/sh-")


async def test_shortcut_post_saves_waiting_receipt_matches_and_pushes(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    endpoints = [await signed_up(home) for home in (anna, ben)]
    await anna.send(command("link_receipt_text", text="H-MILCH 3,5%", food_id=MILK))
    path = await shortcut_path(anna)

    # No Origin header, as iOS Shortcuts sends none.
    response = await client.post(
        path,
        json={
            "store": "REWE",
            "lines": [
                {"name": "H-Milch 3,5%", "units": 2, "amount": "2,18"},
                {"name": "Butter", "amount": "2,29"},
            ],
            "total": "4,47",
        },
        headers={"accept-language": "de-DE,de;q=0.9"},
    )

    assert response.status_code == 201
    result = response.json()
    assert result["store"] == "rewe"
    assert result["lines"] == 2
    assert result["message"] == "2 Zeilen warten in Speis zur Prüfung."

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{result['id']}")
    assert opened.status_code == 200
    matched = opened.json()
    assert matched["store"] == "rewe"
    assert matched["missing"] is None
    assert [item["text"] for item in matched["items"]] == ["H-MILCH 3,5%", "BUTTER"]
    assert matched["items"][0]["match"] == {"type": "known", "food_id": MILK, "variant": None}
    assert matched["items"][0]["unit_price_cents"] == 109

    url, tag = f"/h/{anna.id}/add", f"receipt:{anna.id}"
    assert sorted(pushes.sent) == [
        (
            endpoints[0],
            Push(
                "Neuer Kassenbon",
                "Ein REWE-Bon ist da, 2 Artikel. Jetzt durchgehen?",
                url,
                tag,
                badge=1,
            ),
        ),
        (
            endpoints[1],
            Push("New receipt", "A REWE receipt is here, 2 items. Review it?", url, tag, badge=1),
        ),
    ]


async def test_shortcut_post_returns_english_message_by_default(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)

    response = await client.post(
        path,
        json={"store": "Lidl", "lines": [{"name": "Milch", "amount": 1.19}]},
        headers={"accept-language": "en-US"},
    )

    assert response.status_code == 201
    assert response.json()["message"] == "1 line is waiting in Speis for review."


async def test_unknown_malformed_and_rotated_secrets_return_empty_404_and_stay_out_of_logs(
    anna: Home, client: AsyncTestClient, logged: Logged
) -> None:
    old_secret = (await shortcut_path(anna)).split("/")[-2]
    await anna.client.post(f"/api/households/{anna.id}/receipt-shortcut")
    inbound_logs = logged("speis.receipts.inbound")
    access_logs = logged("speis.access_log")

    for secret in [old_secret, "sh-" + "0" * 26, "not-a-valid-secret"]:
        response = await client.post(
            f"/api/inbound/{secret}/receipt",
            content=b"not valid json at all",
            headers={"content-type": "application/json"},
        )
        assert response.status_code == 404
        assert response.content == b""

    path = await shortcut_path(anna)
    current_secret = path.split("/")[-2]
    ok = await client.post(
        path,
        json={"store": "rewe", "lines": [{"name": "Milch", "amount": 1.19}]},
    )
    assert ok.status_code == 201

    all_logged = " ".join(
        record.getMessage() + " " + str(vars(record)) for record in (*inbound_logs, *access_logs)
    )
    assert old_secret not in all_logged
    assert current_secret not in all_logged


async def test_shortcut_post_returns_localized_422_for_unreadable_payload(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)

    en = await client.post(
        path,
        json={"is_receipt": False, "lines": []},
        headers={"accept-language": "en-US"},
    )
    de = await client.post(
        path,
        content=b"{broken",
        headers={"accept-language": "de-DE"},
    )

    assert en.status_code == 422
    assert en.json() == {
        "detail": "unreadable_receipt",
        "message": "Couldn't read this receipt, try a sharper photo.",
    }
    assert de.status_code == 422
    assert de.json() == {
        "detail": "unreadable_receipt",
        "message": "Der Kassenbon konnte nicht gelesen werden. Versuch ein schärferes Foto.",
    }


async def test_shortcut_post_returns_413_for_oversized_body_or_too_many_lines(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)

    for language, message in [
        ("en", "This receipt is too large."),
        ("de", "Dieser Kassenbon ist zu groß."),
    ]:
        too_big = await client.post(
            path, content=b"x" * (MAX_SHORTCUT_BYTES + 1), headers={"accept-language": language}
        )
        assert too_big.status_code == 413
        assert too_big.json() == {"detail": "receipt_too_large", "message": message}

    too_many = await client.post(
        path,
        json={
            "store": "rewe",
            "lines": [{"name": f"Product {i}", "amount": 1.0} for i in range(MAX_SEARCH_KEYS + 1)],
        },
        headers={"accept-language": "de"},
    )
    assert too_many.status_code == 413
    assert too_many.json() == {
        "detail": "receipt_too_large",
        "message": "Dieser Kassenbon ist zu groß.",
    }


async def test_shortcut_post_enforces_daily_limit(
    anna: Home, client: AsyncTestClient, settings: Settings
) -> None:
    path = await shortcut_path(anna)
    payload = {"store": "rewe", "lines": [{"name": "Milch", "amount": 1.19}]}

    engine = create_async_engine(settings.database_url)
    async with AsyncSession(engine) as db, db.begin():
        await db.execute(
            text(
                "insert into waiting_receipts (id, household_id, store, lines, received_at)"
                " select gen_random_uuid(), :hid, 'rewe', '[]'::jsonb,"
                " now() - interval '1 hour' from generate_series(1, :count)"
            ),
            {"hid": anna.id, "count": MAX_DAILY_SHORTCUT_RECEIPTS},
        )

    blocked = await client.post(path, json=payload, headers={"accept-language": "en"})
    assert blocked.status_code == 429
    assert blocked.json() == {
        "detail": "daily_limit_reached",
        "message": "Daily receipt limit reached. Try again tomorrow.",
    }

    # Moving one waiting receipt outside the 24h window frees a slot.
    async with AsyncSession(engine) as db, db.begin():
        await db.execute(
            text(
                "update waiting_receipts set received_at = now() - interval '25 hours'"
                " where id = (select id from waiting_receipts where household_id = :hid limit 1)"
            ),
            {"hid": anna.id},
        )
    await engine.dispose()

    allowed = await client.post(path, json=payload, headers={"accept-language": "en"})
    assert allowed.status_code == 201


async def test_shortcut_post_uses_english_translation_as_catalog_fallback(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)

    response = await client.post(
        path,
        json={
            "store": "Mercadona",
            "lines": [
                {
                    "text": "NARANJA MALLA 2KG",
                    "english": "Oranges",
                    "units": 1,
                    "amount": 2.49,
                }
            ],
        },
    )
    assert response.status_code == 201
    receipt_id = response.json()["id"]

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{receipt_id}")
    assert opened.status_code == 200
    matched = opened.json()
    assert matched["store"] == OTHER
    assert len(matched["items"]) == 1
    item = matched["items"][0]
    assert item["text"] == "NARANJA MALLA 2KG"
    assert item["name"] == "NARANJA MALLA 2KG"
    assert item["match"]["type"] == "suggested"
    assert str(built_in_food_id("oranges")) in item["match"]["food_ids"]


async def test_shortcut_alias_and_custom_food_take_precedence_over_english_fallback(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)
    create_naranja = command(
        "create_food", name="Naranja", category="fruit", location_kind="pantry"
    )
    await anna.send(
        command("link_receipt_text", text="NARANJA MALLA 2KG", food_id=MILK),
        create_naranja,
    )
    custom_food_id = create_naranja["id"]

    response = await client.post(
        path,
        json={
            "store": "Mercadona",
            "lines": [
                {"text": "NARANJA MALLA 2KG", "english": "Oranges", "units": 1, "amount": 2.49},
                {"text": "NARANJA ZUMO 3KG", "english": "Oranges", "units": 1, "amount": 3.29},
            ],
        },
    )
    assert response.status_code == 201
    receipt_id = response.json()["id"]

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{receipt_id}")
    assert opened.status_code == 200
    items = opened.json()["items"]
    assert items[0]["match"] == {"type": "known", "food_id": MILK, "variant": None}
    assert items[1]["match"]["type"] == "suggested"
    assert custom_food_id in items[1]["match"]["food_ids"]
    assert str(built_in_food_id("oranges")) not in items[1]["match"]["food_ids"]


async def test_shortcut_post_accepts_rtf_body_from_apple_shortcuts(
    anna: Home, client: AsyncTestClient
) -> None:
    path = await shortcut_path(anna)
    rtf = (
        b"{\\rtf1\\ansi\\ansicpg1252\\cocoartf2908\n"
        b"{\\fonttbl\\f0\\fswiss Helvetica;}\n"
        b'\\f0\\fs24 \\{"is_receipt": true, "store": "nahkauf", '
        b'"lines": [\\{"text": "TOMATE MINIRISPE", "units": 1, "amount": 2.19\\}]\\}}'
    )

    response = await client.post(
        path,
        content=rtf,
        headers={"content-type": "text/rtf", "accept-language": "de-DE"},
    )

    assert response.status_code == 201
    assert response.json()["store"] == "nahkauf"
    assert response.json()["lines"] == 1
    assert response.json()["message"] == "1 Zeile wartet in Speis zur Prüfung."


async def test_translation_cannot_override_non_food_or_a_printed_category(
    anna: Home, client: AsyncTestClient
) -> None:
    posted = await client.post(
        await shortcut_path(anna),
        json={
            "store": "dm",
            "lines": [
                {"text": "KOKOSMILCH SHAMPOO", "english": "Coconut Milk", "amount": 2.95},
                {"text": "HIPP STERNCHENNUDELN", "english": "Oranges"},
            ],
        },
    )
    opened = await anna.client.get(
        f"/api/households/{anna.id}/receipts/waiting/{posted.json()['id']}"
    )
    shampoo, baby = opened.json()["items"]
    assert shampoo["match"] == {"type": "unknown", "product": None}
    assert baby["match"]["suggested_category"] == "baby_food"


@pytest.mark.parametrize("hint", ["Oranges", "ZQX unknown"])
async def test_matching_caches_each_translation_including_misses(
    anna: Home, client: AsyncTestClient, monkeypatch: pytest.MonkeyPatch, hint: str
) -> None:
    # Exercise the full key budget without running hundreds of SQL queries per test.
    result = [built_in_food_id("oranges")] if hint == "Oranges" else []
    search = AsyncMock(
        side_effect=lambda db, household, name, limit, **kwargs: result if name == hint else []
    )
    monkeypatch.setattr(routes, "search_foods", search)
    posted = await client.post(
        await shortcut_path(anna),
        json={"lines": [{"text": f"ZQX {i}", "english": hint} for i in range(MAX_SEARCH_KEYS)]},
    )
    assert posted.status_code == 201
    opened = await anna.client.get(
        f"/api/households/{anna.id}/receipts/waiting/{posted.json()['id']}"
    )
    assert opened.status_code == 200
    assert search.await_count == MAX_SEARCH_KEYS + 1
    assert sum(call.args[2] == hint for call in search.await_args_list) == 1
