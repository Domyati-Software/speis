"""Tests for shared receipt gap checks, strict model pipe rows, and chain parser regressions."""

import json

import pytest

from speis.receipts.aldi import parse_aldi
from speis.receipts.edeka import parse_edeka_kassenbon
from speis.receipts.lines import (
    AmountMissing,
    ItemsMissing,
    ParsedReceipt,
    PriceMismatch,
    ReceiptLine,
    UnreadPrices,
)
from speis.receipts.model_read import SCHEMA, Adjustment, answered_receipt, parse_answer
from speis.receipts.shortcut import parse_shortcut_receipt
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt, read_receipt
from speis.receipts.verify import (
    MAX_TOTAL_CENTS,
    checked,
    summed_total,
)


def test_only_a_positive_shortfall_against_a_plausible_total_suggests_a_missing_item() -> None:
    lines = [ReceiptLine("MILCH", "MILCH", 1, 457)]
    assert checked(lines, 557, 457).missing == AmountMissing(100)
    assert checked(lines, 457, 457) == ParsedReceipt(lines, total_cents=457)
    for observed in (457, -1):
        assert checked(lines, 400, observed) == ParsedReceipt(lines, total_cents=400)
        assert checked(lines, 400, observed, photo=True) == ParsedReceipt(
            lines, None, 400, PriceMismatch()
        )
    assert checked([], 557, 0).missing is None
    for total in (None, MAX_TOTAL_CENTS + 1, -100):
        assert checked(lines, total, 457) == ParsedReceipt(lines)


def test_model_schema_pipe_rows_keep_embedded_pipes_and_reject_bad_tokens() -> None:
    assert list(SCHEMA["properties"]) == ["r", "s", "t", "l", "a"]
    payload = json.dumps(
        {
            "r": True,
            "s": "rewe",
            "t": 457,
            "l": [
                "Vollmilch 1L|2|109",
                "Butter 250g|1|239",
            ],
            "a": [
                "deposit|Pfand|25",
                "deposit_return|Leergut|-25",
            ],
        }
    )
    answer = parse_answer(payload)
    assert answer.total_cents == 457
    assert answer.adjustments == [
        Adjustment("deposit", "Pfand", 25),
        Adjustment("deposit_return", "Leergut", -25),
    ]
    assert answered_receipt(answer).missing is None

    short_payload = json.dumps(
        {"r": True, "s": "other", "t": 557, "l": ["Vollmilch 1L|2|109", "Butter 250g|1|239"]}
    )
    short = answered_receipt(parse_answer(short_payload))
    assert (short.missing, short.total_cents) == (AmountMissing(100), 557)

    pipe_name = parse_answer(
        json.dumps({"r": True, "s": "other", "t": 298, "l": ["Bio | 12|2|149"], "a": []})
    )
    assert [(line.name, line.units, line.unit_price_cents) for line in pipe_name.lines] == [
        ("Bio | 12", 2, 149)
    ]
    assert answered_receipt(pipe_name).missing is None

    unicode_units = parse_answer(
        json.dumps({"r": True, "s": "other", "t": 200, "l": ["Milch|²|149"], "a": []})
    )
    assert unicode_units.lines[0].units == 1
    assert unicode_units.lines[0].unit_price_cents == 149

    bad_price = parse_answer(
        json.dumps({"r": True, "s": "other", "t": 300, "l": ["Milch|1|1e2"], "a": []})
    )
    assert bad_price.lines[0].unit_price_cents is None
    assert answered_receipt(bad_price).missing is None


def test_ambiguous_prices_do_not_imply_a_missing_item() -> None:
    text = "EDEKA\n*** KASSENBON ***\nVollmilch\nBauernbrot\n1,00\n2,00\n0,20\nZWISCHENSUMME 4,00"
    parsed = parse_edeka_kassenbon(text)
    assert [line.name for line in parsed.lines] == ["VOLLMILCH", "BAUERNBROT"]
    assert parsed.missing is None
    assert parsed.price_note == UnreadPrices(2)

    aldi = parse_aldi("ALDI\n123456 Vollmilch 1,09 A\n234567 Butter 2,29 A\nSUMME 3,38")
    assert aldi.missing is None


