from datetime import UTC, datetime
from uuid import uuid4

import msgspec
import pytest

from speis.receipts.lines import NotAReceipt
from speis.receipts.model_read import SCHEMA, Answer, AnswerLine, answered_receipt
from speis.receipts.stores import OTHER, PARSERS, PHOTO_PARSERS, parse_receipt
from speis.stock.apply import Add
from speis.stock.commands import LinkReceiptText


@pytest.mark.parametrize(
    ("price", "expected"), [(-1, None), (0, None), (1, 1), (100000, 100000), (100001, None)]
)
def test_model_rows_can_be_added_and_linked(price: int, expected: int | None) -> None:
    name = "Milch" * 17
    (line,) = answered_receipt(Answer("rewe", [AnswerLine(name, 1, price)])).lines
    assert line.name == name[:80]
    assert line.unit_price_cents == expected
    command = dict(id=uuid4(), occurred_at=datetime.now(UTC), food_id=uuid4())
    msgspec.convert(dict(**command, text=line.text, name=line.name), LinkReceiptText)
    msgspec.convert(
        dict(
            **command,
            units=line.units,
            unit_price_cents=line.unit_price_cents,
            location_id=uuid4(),
            expires_on=None,
            date_kind="best_before",
        ),
        Add,
    )


@pytest.mark.parametrize(
    ("store", "label", "text"),
    [
        ("aldi", "123456 MILCH", "ALDI SÜD\n123456 MILCH  1,00 A\n123456 MILCH  1,00 A\nSumme"),
        ("aldi", "5001 Eier", "ALDI SÜD\n5001 Eier  1,19 A\n5001 Eier  1,19 A\nSumme"),
        ("aldi", "BANANEN LOSE", "ALDI\n" + "BANANEN LOSE  C\nkg  EURO/kg  EURO\n" * 2 + "Summe"),
        ("hofer", "200021 Kefir", "HOFER KG\n" + "200021 Kefir  1,29 A\n" * 2 + "HOFER PREIS"),
        (
            "edeka",
            "Beleg Wurst/Schinken BED / PREPACK",
            "EUR\n" + "Beleg Wurst/Schinken BED / PREPACK  1,00 A\n" * 2 + "Posten: 2\nSumme 2,00",
        ),
        ("billa", "IC CV Milch", "BILLA\nIC CV Milch A 1,00\nIC CV Milch A 1,00\nSumme EUR 2,00"),
    ],
)
def test_model_uses_the_same_links_and_grouping_as_ocr(store: str, label: str, text: str) -> None:
    parsed = parse_receipt(text, PHOTO_PARSERS)
    model = answered_receipt(Answer(store, [AnswerLine(label, 1, 100)] * 2))
    assert parsed.store == store
    assert [(line.text, line.units) for line in model.lines] == [
        (line.text, line.units) for line in parsed.lines
    ]
    assert model.lines[0].name == parsed.lines[0].name


def test_a_model_that_sees_no_receipt_is_refused_like_the_rules_refuse_it() -> None:
    answer = Answer("other", [AnswerLine("Produkt A", 15, 1000)], is_receipt=False)
    with pytest.raises(NotAReceipt):
        answered_receipt(answer)


def test_a_model_names_every_store_with_rules_and_the_big_ones_without() -> None:
    stores = set(SCHEMA["properties"]["store"]["enum"])
    assert set(PARSERS) | set(PHOTO_PARSERS) <= stores
    assert {"netto", "penny", "norma", "dm", "rossmann"} <= stores
    assert all(store == store.lower() for store in stores)
    assert next(iter(SCHEMA["properties"])) == "is_receipt"


@pytest.mark.parametrize(("store", "expected"), [("penny", "penny"), ("kaufland", "kaufland")])
def test_a_store_keeps_its_key_without_photo_rules(store: str, expected: str) -> None:
    receipt = answered_receipt(Answer(store, [AnswerLine("Milch", 1, 100)]))
    assert receipt.store == expected
    assert answered_receipt(Answer("corner shop", [])).store == OTHER
