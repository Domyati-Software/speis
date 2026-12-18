from pathlib import Path

import pytest

from speis.receipts import pdf
from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.rossmann import parse_rossmann
from speis.receipts.stores import PARSERS, PHOTO_PARSERS, parse_receipt

CORPUS = Path(__file__).parent / "receipts" / "corpus"
GENERIC = Path(__file__).parent / "receipts" / "generic"

# The eBon: a count with the price of one, an 8-digit EAN, a `*` on an item in a promotion, and
# the coupons, one without a code, below the subtotal.
EBON = """Du hast mit deinen Coupons 1,49€ gespart!
KdNr: *********0000
--------------------------------------------------------
 3X 4305615574356 ENERBIO HAFERFLOC  €0,99      €2,97 B
         59097969 REXONA MAX.PROT.DE             €3,49*A
    5998749146637 WHISKAS CRUNCH 100             €1,35 B
--------------------------------------------------------
Zwischensumme:                  {subtotal}
--------------------------------------------------------
Deine Coupon-Ersparnis heute:
     9823219350107 10% COUPONAKTION           €0,79
              20% Werbeaktion                 €0,70

Du hast insgesamt €1,49 gespart!
--------------------------------------------------------
Summe:                      {total}
"""


def test_rossmann_reads_counts_promotions_and_short_eans() -> None:
    receipt = parse_receipt(EBON.format(subtotal="€7,81", total="€6,32"), PARSERS)

    assert receipt.store == "rossmann"
    assert receipt.missing is None
    assert receipt.lines == [
        ReceiptLine("ENERBIO HAFERFLOC", "ENERBIO HAFERFLOC", 3, 99),
        ReceiptLine("REXONA MAX.PROT.DE", "REXONA MAX.PROT.DE", 1, 349),
        ReceiptLine("WHISKAS CRUNCH 100", "WHISKAS CRUNCH 100", 1, 135),
    ]


def test_rossmann_reports_the_amount_it_could_not_read() -> None:
    text = EBON.format(subtotal="€9,81", total="€8,32")

    assert parse_rossmann(text).missing == AmountMissing(200)


# A photo of the paper as OCR reads it, without the logo: a dot for the comma, the `€` and the
# count of a row lost, the class B read as 6, the coupon's amount on the line above it and the euro
# sign of the amount saved read as `e`.
PHOTO = """4305615349879 27ER TAFELKERZEN  €5.99 A
4305615574356 ENERBIO HAFERFLOC  €0,99  2,97 6
5998749146637 WHISKAS CRUNCH 100  1.35 6
Zwischensumme:  €10,31
Ihre Coupon-Ersparnis heute:  €1,03
10% COUPONAKTION
Sie haben insgesamt e1,03 gespart!
Summe  €9,28
"""


def test_a_rossmann_photo_reads_without_its_header() -> None:
    receipt = parse_receipt(PHOTO, PHOTO_PARSERS)

    assert receipt.store == "rossmann"
    assert receipt.missing is None
    assert [(line.name, line.units, line.unit_price_cents) for line in receipt.lines] == [
        ("27ER TAFELKERZEN", 1, 599),
        ("ENERBIO HAFERFLOC", 3, 99),
        ("WHISKAS CRUNCH 100", 1, 135),
    ]


def test_a_price_like_end_of_a_name_without_euro_sign_stays_in_the_name() -> None:
    text = "4305615349879 MILCH 1,5  €0,99 B\nZwischensumme: €0,99\nSumme: €0,99"

    assert parse_rossmann(text).lines == [ReceiptLine("MILCH 1,5", "MILCH 1,5", 1, 99)]


@pytest.mark.parametrize(
    "text",
    [
        # The subtotal less the coupons saved is not the total.
        EBON.format(subtotal="€7,81", total="€7,81"),
        # The rows add up to more than the subtotal: OCR misread a price.
        EBON.format(subtotal="€5,81", total="€4,32"),
        EBON.split("Zwischensumme")[0],
        EBON.format(subtotal="€7,81", total="€6,32").split("Summe:")[0],
        # Rows without an EAN before the name are another store's.
        "Milch  1,19 A\nButter  2,29 A\nZwischensumme: €3,48\nSumme: €3,48",
    ],
    ids=["unreconciled", "rows-over-subtotal", "no-subtotal", "no-total", "no-ean"],
)
def test_rossmann_refuses_text_without_its_layout(text: str) -> None:
    with pytest.raises(NotAReceipt):
        parse_rossmann(text)


# Every other receipt in text: the corpus, the generic parser's receipts and its non-receipts.
OTHER_TEXTS = sorted(
    path
    for path in [*CORPUS.glob("*/receipt.txt"), *GENERIC.glob("**/*.txt")]
    if not path.parent.name.startswith("rossmann-")
)


@pytest.mark.parametrize("path", OTHER_TEXTS, ids=lambda path: path.parent.name + "/" + path.name)
def test_other_texts_are_not_rossmann(path: Path) -> None:
    with pytest.raises(NotAReceipt):
        parse_rossmann(path.read_text())


def test_the_spaces_of_a_rossmann_ebon_read_as_spaces(monkeypatch: pytest.MonkeyPatch) -> None:
    class Page:
        def extract_text(self) -> str:
            return "  5998749146637 WHISKAS CRUNCH 100  €1,35 B".replace(" ", "\ufe0f")

    class Reader:
        def __init__(self, _: object) -> None:
            self.pages = [Page()]

    monkeypatch.setattr(pdf, "PdfReader", Reader)

    assert pdf.pdf_text(b"%PDF-1.4") == "  5998749146637 WHISKAS CRUNCH 100  €1,35 B"
