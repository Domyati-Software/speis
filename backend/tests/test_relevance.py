"""Tests for Layer 2 grocery relevance, universal gates (ZUGFeRD/Shopware), and model veto."""

from io import BytesIO
from unittest.mock import patch
from uuid import uuid4

import pytest
from litestar.exceptions import ClientException
from pypdf import PdfReader, PdfWriter

from speis.receipts import collect, routes, stores
from speis.receipts.collect import OCR, ModelRead, OcrRead, answer
from speis.receipts.generic import parse_document
from speis.receipts.lines import NotGrocery, ParsedDocument, ParsedReceipt, ReceiptLine
from speis.receipts.relevance import grocery_relevance
from speis.receipts.stores import OTHER, ReceiptTooLarge, StoreReceipt, read_receipt
from tests.stock_helpers import receipt_pdf


def _zugferd_xml(seller: str, *items: tuple[str, str, str]) -> bytes:
    ns = (
        'xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" '
        'xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"'
    )
    lines = "".join(
        f"<ram:IncludedSupplyChainTradeLineItem>"
        f"<ram:SpecifiedTradeProduct><ram:Name>{name}</ram:Name></ram:SpecifiedTradeProduct>"
        f"<ram:SpecifiedLineTradeDelivery>"
        f'<ram:BilledQuantity unitCode="C62">{qty}</ram:BilledQuantity>'
        f"</ram:SpecifiedLineTradeDelivery>"
        f"<ram:SpecifiedLineTradeSettlement>"
        f"<ram:ApplicableTradeTax><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>"
        f"<ram:SpecifiedTradeSettlementLineMonetarySummation>"
        f"<ram:LineTotalAmount>{total}</ram:LineTotalAmount>"
        f"</ram:SpecifiedTradeSettlementLineMonetarySummation>"
        f"</ram:SpecifiedLineTradeSettlement>"
        f"</ram:IncludedSupplyChainTradeLineItem>"
        for name, qty, total in items
    )
    return (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f"<rsm:CrossIndustryInvoice {ns}>"
        f"<rsm:SupplyChainTradeTransaction>"
        f"{lines}"
        f"<ram:ApplicableHeaderTradeAgreement>"
        f"<ram:SellerTradeParty><ram:Name>{seller}</ram:Name></ram:SellerTradeParty>"
        f"</ram:ApplicableHeaderTradeAgreement>"
        f"<ram:ApplicableHeaderTradeSettlement>"
        f"<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>"
        f"</ram:ApplicableHeaderTradeSettlement>"
        f"</rsm:SupplyChainTradeTransaction>"
        f"</rsm:CrossIndustryInvoice>"
    ).encode()


def _pdf_with_xml(base_pdf: bytes | None, xml: bytes) -> bytes:
    writer = PdfWriter()
    if base_pdf is None:
        writer.add_blank_page(width=300, height=400)
    else:
        for page in PdfReader(BytesIO(base_pdf)).pages:
            writer.add_page(page)
    writer.add_attachment("factur-x.xml", xml)
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def test_venue_header_vs_product_line_name() -> None:
    restaurant = (
        "Restaurant Bierstube\nEUR\nBier  3,50 A\nSchweinebraten  14,90 A\nSUMME EUR  18,40\n"
    )
    with pytest.raises(NotGrocery) as err:
        read_receipt(restaurant, "photo")
    assert err.value.reason == "served_food"

    frozen = "Frischemarkt\nEUR\nBISTRO BAGUETTE  2,49 B\nVollmilch 1L  1,09 B\nSUMME EUR  3,58\n"
    doc2 = parse_document(frozen, proven_only=True)
    for ch in ("pdf", "photo", "email"):
        assert grocery_relevance(doc2, frozen, channel=ch).keep


def test_service_markers_below_invoice_total_are_rejected() -> None:
    served_invoice = (
        "Artikel Menge Einzelpreis Gesamt\n"
        "Pizza Margherita 1 11,50 € 11,50 €\n"
        "Wasser 0,5l 1 3,00 € 3,00 €\n"
        "Gesamtpreis 14,50 €\n"
        "Tisch 5\n"
        "Trinkgeld 2,00 €\n"
    )
    with pytest.raises(NotGrocery) as err:
        read_receipt(served_invoice, "pdf")
    assert err.value.reason == "served_food"


def test_headerless_non_grocery_photo_with_summe_eur_cannot_bypass_gate() -> None:
    electronics = "EUR\nRouter AX3000  109,00 A\nUSB Adapter  19,00 A\nSUMME EUR  128,00\n"
    with pytest.raises(NotGrocery):
        read_receipt(electronics, "photo")


@pytest.mark.parametrize(
    "text",
    [
        (
            "Cafe Sonnenschein\nEUR\nEspresso  2,80 A\n"
            "Latte Art Workshop  29,00 A\nGutschein Karte  15,00 A\nSUMME EUR  46,80\n"
        ),
        (
            "Kino Zentrum\nEUR\nKinoticket Parkett  12,50 B\n"
            "Kinoticket Parkett  12,50 B\nPopcorn groß  6,50 A\nSUMME EUR  31,50\n"
        ),
        (
            "Buchhandlung Lesen\nEUR\nRoman Taschenbuch  12,00 B\n"
            "Sachbuch Geschichte  24,00 B\nReiseführer Rom  18,00 B\n"
            "Kaffee  3,00 A\nSUMME EUR  57,00\n"
        ),
        (
            "Parfümerie Duft\nEUR\nEau de Parfum 50ml  65,00 A\n"
            "Geschenkset Prestige  49,00 A\nKosmetiktasche  24,00 A\n"
            "Shampoo  4,95 A\nDuschgel  3,95 A\nSUMME EUR  146,90\n"
        ),
        (
            "Artikel Menge Einzelpreis Gesamt\n"
            "Handyhülle Silikon 1 14,99 € 14,99 €\n"
            "Panzerglas Folie 1 9,99 € 9,99 €\n"
            "USB-C Kabel 2m 1 12,99 € 12,99 €\n"
            "Schokolade 100g 1 1,99 € 1,99 €\n"
            "Gesamtsumme 39,96 €\n"
        ),
    ],
    ids=["cafe", "cinema", "bookshop", "perfumery-2-of-5", "phone-case-order"],
)
def test_mail_majority_rule_refuses_mixed_non_grocery_mails(text: str) -> None:
    doc = parse_document(text, proven_only=True)
    assert not grocery_relevance(doc, text, channel="email").keep