@pytest.mark.parametrize(
    ("text", "missing", "note", "total"),
    [
        pytest.param(
            "Lidl\nMilch  1,19 A\nPfand  0,25 A\nRabatt Milch  -0,20\nzu zahlen  2,24",
            None,
            PriceMismatch(100),
            224,
            id="deposit and discount",
        ),
        pytest.param(
            "BILLA\nMilch C 1.19\nBrot B 2.98\nZwischensumme EUR 5.17\n"
            "Rabattpickerl -0.80\nSumme EUR 4.37",
            None,
            PriceMismatch(100),
            437,
            id="discount under the subtotal",
        ),
        pytest.param(
            "4305615574356 PROKUDENT  €1,99 A\nZwischensumme  €4,99\n"
            "Du hast insgesamt €0,50 gespart!\nSumme  €4,49",
            None,
            PriceMismatch(300),
            449,
            id="coupon under the subtotal",
        ),
        pytest.param(
            "ALDI\n123456 Vollmilch  1,09 A\nS u m m e  3.38\n2 Artikel",
            ItemsMissing(1),
            None,
            338,
            id="count of items",
        ),
        pytest.param(
            "ALDI\n123456 Vollmilch  1,09 A\n2 Artikel", ItemsMissing(1), None, None, id="no total"
        ),
        pytest.param(
            "EDEKA\n*** KASSENBON ***\nMilch  1,00\nBrot  2,00\nZWISCHENSUMME  4,00\n"
            "PFANDRUECK.  0,50\nZU ZAHLEN  3,50",
            None,
            PriceMismatch(100),
            350,
            id="deposit return after subtotal",
        ),
        pytest.param(
            "Milch  1,15 A\nBrot  2,00 A\nSumme  3,15 €", None, None, 315, id="store without rules"
        ),
    ],
)
def test_the_total_is_the_one_printed(
    text: str, missing: ItemsMissing | None, note: PriceMismatch | None, total: int | None
) -> None:
    receipt = parse_receipt(text, PHOTO_PARSERS)

    assert (receipt.missing, receipt.price_note, receipt.total_cents) == (missing, note, total)


@pytest.mark.parametrize(
    ("totals", "total"), [([300, 200], 500), ([300, None], None), ([MAX_TOTAL_CENTS, 1], None)]
)
def test_invoices_in_one_document_share_a_total_only_when_each_has_one(
    totals: list[int | None], total: int | None
) -> None:
    assert summed_total(ParsedReceipt([], total_cents=each) for each in totals) == total


def test_shortcut_dict_and_compact_missing_amount_parity() -> None:
    short_dict = json.dumps(
        {"store": "rewe", "lines": [{"name": "Milch", "amount": 1}], "total": 3}
    ).encode()
    short_compact = json.dumps(
        {"r": True, "s": "rewe", "l": ["Milch|1|100"], "t": 300, "a": []}
    ).encode()
    assert parse_shortcut_receipt(short_dict).missing == AmountMissing(200)
    assert parse_shortcut_receipt(short_compact).missing == AmountMissing(200)
    assert parse_shortcut_receipt(short_dict).total_cents == 300
    assert parse_shortcut_receipt(short_compact).total_cents == 300

    pfand_dict = json.dumps(
        {
            "store": "rewe",
            "lines": [{"name": "Milch", "amount": 1}, {"name": "Pfand", "amount": 0.25}],
            "total": 1.25,
        }
    ).encode()
    pfand_compact = json.dumps(
        {"r": True, "s": "rewe", "l": ["Milch|1|100", "Pfand|1|25"], "t": 125, "a": []}
    ).encode()
    assert parse_shortcut_receipt(pfand_dict).missing is None
    assert parse_shortcut_receipt(pfand_compact).missing is None

    unpriced_dict = json.dumps(
        {"store": "rewe", "lines": [{"name": "Milch", "amount": 1}, {"name": "Brot"}], "total": 3}
    ).encode()
    unpriced_compact = json.dumps(
        {"r": True, "s": "rewe", "l": ["Milch|1|100", "Brot|1|null"], "t": 300, "a": []}
    ).encode()
    assert parse_shortcut_receipt(unpriced_dict).missing is None
    assert parse_shortcut_receipt(unpriced_compact).missing is None


def test_repeated_lines_sum_the_printed_amounts_and_keep_an_unread_sum_unknown() -> None:
    text = "REWE\nEUR\nMILCH  0,99 B\n3 Stk x  0,33\nMILCH  1,01 B\nSUMME  EUR  2,00"
    receipt = parse_receipt(text, PHOTO_PARSERS)
    assert receipt.missing is None and receipt.price_note is None
    [line] = receipt.lines
    assert (line.units, line.amount_cents) == (4, 200)
    incomplete = parse_receipt(text.replace("MILCH  1,01 B", "MILCH"), PHOTO_PARSERS)
    assert incomplete.price_note == UnreadPrices(1)
    assert incomplete.lines[0].amount_cents is None


