"""Tests for shared receipt gap checks, strict model pipe rows, and chain parser regressions."""

import json

from speis.receipts.aldi import parse_aldi
from speis.receipts.edeka import parse_edeka_kassenbon
from speis.receipts.lines import AmountMissing, ItemsMissing
from speis.receipts.model_read import SCHEMA, Adjustment, answered_receipt, parse_answer
from speis.receipts.shortcut import parse_shortcut_receipt
from speis.receipts.verify import amount_missing, items_missing


def test_amount_and_items_missing_helpers() -> None:
    assert amount_missing(557, 457) == AmountMissing(100)
    assert amount_missing(457, 457) is None
    assert amount_missing(400, 457) is None
    assert amount_missing(None, 457) is None
    assert amount_missing(557, 0, has_priced_line=False) is None

    assert items_missing(3, 1) == ItemsMissing(2)
    assert items_missing(2, 2) is None
    assert items_missing(1, 2) is None
    assert items_missing(None, 2) is None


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
    assert answered_receipt(parse_answer(short_payload)).missing == AmountMissing(100)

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


def test_edeka_detached_prices_preserve_shortfall_and_aldi_omits_missing_count() -> None:
    text = "EDEKA\n*** KASSENBON ***\nVollmilch\nBauernbrot\n1,00\n2,00\n0,20\nZWISCHENSUMME 4,00"
    parsed = parse_edeka_kassenbon(text)
    assert [line.name for line in parsed.lines] == ["VOLLMILCH", "BAUERNBROT"]
    assert parsed.missing == AmountMissing(80)

    aldi = parse_aldi("ALDI\n123456 Vollmilch 1,09 A\n234567 Butter 2,29 A\nSUMME 3,38")
    assert aldi.missing is None


def test_shortcut_dict_and_compact_missing_amount_parity() -> None:
    short_dict = json.dumps(
        {"store": "rewe", "lines": [{"name": "Milch", "amount": 1}], "total": 3}
    ).encode()
    short_compact = json.dumps(
        {"r": True, "s": "rewe", "l": ["Milch|1|100"], "t": 300, "a": []}
    ).encode()
    assert parse_shortcut_receipt(short_dict).missing == AmountMissing(200)
    assert parse_shortcut_receipt(short_compact).missing == AmountMissing(200)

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