def test_structural_rejected_on_pdf_and_email_and_tariffs_unknown() -> None:
    structural = ParsedDocument(
        ParsedReceipt([ReceiptLine("MILCH", "Milch", 1), ReceiptLine("BROT", "Brot", 1)]),
        "structural",
    )
    assert not grocery_relevance(structural, "Milch\nBrot", channel="pdf").keep
    assert not grocery_relevance(structural, "Milch\nBrot", channel="email").keep
    assert grocery_relevance(structural, "Milch\nBrot", channel="photo").keep

    tariff = "Stadtwerke\nGrundpreis  14,90 €\nArbeitspreis  68,40 €\nSumme  83,30 €\n"
    doc = parse_document(tariff, proven_only=True)
    for ch in ("pdf", "photo", "email"):
        assert not grocery_relevance(doc, tariff, channel=ch).keep


async def test_zugferd_b2b_invoice_from_other_seller_is_gated() -> None:
    b2b = _pdf_with_xml(None, _zugferd_xml("Acme Consulting GmbH", ("Beratung Q4", "1", "500.00")))
    with pytest.raises(ClientException) as err:
        await routes.read_pdf_receipt(b2b, uuid4(), None, kind="pdf")
    assert err.value.status_code == 422
    assert err.value.detail == "not_a_grocery_receipt"

    groceries = _pdf_with_xml(
        receipt_pdf("MILCH 1,00"),
        _zugferd_xml("Bio Hofladen GmbH", ("Bio Vollmilch 1L", "2", "3.00")),
    )
    receipt, _ = await routes.read_pdf_receipt(groceries, uuid4(), None, kind="pdf")
    assert receipt.store == OTHER
    assert [line.name for line in receipt.lines] == ["Bio Vollmilch 1L"]


def test_model_not_a_receipt_vetoes_local_other_but_not_known_store() -> None:
    veto = [ModelRead("model-a", 1.0, receipt=None, error="not_a_receipt")]
    other_local = OcrRead(
        "text", StoreReceipt([ReceiptLine("MILCH", "Milch", 1)], store=OTHER), None
    )
    rewe_local = OcrRead(
        "text", StoreReceipt([ReceiptLine("MILCH", "Milch", 1)], store="rewe"), None
    )
    assert answer(["model-a", OCR], veto, other_local) is None
    chosen = answer(["model-a", OCR], veto, rewe_local)
    assert chosen is not None and chosen[0] == OCR


def test_rejected_model_mail_read_does_not_cancel_another_models_veto() -> None:
    mixed = StoreReceipt(
        [
            ReceiptLine("A", "Roman Taschenbuch", 1),
            ReceiptLine("B", "Sachbuch Geschichte", 1),
            ReceiptLine("C", "Reiseführer Rom", 1),
            ReceiptLine("D", "Kaffee", 1),
        ],
        store=OTHER,
    )
    other_local = OcrRead(
        "text", StoreReceipt([ReceiptLine("MILCH", "Milch", 1)], store=OTHER), None
    )
    reads = [
        ModelRead("model-a", 1.0, receipt=None, error="not_a_receipt"),
        ModelRead("model-b", 1.0, receipt=mixed),
    ]
    assert answer(["model-a", "model-b", OCR], reads, other_local, channel="email") is None


def test_model_only_mail_other_read_must_pass_mail_gate() -> None:
    mixed = StoreReceipt(
        [
            ReceiptLine("A", "Roman Taschenbuch", 1),
            ReceiptLine("B", "Sachbuch Geschichte", 1),
            ReceiptLine("C", "Reiseführer Rom", 1),
            ReceiptLine("D", "Kaffee", 1),
        ],
        store=OTHER,
    )
    reads = [ModelRead("model-a", 1.0, receipt=mixed)]
    ocr = OcrRead("", None, "unsupported_receipt")
    assert collect.answer(["model-a", OCR], reads, ocr, channel="email") is None
    assert collect.answer(["model-a", OCR], reads, ocr, channel="pdf") is not None


def test_layer_2_raises_not_grocery_for_unknown_upload() -> None:
    text = "Elektro\nEUR\nRouter AX3000  109,00 A\nAdapter USB  19,00 A\nzu zahlen  128,00\n"
    with pytest.raises(NotGrocery) as err:
        read_receipt(text, "pdf")
    assert err.value.reason == "no_catalog_evidence:2"


def test_oversized_unknown_document_hits_budget_before_layer_2() -> None:
    rows = "\n".join(f"Artikel{i:04d}  1,00 A" for i in range(1000))
    text = f"Markt\nEUR\n{rows}\nzu zahlen  1000,00\n"
    with (
        patch.object(stores, "grocery_relevance", side_effect=AssertionError("gate called")),
        pytest.raises(ReceiptTooLarge),
    ):
        stores.read_text(text, "pdf")
