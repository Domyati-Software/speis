import random
import time
from collections.abc import Callable
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from speis.foods.catalog import built_in_food_id
from speis.receipts import pdf, routes
from speis.receipts.kaufland import parse_kaufland
from speis.receipts.lines import (
    MAX_SEARCH_KEYS,
    NotAReceipt,
    ParsedReceipt,
    ReceiptLine,
    receipt_text,
)
from speis.receipts.rewe import parse_rewe, parse_rewe_photo
from speis.receipts.routes import MAX_BYTES
from speis.receipts.stores import PARSERS, UPLOAD_PARSERS, StoreReceipt, parse_receipt
from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS
from speis.stock.commands import RECEIPT_TEXT_LENGTH
from tests.conftest import MakeUser
from tests.stock_helpers import (
    CREAM,
    MILK,
    PUDDING,
    Home,
    command,
    kaufland_pdf,
    receipt_pdf,
    text_pdf,
)

CHICKEN = str(built_in_food_id("chicken_breast"))
CORPUS = Path(__file__).parent / "receipts" / "corpus"
ITEMS = (CORPUS / "rewe-ebon" / "receipt.txt").read_text()
# An EDEKA eBon: the same `EUR` header and a `SUMME` line as REWE.
EDEKA_ITEMS = (CORPUS / "edeka-b-ebon" / "receipt.txt").read_text()


def line(text: str, units: int, price: int | None) -> ReceiptLine:
    """A line of a store that prints no article number: its key is its name."""
    return ReceiptLine(text, text, units, price)


def test_weight_discounts_and_coupons() -> None:
    text = """
      REWE Markt GmbH
        EUR
    BANANE                            1,23 B
         0,850 kg x    1,45 EUR/kg
    PFAND 0,25 EURO                   0,25 B *
                 2 Stk x    0,25
    RABATT 10%                       -0,12 B
    COUPON KAFFEE                    -1,00 B
    Bio  Vollmilch                    1,19 B
    ----------------------------------------
    SUMME                   EUR       2,30
    """

    assert parse_rewe(text).lines == [line("BANANE", 1, 123), line("BIO VOLLMILCH", 1, 119)]


def test_a_name_like_the_total_and_a_page_break_keep_the_items() -> None:
    text = """
      REWE Markt GmbH
        EUR
    SUMMER ROLLS                      2,49 B
    ----------------------------------------
    Seite 1 von 2
    MILCH                             1,19 B
    ----------------------------------------
    SUMME                   EUR       3,68
    """

    assert parse_rewe(text).lines == [line("SUMMER ROLLS", 1, 249), line("MILCH", 1, 119)]


def test_units_reach_their_item_across_other_lines() -> None:
    text = """
      REWE Markt GmbH
        EUR
    H-MILCH MINUS L                   3,78 B
    Seite 1 von 2
                 2 Stk x    1,89
    BANANE                            3,69 B
         0,850 kg x    1,45 EUR/kg
                 3 Stk x    1,23
    PFAND 0,25 EURO                   0,50 B *
    Seite 2 von 2
                 2 Stk x    0,25
    SUMME                   EUR       7,97
    """

    assert parse_rewe(text).lines == [line("H-MILCH MINUS L", 2, 189), line("BANANE", 3, 123)]


def test_units_stay_in_the_range_an_add_accepts() -> None:
    text = """
      REWE Markt GmbH
        EUR
    SAHNE                             0,00 B
                 0 Stk x    0,99
    WASSER                          150,00 B
              1500 Stk x    0,10
    SUMME                   EUR     150,00
    """

    assert parse_rewe(text).lines == [line("SAHNE", 1, None), line("WASSER", 999, 15)]


def test_a_long_line_is_cut_to_what_a_link_accepts() -> None:
    assert receipt_text("x" * 100) == "X" * 80
    assert receipt_text("a" * 79 + " b") == "A" * 79


def test_a_kaufland_count_under_a_line_without_a_price_belongs_to_that_line() -> None:
    text = """
                                Preis EUR
     K Card XTRA Rabatt               -0,54
     Milch 3,5%                        1,19 B
     Volvic Naturelle
      3 * 0,89                         2,67 A
     Leergut Getränke                 -0,75 A
       3 * 0,25                       -0,75 A
     Summe                             3,11
    """

    assert parse_kaufland(text).lines == [
        line("MILCH 3,5%", 1, 119),
        line("VOLVIC NATURELLE", 3, 89),
    ]


