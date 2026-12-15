import pytest

from speis.receipts.flink import parse_flink
from speis.receipts.lines import AmountMissing, NotAReceipt, ReceiptLine
from speis.receipts.stores import PARSERS, UPLOAD_PARSERS, Parsers, parse_receipt


def invoice(rows: str, total: str) -> str:
    """A Flink invoice as pypdf reads it, without the customer."""
    return f"""Flink SE - Brunnenstraße 19-21 - 10119 Berlin
Rechnung bereits beglichen.
Pos Bezeichnung Steuersatz Menge Betrag
(Netto)
Betrag
{rows}
Nettogesamt 0,00 €
Rechnungsbetrag {total} €
Zahlungsempfänger Flink SE
"""


def test_counts_wrapped_names_deposit_and_fees() -> None:
    text = invoice(
        """1 Gurke 1 Stk. (Spanien) 7,0% 1 0,89 € 0,95 €
2 Herta Saftschinken
schonend gegart 100g
7,0% 2 5,02 € 5,38 €
3 Mineralwasser
6 x 1,5l
19,0% 1 2,51 € 2,99 €
4 zzgl. Pfand 19,0% 1 1,26 € 1,50 €
5 Liefergebühr - 7.0% 7,0% 3,25 € 3,48 €""",
        "14,30",
    )

    parsed = parse_flink(text)

    assert parsed.lines == [
        ReceiptLine("GURKE 1 STK. (SPANIEN)", "Gurke 1 Stk. (Spanien)", 1, 95),
        ReceiptLine(
            "HERTA SAFTSCHINKEN SCHONEND GEGART 100G",
            "Herta Saftschinken schonend gegart 100g",
            2,
            269,
        ),
        ReceiptLine("MINERALWASSER 6 X 1,5L", "Mineralwasser 6 x 1,5l", 1, 299),
    ]
    assert parsed.missing is None


def test_a_name_wrapped_onto_the_next_page_leaves_out_the_page_break() -> None:
    """Between the pages Flink prints its footer and the next page's head, with the customer's
    address, then the item header again."""
    page_break = """Seite 1/2
Zahlungsempfänger Flink SE
Flink SE - Brunnenstraße 19-21 - 10119 Berlin
Anna Muster Kontrollstellen-Nr. DE-ÖKO-037
12345 Musterstadt Steuer-Nr. 30/050/76124
Pos Bezeichnung Steuersatz Menge Betrag
(Netto)
Betrag"""
    text = invoice(
        f"""1 Gurke 7,0% 1 0,89 € 0,95 €
2 Herta Saftschinken
{page_break}
schonend gegart 100g
7,0% 1 2,51 € 2,69 €""",
        "3,64",
    )

    assert [line.name for line in parse_flink(text).lines] == [
        "Gurke",
        "Herta Saftschinken schonend gegart 100g",
    ]


def test_a_discount_is_not_bought() -> None:
    text = invoice(
        """1 Gurke 7,0% 1 0,89 € 0,95 €
2 Gutschein 7,0% -0,89 € -0,95 €""",
        "0,00",
    )

    assert [line.name for line in parse_flink(text).lines] == ["Gurke"]


def test_an_amount_the_rows_do_not_reach_is_missing() -> None:
    parsed = parse_flink(invoice("1 Gurke 7,0% 1 0,89 € 0,95 €", "2,95"))

    assert parsed.missing == AmountMissing(200)


@pytest.mark.parametrize("parsers", [PARSERS, UPLOAD_PARSERS])
def test_an_uploaded_or_mailed_invoice_reads_as_flink(parsers: Parsers) -> None:
    text = invoice("1 Gurke 7,0% 1 0,89 € 0,95 €", "0,95")

    assert parse_receipt(text, parsers).store == "flink"


def test_the_same_layout_from_another_seller_is_not_flink() -> None:
    text = invoice("1 Gurke 7,0% 1 0,89 € 0,95 €", "0,95").replace("Flink SE", "Muster GmbH")

    with pytest.raises(NotAReceipt):
        parse_flink(text)