def test_a_shortcut_preserves_an_indivisible_line_amount() -> None:
    parsed = parse_shortcut_receipt(
        json.dumps(
            {
                "store": "aldi",
                "total": 1.00,
                "lines": [{"name": "Milch", "units": 3, "amount": 1.00}],
            }
        ).encode()
    )
    assert parsed.price_note is None
    assert parsed.missing is None
    assert parsed.lines[0].amount_cents == 100
    assert parsed.lines[0].unit_price_cents == 33


@pytest.mark.parametrize("short", [1, 10, 60, 200])
def test_one_digit_can_explain_a_gap_on_a_photo_but_a_pdf_is_exact(short: int) -> None:
    total = 100 + short
    text = f"REWE Markt GmbH\nEUR\nMILCH  1,00 B\nSUMME EUR {total // 100},{total % 100:02d}"
    photo = read_receipt(text, "photo")
    assert photo.missing is None and photo.price_note == PriceMismatch(short)
    assert photo.total_cents == total
    pdf = read_receipt(text, "pdf")
    assert pdf.missing == AmountMissing(short) and pdf.price_note is None


@pytest.mark.parametrize(
    ("total", "note", "price"),
    [("3,28", UnreadPrices(1), 199), ("1,59", PriceMismatch(), None)],
)
def test_an_unread_price_keeps_the_others_unless_they_exceed_the_total(
    total: str, note: UnreadPrices | PriceMismatch, price: int | None
) -> None:
    receipt = read_receipt(f"REWE\nEUR\nMILCH  1,99 B\nBROT\nSUMME EUR {total}", "photo")
    assert receipt.price_note == note
    assert [receipt.stock_price(line) for line in receipt.lines] == [price, None]


def test_a_carry_or_a_second_changed_digit_cannot_be_a_single_digit_read_wrong() -> None:
    lines = [ReceiptLine("MILCH", "MILCH", 1, 189)]
    for short in (20, 91):
        assert checked(lines, 189 + short, 189, photo=True).missing == AmountMissing(short)


@pytest.mark.parametrize("price", ["0", "null", "50"])
def test_a_free_unread_or_discounted_line_never_hides_other_text_prices(price: str) -> None:
    raw = json.dumps({"r": True, "s": "rewe", "l": ["Milch|1|199", f"Brot|1|{price}"], "t": 199})
    for receipt in (answered_receipt(parse_answer(raw)), parse_shortcut_receipt(raw.encode())):
        assert receipt.price_note is receipt.missing is None
        assert receipt.stock_price(receipt.lines[0]) == 199
        assert receipt.lines[1].amount_cents == (None if price == "null" else int(price))


@pytest.mark.parametrize("store", ["REWE", "NAHKAUF"])
def test_a_discount_missing_from_an_ebon_keeps_the_printed_prices(store: str) -> None:
    receipt = read_receipt(f"{store}\nEUR\nMILCH  1,99 B\nSUMME EUR 1,79", "pdf")
    assert receipt.price_note is receipt.missing is None
    assert receipt.stock_price(receipt.lines[0]) == 199


@pytest.mark.parametrize(
    "text",
    [
        "REWE\nEUR\nMILCH  2,58 B\n2510 Stk x 1,29\nSUMME EUR 2,58",
        "NAHKAUF\nEUR\nMILCH  2,58 B\n7 Stk x 1,29\nSUMME EUR 2,58",
        "Kaufland\nPreis EUR\nMILCH\n2510 * 1,29  2,58 B\nSumme 2,58",
        "ALDI\n2510 x 1,29\nMILCH  2,58 C\nSumme 2,58",
        "EDEKA\nEUR\nMILCH  1,20 € x 2  2,58 A\nPosten: 2\nSUMME € 2,58",
    ],
)
def test_a_photo_uses_the_printed_arithmetic_to_recover_the_count(text: str) -> None:
    receipt = read_receipt(text, "photo")
    [line] = receipt.lines
    assert (line.units, line.unit_price_cents, line.amount_cents) == (2, 129, 258)
    assert receipt.price_note is receipt.missing is None


@pytest.mark.parametrize(
    ("count", "price", "amount", "units"),
    [
        ("4", "1,29", "", 4),
        ("2510", "1,29", "", 1),
        ("5", "0,35", "1,05 A", 3),
        ("12", "1,20", "15,48 A", 12),
        ("258", "1,20", "2,58 A", 1),
        ("2", "1,29", "2,53 A", 2),
        ("3", "0,89", "2,57 A", 3),
        ("7", "1,29", "2,53 A", 1),
    ],
)
def test_a_photo_retains_a_plausible_count_when_one_price_is_lost_or_wrong(
    count: str, price: str, amount: str, units: int
) -> None:
    text = f"EUR\nTESTBROT  {price} € x {count}  {amount}\nPosten: 1\nSUMME € 2,58"
    [line] = read_receipt(text, "photo").lines
    assert line.units == units