@pytest.mark.parametrize("text", ["", "Hello", "EUR\nMILCH  1,19 B\n", "MILCH 1,19 B\nSUMME 1,19"])
def test_text_that_is_not_a_rewe_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_rewe(text)


@pytest.mark.parametrize(
    "text", ["", "Preis EUR\nMilch  1,19 B\n", "Milch 1,19 B\nSumme 1,19", ITEMS]
)
def test_text_that_is_not_a_kaufland_receipt(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_kaufland(text)


@pytest.mark.parametrize("parse", [parse_rewe, parse_rewe_photo, parse_kaufland])
def test_an_edeka_receipt_is_not_read_as_another_store(
    parse: Callable[[str], ParsedReceipt],
) -> None:
    with pytest.raises(NotAReceipt):
        parse(EDEKA_ITEMS)


def test_a_rewe_layout_without_rewe_above_it_is_not_a_rewe_receipt() -> None:
    with pytest.raises(NotAReceipt):
        parse_rewe(ITEMS.replace("REWE", "EDEKA"))


# An eBon's items and total, and what REWE's till prints under the total at every market. The
# digits are made up.
BODY = """
                                   EUR
    BIO VOLLMILCH                     1,19 B
    ----------------------------------------
    SUMME                   EUR       1,19
"""
TILL = """
    Seriennnummer Kasse: REWE:00:11:22:33:44:55:66
    Markt:1234     Kasse:1   Bed.:000000
"""


@pytest.mark.parametrize(
    "head",
    [
        "REWE Markt GmbH",
        "REWE Erika Mustermann oHG",
        "R E W E",
        "R E W E  Mustermann oHG",
        "REWE City",
        "REWE Center",
        "REWE To Go",
        "Rewe Markt GmbH",
        "rewe",
        "R  E  W  E",
    ],
)
def test_a_head_that_names_rewe_is_a_rewe_receipt(head: str) -> None:
    text = f"{head}\nMusterstr. 1\n12345 Musterstadt\nUID Nr.: DE000000000\n{BODY}"

    receipt = parse_receipt(text, PARSERS)

    assert receipt.store == "rewe"
    assert receipt.lines == [line("BIO VOLLMILCH", 1, 119)]


def test_an_ebon_whose_head_names_no_store_is_rewe_by_its_till() -> None:
    """Some markets print only their address above the items."""
    text = f"Musterstr. 1\n12345 Musterstadt\nUID Nr.: DE000000000\n{BODY}{TILL}"

    receipt = parse_receipt(text, PARSERS)

    assert receipt.store == "rewe"
    assert receipt.lines == [line("BIO VOLLMILCH", 1, 119)]


@pytest.mark.parametrize(
    ("head", "foot"),
    [
        ("N A H K A U F", ""),
        ("Nahkauf Muster", ""),
        # No store in the head: the website under the total names it.
        ("Muster GmbH+Co.KG", "    Antworten gibt es unter www.nahkauf.de\n"),
    ],
)
def test_a_nahkauf_ebon_stays_nahkauf_though_rewes_till_printed_it(head: str, foot: str) -> None:
    text = f"{head}\nMusterstr. 1\nSteuernummer 00000000000\n{BODY}{TILL}{foot}"

    receipt = parse_receipt(text, PARSERS)

    assert receipt.store == "nahkauf"
    assert receipt.lines == [line("BIO VOLLMILCH", 1, 119)]


@pytest.mark.parametrize(
    "text",
    [
        f"Musterstr. 1\n12345 Musterstadt\nUID Nr.: DE000000000\n{BODY}",
        f"EDEKA Muster\nMusterstr. 1\n{BODY}    Kasse: 1  Bon: 1234\n",
        f"Brewery Shop\nPrewetter Str. 1\n{BODY}",
        f"Muster Markt\nMusterstr. 1\n{BODY}    Seriennummer Kasse: 00:11:22\n",
    ],
)
def test_an_eur_header_and_a_summe_line_alone_are_not_rewe(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_rewe(text)


def test_lines_with_the_same_text_are_one_row_with_their_units() -> None:
    """Kaufland prints `EHRM.PROTEIN PUDD.` as 1, then 3, then 1 further down."""
    text = """
                                Preis EUR
     Ehrm.Protein Pudd.                1,29 B
     Milch 3,5%                        1,19 B
     Ehrm.Protein Pudd. 3 * 1,29       3,87 B
     Ehrm.Protein Pudd.                1,29 B
     Summe                             7,64
    """

    assert parse_receipt(text, PARSERS).lines == [
        line("EHRM.PROTEIN PUDD.", 5, 129),
        line("MILCH 3,5%", 1, 119),
    ]


@pytest.mark.parametrize(
    ("receipt", "store"),
    [("rewe-ebon", "rewe"), ("kaufland-ebon", "kaufland"), ("edeka-b-ebon", "edeka")],
)
def test_a_receipt_names_the_store_that_read_it(receipt: str, store: str) -> None:
    parsed = parse_receipt((CORPUS / receipt / "receipt.txt").read_text(), PARSERS)

    assert parsed.store == store
    assert parsed.lines


def test_a_store_without_rules_is_read_from_an_upload_but_not_from_mail() -> None:
    """Every PDF of a forwarded mail is tried, so mail reads only the stores Speis has rules
    for."""
    text = (CORPUS.parent / "generic" / "receipts" / "lidl" / "receipt.txt").read_text()

    assert parse_receipt(text, UPLOAD_PARSERS).store == "other"
    with pytest.raises(NotAReceipt):
        parse_receipt(text, PARSERS)


def test_one_key_for_every_spelling_of_a_line() -> None:
    assert receipt_text("  h-Milch   minus l ") == "H-MILCH MINUS L"


YOGURT = str(built_in_food_id("yogurt"))


@pytest.fixture
async def anna(make_user: MakeUser) -> Home:
    return await Home.of(await make_user("Anna"))


async def test_a_receipt_suggests_foods_for_its_lines(anna: Home) -> None:
    response = await anna.read_receipt(
        receipt_pdf(
            "HAEHNCHENBRUST      2,49 B",
            "H-MILCH MINUS L     3,78 B",
            "     2 Stk x    1,89",
            "PFAND 0,25 EURO     0,25 B *",
            "XQZJ VWKY           1,00 B",
        )
    )

    assert response.status_code == 200, response.text
    chicken, milk, nothing = response.json()["items"]
    assert response.json()["missing"] is None
    assert chicken["text"] == "HAEHNCHENBRUST"
    assert chicken["match"]["type"] == "suggested"
    assert chicken["match"]["food_ids"][0] == CHICKEN
    assert len(chicken["match"]["food_ids"]) <= 3
    assert milk["units"] == 2
    assert nothing == {
        "text": "XQZJ VWKY",
        "name": "XQZJ VWKY",
        "units": 1,
        "match": {"type": "unknown", "product": None},
        "unit_price_cents": 100,
    }


async def test_a_kaufland_receipt_suggests_foods_for_its_lines(anna: Home) -> None:
    response = await anna.read_receipt(
        kaufland_pdf(
            "Milch 3,5%                        1,19 B",
            "Pfandartikel     2 * 0,25         0,50 B",
            "Gerolst.Medium   2 * 0,79         1,58 A",
        )
    )

    assert response.status_code == 200, response.text
    milk, water = response.json()["items"]
    assert (milk["text"], milk["units"]) == ("MILCH 3,5%", 1)
    assert milk["match"]["type"] == "suggested"
    assert milk["match"]["food_ids"][0] == MILK
    assert (water["text"], water["units"]) == ("GEROLST.MEDIUM", 2)


async def test_a_receipt_tells_protein_products_and_cheeses_apart(anna: Home) -> None:
    response = await anna.read_receipt(
        receipt_pdf(
            "PROTEINPUDD. SCH    0,89 B",
            "YOPRO BLAUBEERE     1,89 B",
            "HUETTENKAESE        1,29 B",
            "GOUDA SCHEIBEN      2,49 B",
        )
    )

    assert [line["match"]["food_ids"][0] for line in response.json()["items"]] == [
        str(built_in_food_id(key))
        for key in ("protein_pudding", "protein_drink", "cottage_cheese", "gouda")
    ]


async def test_a_linked_line_is_known_and_a_new_link_replaces_it(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    pdf = receipt_pdf("H-MILCH MINUS L     3,78 B")

    await anna.send(command("link_receipt_text", text="h-milch  minus l", food_id=CREAM))
    first = (await anna.read_receipt(pdf)).json()["items"]
    await anna.send(command("link_receipt_text", text="H-MILCH MINUS L", food_id=MILK))
    second = (await anna.read_receipt(pdf)).json()["items"]

    assert first[0]["match"] == {"type": "known", "food_id": CREAM, "variant": None}
    assert second[0]["match"] == {"type": "known", "food_id": MILK, "variant": None}
    assert (await ben.read_receipt(pdf)).json()["items"][0]["match"]["type"] == "suggested"


async def test_a_line_marked_as_not_food_is_not_food_until_linked_to_a_food(anna: Home) -> None:
    pdf = receipt_pdf("TRAGETASCHE     0,20 B")

    [result] = await anna.send(command("link_receipt_text", text="Tragetasche", food_id=None))
    first = (await anna.read_receipt(pdf)).json()["items"]
    await anna.send(command("link_receipt_text", text="TRAGETASCHE", food_id=MILK))
    second = (await anna.read_receipt(pdf)).json()["items"]

    assert result["status"] == "applied"
    assert first[0]["match"] == {"type": "not_food"}
    assert second[0]["match"] == {"type": "known", "food_id": MILK, "variant": None}


async def test_a_linked_line_remembers_its_variant(anna: Home) -> None:
    pdf = receipt_pdf("PROTEIN PUDD.SCHOKO     1,49 B", "PROTEIN PUDD.VANILLE     1,49 B")

    await anna.send(
        command("link_receipt_text", text="PROTEIN PUDD.SCHOKO", food_id=PUDDING, variant="Schoko"),
        command(
            "link_receipt_text", text="PROTEIN PUDD.VANILLE", food_id=PUDDING, variant="Vanille"
        ),
    )
    items = (await anna.read_receipt(pdf)).json()["items"]

    assert [item["match"] for item in items] == [
        {"type": "known", "food_id": PUDDING, "variant": "Schoko"},
        {"type": "known", "food_id": PUDDING, "variant": "Vanille"},
    ]


@pytest.mark.parametrize(
    ("content", "detail"),
    [
        (b"Hello", "not_a_pdf"),
        (b"%PDF-1.4 broken", "not_a_pdf"),
        (receipt_pdf().replace(b"(EUR)", b"(USD)"), "unsupported_receipt"),
        (text_pdf(), "scanned_receipt"),
    ],
    ids=["text", "broken", "other-shop", "no-text"],
)
async def test_an_upload_that_is_not_a_receipt_we_read(
    anna: Home, content: bytes, detail: str
) -> None:
    response = await anna.read_receipt(content)

    assert response.status_code == 422
    assert response.json()["detail"] == detail


async def test_linking_a_receipt_line_needs_text_and_a_food(anna: Home) -> None:
    blank = await anna.send(command("link_receipt_text", text="   ", food_id=MILK))
    missing = await anna.send(
        command("link_receipt_text", text="MILCH", food_id="00000000-0000-4000-8000-000000000000")
    )

    assert blank[0]["reason"] == "invalid_entry"
    assert missing[0]["reason"] == "food_not_found"


def damaged(seed: int) -> bytes:
    """A small receipt with a few bytes changed. These seeds make pypdf raise errors that are
    not its own: AttributeError, TypeError and ValueError."""
    rng = random.Random(seed)
    pdf = bytearray(receipt_pdf("MILCH  1,19 B"))
    for _ in range(rng.randint(1, 5)):
        at = rng.randrange(5, len(pdf))
        pdf[at] = rng.randrange(256)
    return bytes(pdf)


@pytest.mark.parametrize("seed", [346, 448, 16046])
async def test_a_damaged_pdf_is_not_a_pdf(anna: Home, seed: int) -> None:
    response = await anna.read_receipt(damaged(seed))

    assert response.status_code == 422
    assert response.json()["detail"] == "not_a_pdf"


@pytest.mark.parametrize(
    "error", [KeyError, IndexError, NotImplementedError, TypeError, AttributeError, ValueError]
)
def test_any_error_while_reading_a_pdf_is_not_a_pdf(
    monkeypatch: pytest.MonkeyPatch, error: type[Exception]
) -> None:
    def broken(_: object) -> None:
        raise error

    monkeypatch.setattr(pdf, "PdfReader", broken)

    with pytest.raises(pdf.NotAPdf):
        pdf.pdf_text(receipt_pdf())


def test_only_the_first_pages_of_a_long_pdf_are_read() -> None:
    """Wolt attaches its terms of use after the receipt."""
    started = time.monotonic()
    text = pdf.pdf_text(text_pdf("A", pages=pdf.MAX_PAGES + 1))

    assert len(text.splitlines()) == pdf.MAX_PAGES
    assert time.monotonic() - started < 5


def test_a_single_line_pdf_page_falls_back_to_layout_extraction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str | None] = []

    class Page:
        def extract_text(self, extraction_mode: str | None = None) -> str:
            calls.append(extraction_mode)
            if extraction_mode == "layout":
                return "LINE 1\nLINE 2"
            return "X" * 250

    class Reader:
        def __init__(self, _: object) -> None:
            self.pages = [Page()]

    monkeypatch.setattr(pdf, "PdfReader", Reader)

    assert pdf.pdf_text(b"%PDF-1.4") == "LINE 1\nLINE 2"
    assert calls == [None, "layout"]


async def test_a_pdf_that_takes_too_long_to_read_is_too_large(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Start the worker under the normal deadline so cold imports do not time out the control.
    assert (await anna.read_receipt(receipt_pdf("MILCH  1,19 B"))).status_code == 200
    monkeypatch.setattr(routes, "READ_SECONDS", 1)
    slow = text_pdf(*["A"] * 400_000, compress=True)

    started = time.monotonic()
    response = await anna.read_receipt(slow)

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"
    assert time.monotonic() - started < 3


async def test_a_receipt_with_more_lines_than_a_shop_prints_is_too_large(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    search = AsyncMock(return_value=[])
    monkeypatch.setattr(routes, "search_foods", search)
    items = [f"A{n:04d}  1,00 B" for n in range(MAX_SEARCH_KEYS + 1)]

    response = await anna.read_receipt(receipt_pdf(*items))
    fits = await anna.read_receipt(receipt_pdf(*items[:MAX_SEARCH_KEYS]))

    assert response.status_code == 413
    assert response.json()["detail"] == "receipt_too_large"
    assert fits.status_code == 200
    assert search.await_count == MAX_SEARCH_KEYS


async def test_an_upload_over_the_limit_is_refused_as_too_large(anna: Home) -> None:
    response = await anna.read_receipt(b"%PDF-" + b"0" * MAX_BYTES)

    assert response.status_code == 413


async def test_a_form_without_a_file_is_a_bad_request(anna: Home) -> None:
    body = b'--b\r\nContent-Disposition: form-data; name="data"\r\n\r\nhello\r\n--b--\r\n'
    response = await anna.client.post(
        f"/api/households/{anna.id}/receipts",
        content=body,
        headers={"content-type": "multipart/form-data; boundary=b"},
    )

    assert response.status_code == 400


async def test_a_long_line_can_be_linked_and_is_known_next_time(anna: Home) -> None:
    pdf = receipt_pdf("M" * 100 + "  1,19 B")

    [line] = (await anna.read_receipt(pdf)).json()["items"]
    [result] = await anna.send(command("link_receipt_text", text=line["text"], food_id=MILK))

    assert result["status"] == "applied"
    assert (await anna.read_receipt(pdf)).json()["items"][0]["match"] == {
        "type": "known",
        "food_id": MILK,
        "variant": None,
    }


async def test_a_text_printed_twice_is_one_row_searched_once(
    anna: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    search = AsyncMock(wraps=routes.search_foods)
    monkeypatch.setattr(routes, "search_foods", search)

    response = await anna.read_receipt(
        receipt_pdf("MILCH  1,19 B", "BROT  2,49 B", "MILCH  1,19 B")
    )

    items = [(item["text"], item["units"]) for item in response.json()["items"]]
    assert items == [("MILCH", 2), ("BROT", 1)]
    assert [call.args[2] for call in search.await_args_list] == ["MILCH", "BROT"]


@pytest.mark.parametrize("text", ["A" * 256001, "A\n" * 4001], ids=["characters", "lines"])
def test_extraction_limits_apply_before_receipt_parsers(text: str) -> None:
    from speis.receipts.stores import ReceiptTooLarge, parse_text

    with pytest.raises(ReceiptTooLarge):
        parse_text(text, PARSERS)


def test_blank_photo_is_unsupported_even_with_one_parser(monkeypatch: pytest.MonkeyPatch) -> None:
    from speis.receipts.pdf import PdfContent

    monkeypatch.setattr(routes, "PHOTO_PARSERS", {"rewe": parse_rewe_photo})
    monkeypatch.setattr(routes, "photo_text", lambda _: " ")
    monkeypatch.setattr(routes, "pdf_content", lambda _: PdfContent(" ", ()))
    with pytest.raises(NotAReceipt):
        routes._photo_job([b""])
    with pytest.raises(routes.ScannedReceipt):
        routes._pdf_job(b"", PARSERS)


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
            return_value=routes.parse_text(
                "REWE\nEUR\n"
                "H-MILCH MINUS L     1,89 B\n"
                "SCHLAGSAHNE         0,99 B\n"
                "SUMME EUR           2,88\n",
                routes.PHOTO_PARSERS,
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
