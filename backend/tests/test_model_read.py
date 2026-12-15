from datetime import UTC, datetime
from uuid import uuid4

import msgspec
import pytest

from speis.receipts.model_read import Answer, AnswerLine, answered_receipt
from speis.receipts.stores import PHOTO_PARSERS, parse_receipt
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
