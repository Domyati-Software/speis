"""Every photo in tests/receipts/refused is read in full, and only then refused as no grocery
shopping. The README in tests/receipts says how to add one."""

import json
from pathlib import Path

import pytest

from speis.receipts.generic import parse_document
from speis.receipts.lines import NotGrocery
from speis.receipts.photo import photo_read
from speis.receipts.stores import read_other
from tests.stock_helpers import Home

REFUSED = sorted((Path(__file__).parent / "receipts" / "refused").iterdir())


@pytest.mark.ocr
@pytest.mark.parametrize("receipt", REFUSED, ids=lambda receipt: receipt.name)
def test_a_receipt_that_is_no_grocery_shopping_is_read_then_refused(receipt: Path) -> None:
    expected = json.loads((receipt / "expected.json").read_text())

    read = photo_read([(receipt / "1.jpg").read_bytes()])
    parsed = parse_document(read.text, rows=read.rows, proven_only=True).receipt

    assert [{"text": r.text, "name": r.name, "units": r.units} for r in parsed.lines] == (
        expected["rows"]
    )
    assert parsed.total_cents == expected["total_cents"]
    with pytest.raises(NotGrocery) as refused:
        read_other(read.text, "photo", rows=read.rows)
    assert refused.value.reason == expected["reason"]


@pytest.mark.ocr
async def test_the_photo_route_says_a_restaurant_receipt_is_no_grocery_receipt(anna: Home) -> None:
    photo = next(path for path in REFUSED if path.name == "restaurant-el-jardin") / "1.jpg"

    response = await anna.read_receipt_photo(photo.read_bytes())

    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "not_a_grocery_receipt"
