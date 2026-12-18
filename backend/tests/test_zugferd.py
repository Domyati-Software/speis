"""Tests for embedded ZUGFeRD / Factur-X XML receipt parsing and PDF fallback behavior."""

from io import BytesIO
from uuid import uuid4
from xml.sax.saxutils import escape

import pytest
from litestar.exceptions import ClientException
from pypdf import PdfReader, PdfWriter

from speis.receipts import pdf, routes
from speis.receipts.collect import Collector
from speis.receipts.lines import MAX_SEARCH_KEYS, ReceiptLine
from speis.receipts.model_read import ModelAnswer
from speis.receipts.stores import OTHER, UPLOAD_PARSERS, StoreReceipt
from speis.receipts.zugferd import parse_zugferd, parse_zugferd_attachments
from tests.stock_helpers import receipt_pdf

_CII_NS = (
    'xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" '
    'xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"'
)


def _line_2x(
    name: str,
    *,
    qty: str | None = "1",
    unit_code: str = "C62",
    net_price: str | None = None,
    gross_price: str | None = None,
    basis_qty: str | None = None,
    line_total: str | None = None,
    vat: str | None = "7",
) -> str:
    agreement_parts: list[str] = []
    basis_xml = f"<ram:BasisQuantity>{basis_qty}</ram:BasisQuantity>" if basis_qty else ""
    if net_price is not None:
        agreement_parts.append(
            f"<ram:NetPriceProductTradePrice>"
            f"<ram:ChargeAmount>{net_price}</ram:ChargeAmount>{basis_xml}"
            f"</ram:NetPriceProductTradePrice>"
        )
    if gross_price is not None:
        agreement_parts.append(
            f"<ram:GrossPriceProductTradePrice>"
            f"<ram:ChargeAmount>{gross_price}</ram:ChargeAmount>{basis_xml}"
            f"</ram:GrossPriceProductTradePrice>"
        )
    agreement_xml = (
        f"<ram:SpecifiedLineTradeAgreement>{''.join(agreement_parts)}</ram:SpecifiedLineTradeAgreement>"
        if agreement_parts
        else ""
    )

    delivery_xml = (
        f"<ram:SpecifiedLineTradeDelivery>"
        f'<ram:BilledQuantity unitCode="{unit_code}">{qty}</ram:BilledQuantity>'
        f"</ram:SpecifiedLineTradeDelivery>"
        if qty is not None
        else "<ram:SpecifiedLineTradeDelivery/>"
    )

    settlement_parts: list[str] = []
    if vat is not None:
        settlement_parts.append(
            f"<ram:ApplicableTradeTax>"
            f"<ram:RateApplicablePercent>{vat}</ram:RateApplicablePercent>"
            f"</ram:ApplicableTradeTax>"
        )
    if line_total is not None:
        settlement_parts.append(
            f"<ram:SpecifiedTradeSettlementLineMonetarySummation>"
            f"<ram:LineTotalAmount>{line_total}</ram:LineTotalAmount>"
            f"</ram:SpecifiedTradeSettlementLineMonetarySummation>"
        )
    settlement_body = "".join(settlement_parts)
    settlement_xml = (
        f"<ram:SpecifiedLineTradeSettlement>{settlement_body}</ram:SpecifiedLineTradeSettlement>"
    )

    return (
        "<ram:IncludedSupplyChainTradeLineItem>"
        f"<ram:SpecifiedTradeProduct><ram:Name>{escape(name)}</ram:Name></ram:SpecifiedTradeProduct>"
        f"{agreement_xml}{delivery_xml}{settlement_xml}"
        "</ram:IncludedSupplyChainTradeLineItem>"
    )


def _zugferd_2x(
    *items: str,
    seller: str = "REWE Markt GmbH",
    currency: str | None = "EUR",
    type_code: str | None = "380",
) -> bytes:
    currency_xml = (
        f"<ram:InvoiceCurrencyCode>{currency}</ram:InvoiceCurrencyCode>" if currency else ""
    )
    doc_xml = (
        f"<rsm:ExchangedDocument><ram:TypeCode>{type_code}</ram:TypeCode></rsm:ExchangedDocument>"
        if type_code
        else ""
    )
    xml = (
        f'<?xml version="1.0" encoding="UTF-8"?>'
        f"<rsm:CrossIndustryInvoice {_CII_NS}>"
        f"{doc_xml}"
        f"<rsm:SupplyChainTradeTransaction>"
        f"{''.join(items)}"
        f"<ram:ApplicableHeaderTradeAgreement>"
        f"<ram:SellerTradeParty><ram:Name>{escape(seller)}</ram:Name></ram:SellerTradeParty>"
        f"</ram:ApplicableHeaderTradeAgreement>"
        f"<ram:ApplicableHeaderTradeSettlement>{currency_xml}</ram:ApplicableHeaderTradeSettlement>"
        f"</rsm:SupplyChainTradeTransaction>"
        f"</rsm:CrossIndustryInvoice>"
    )
    return xml.encode()


def _pdf_with_attachments(
    base_pdf: bytes | None,
    *attachments: tuple[str, bytes],
) -> bytes:
    writer = PdfWriter()
    if base_pdf is None:
        writer.add_blank_page(width=300, height=400)
    else:
        for page in PdfReader(BytesIO(base_pdf)).pages:
            writer.add_page(page)
    for filename, data in attachments:
        writer.add_attachment(filename, data)
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def test_parse_zugferd_2x_single_multi_vat_weighed_basis_merge_and_skips() -> None:
    xml = _zugferd_2x(
        # 1x 1.00 net + 7% VAT = 1.07 EUR -> 107 cents
        _line_2x("Bio Vollmilch", qty="1", line_total="1.00", vat="7"),
        # 3x 3.00 net total -> 1.00 net each + 19% VAT = 1.19 EUR -> 119 cents
        _line_2x("Apfelschorle", qty="3", line_total="3.00", vat="19"),
        # Weighed via unitCode KGM: 0.850 kg, line total 1.50 net + 7% = 1.605 -> 161 cents, count 1
        _line_2x("Bananen lose", qty="0.850", unit_code="KGM", line_total="1.50", vat="7"),
        # Weighed via non-integer qty with piece unitCode: 2.00 * 1.5 = 3.00 net + 7% = 321 cents
        _line_2x("Käse Theke", qty="1.5", unit_code="C62", net_price="2.00", vat="7"),
        # BasisQuantity: 4.00 per 2 units = 2.00 net each + 7% = 214 cents
        _line_2x("Haferdrink", qty="2", net_price="4.00", basis_qty="2", vat="7"),
        # GrossPriceProductTradePrice fallback when NetPrice and LineTotalAmount are absent
        _line_2x("Salzbrezeln", qty="1", gross_price="1.00", vat="7"),
        # Duplicate of Bio Vollmilch -> merged into units=2
        _line_2x("Bio Vollmilch", qty="1", line_total="1.00", vat="7"),
        # Skipped lines: PFAND, RABATT, negative amount, negative qty, non-product code
        _line_2x("PFAND 0,25 EURO", qty="2", line_total="0.50", vat="19"),
        _line_2x("Rabatt 10%", qty="1", line_total="-0.30", vat="7"),
        _line_2x("Leergut Rückgabe", qty="-2", line_total="-0.50", vat="19"),
        _line_2x("12345", qty="1", line_total="1.00", vat="7"),
        seller="REWE Markt GmbH",
    )

    receipt = parse_zugferd(xml)

    assert receipt == StoreReceipt(
        [
            ReceiptLine("BIO VOLLMILCH", "Bio Vollmilch", 2, 107),
            ReceiptLine("APFELSCHORLE", "Apfelschorle", 3, 119),
            ReceiptLine("BANANEN LOSE", "Bananen lose", 1, 161),
            ReceiptLine("KÄSE THEKE", "Käse Theke", 1, 321),
            ReceiptLine("HAFERDRINK", "Haferdrink", 2, 214),
            ReceiptLine("SALZBREZELN", "Salzbrezeln", 1, 107),
        ],
        None,
        store="rewe",
    )


@pytest.mark.parametrize(
    ("seller", "expected"),
    [
        ("REWE Markt GmbH", "rewe"),
        ("Nahkauf REWE Markt GmbH", "nahkauf"),
        ("HOFER KG (ALDI SÜD)", "hofer"),
        ("ALDI SÜD Dienstleistungs-SE", "aldi"),
        ("dm-drogerie markt GmbH + Co. KG", "dm"),
        ("Dirk Rossmann GmbH", "rossmann"),
        ("Kaufland Dienstleistung GmbH & Co. KG", "kaufland"),
        ("Müller Handels GmbH & Co. KG", "mueller"),
        ("Mueller Drogerie", "mueller"),
        ("Bäckerei Sonnenschein GmbH", OTHER),
        ("Sparkasse Musterstadt", OTHER),
    ],
)
def test_store_detection(seller: str, expected: str) -> None:
    xml = _zugferd_2x(_line_2x("Vollmilch", qty="1", line_total="1.00", vat="7"), seller=seller)
    receipt = parse_zugferd(xml)
    assert receipt is not None
    assert receipt.store == expected


def test_parse_zugferd_1_0_cross_industry_document() -> None:
    xml = b"""<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryDocument
    xmlns:rsm="urn:ferd:CrossIndustryDocument:invoice:1p0"
    xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:12">
  <rsm:SpecifiedSupplyChainTradeTransaction>
    <ram:ApplicableSupplyChainTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>Kaufland Warenhandel GmbH</ram:Name>
      </ram:SellerTradeParty>
    </ram:ApplicableSupplyChainTradeAgreement>
    <ram:ApplicableSupplyChainTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
    </ram:ApplicableSupplyChainTradeSettlement>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:SpecifiedTradeProduct>
        <ram:Name>Weidemilch 3,8%</ram:Name>
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedSupplyChainTradeAgreement>
        <ram:NetPriceProductTradePrice>
          <ram:ChargeAmount>1.00</ram:ChargeAmount>
        </ram:NetPriceProductTradePrice>
      </ram:SpecifiedSupplyChainTradeAgreement>
      <ram:SpecifiedSupplyChainTradeDelivery>
        <ram:BilledQuantity unitCode="C62">2</ram:BilledQuantity>
      </ram:SpecifiedSupplyChainTradeDelivery>
      <ram:SpecifiedSupplyChainTradeSettlement>
        <ram:ApplicableTradeTax>
          <ram:ApplicablePercent>7</ram:ApplicablePercent>
        </ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementMonetarySummation>
          <ram:LineTotalAmount>2.00</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementMonetarySummation>
      </ram:SpecifiedSupplyChainTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>
  </rsm:SpecifiedSupplyChainTradeTransaction>
</rsm:CrossIndustryDocument>
"""
    receipt = parse_zugferd_attachments([("ZUGFeRD-invoice.xml", xml)])
    assert receipt == StoreReceipt(
        [ReceiptLine("WEIDEMILCH 3,8%", "Weidemilch 3,8%", 2, 107)],
        None,
        store="kaufland",
    )


def test_attachment_priority_prefers_factur_x_over_generic_xml() -> None:
    generic = _zugferd_2x(_line_2x("Falsch", qty="1", line_total="1.00", vat="0"), seller="Lidl")
    preferred = _zugferd_2x(_line_2x("Richtig", qty="1", line_total="2.00", vat="0"), seller="REWE")

    receipt = parse_zugferd_attachments([("other.xml", generic), ("FACTUR-X.XML", preferred)])
    assert receipt == StoreReceipt([ReceiptLine("RICHTIG", "Richtig", 1, 200)], None, store="rewe")


@pytest.mark.parametrize(
    "xml",
    [
        # MINIMUM / BASIC WL profile (no line items)
        _zugferd_2x(seller="REWE Markt GmbH"),
        # Missing BilledQuantity
        _zugferd_2x(_line_2x("Vollmilch", qty=None, line_total="1.00")),
        # Missing price (neither LineTotalAmount nor ChargeAmount)
        _zugferd_2x(_line_2x("Vollmilch", qty="1", line_total=None, net_price=None)),
        # Malformed XML
        b"<rsm:CrossIndustryInvoice><unclosed>",
        # DOCTYPE / ENTITY injection
        b'<!DOCTYPE foo [<!ENTITY xxe "bar">]>' + _zugferd_2x(_line_2x("Milch", line_total="1.00")),
        b"<!doctype html>" + _zugferd_2x(_line_2x("Milch", line_total="1.00")),
        # Non-ZUGFeRD XML
        b'<?xml version="1.0"?><invoice><item>Milch</item></invoice>',
        # Non-EUR currency
        _zugferd_2x(_line_2x("Vollmilch", qty="1", line_total="1.00"), currency="CHF"),
        _zugferd_2x(_line_2x("Vollmilch", qty="1", line_total="1.00"), currency="USD"),
        # Payload over MAX_XML_BYTES
        b" " * (pdf.MAX_XML_BYTES + 1),
    ],
)
def test_parse_zugferd_returns_none_for_invalid_or_incomplete_xml(xml: bytes) -> None:
    assert parse_zugferd(xml) is None


async def test_zugferd_pdf_with_empty_page_succeeds_via_read_receipt_and_read_pdf_receipt() -> None:
    xml = _zugferd_2x(
        _line_2x("Hafermilch Barista", qty="2", line_total="3.00", vat="7"),
        seller="dm-drogerie markt",
    )
    scanned_zugferd = _pdf_with_attachments(None, ("factur-x.xml", xml))

    direct = await routes.read_receipt(scanned_zugferd, UPLOAD_PARSERS)
    via_pdf_route, capture_id = await routes.read_pdf_receipt(
        scanned_zugferd, uuid4(), None, kind="pdf"
    )

    expected = StoreReceipt(
        [ReceiptLine("HAFERMILCH BARISTA", "Hafermilch Barista", 2, 161)],
        None,
        store="dm",
    )
    assert direct == expected
    assert via_pdf_route == expected
    assert capture_id is None


async def test_zugferd_data_wins_over_different_visual_pdf_text() -> None:
    visual = receipt_pdf("VISUAL MILCH  9,99 B")
    xml = _zugferd_2x(
        _line_2x("ZUGFeRD Butter", qty="1", line_total="2.00", vat="7"),
        seller="Kaufland",
    )
    content = _pdf_with_attachments(visual, ("factur-x.xml", xml))

    receipt = await routes.read_receipt(content, UPLOAD_PARSERS)

    assert receipt == StoreReceipt(
        [ReceiptLine("ZUGFERD BUTTER", "ZUGFeRD Butter", 1, 214)],
        None,
        store="kaufland",
    )


async def test_zugferd_pdf_skips_collector_model_readers() -> None:
    calls = 0

    async def model_reader(content: bytes) -> ModelAnswer:
        nonlocal calls
        calls += 1
        return ModelAnswer(
            StoreReceipt([ReceiptLine("MODEL", "MODEL", 1, 100)], store="rewe"),
            {"input_tokens": 100, "output_tokens": 20},
        )

    class UnusedBucket:
        async def put(self, key: str, body: bytes, content_type: str) -> None:
            raise AssertionError(f"unexpected bucket write: {key}")

    collector = Collector(UnusedBucket(), pdf_readers={"test-model": model_reader})
    xml = _zugferd_2x(
        _line_2x("Joghurt Natur", qty="1", line_total="1.00", vat="7"),
        seller="REWE Markt GmbH",
    )
    content = _pdf_with_attachments(None, ("factur-x.xml", xml))

    receipt, capture_id = await routes.read_pdf_receipt(content, uuid4(), collector, kind="pdf")

    assert calls == 0
    assert capture_id is None
    assert receipt == StoreReceipt(
        [ReceiptLine("JOGHURT NATUR", "Joghurt Natur", 1, 107)],
        None,
        store="rewe",
    )


@pytest.mark.parametrize(
    "incomplete_xml",
    [
        # BASIC WL: no line items
        _zugferd_2x(seller="REWE Markt GmbH"),
        # Missing count
        _zugferd_2x(_line_2x("Bio Milch", qty=None, line_total="1.00")),
        # Missing price
        _zugferd_2x(_line_2x("Bio Milch", qty="1", line_total=None, net_price=None)),
    ],
)
async def test_incomplete_zugferd_falls_back_to_visual_text_parsing(
    incomplete_xml: bytes,
) -> None:
    visual = receipt_pdf("BIO VOLLMILCH  1,29 B")
    content = _pdf_with_attachments(visual, ("factur-x.xml", incomplete_xml))

    receipt = await routes.read_receipt(content, UPLOAD_PARSERS)

    assert receipt == StoreReceipt(
        [ReceiptLine("BIO VOLLMILCH", "BIO VOLLMILCH", 1, 129)],
        None,
        store="rewe",
    )


async def test_zugferd_pdf_exceeding_search_budget_raises_413() -> None:
    items = [
        _line_2x(f"Produkt {i:04d}", qty="1", line_total="1.00", vat="7")
        for i in range(MAX_SEARCH_KEYS + 1)
    ]
    content = _pdf_with_attachments(None, ("factur-x.xml", _zugferd_2x(*items)))

    with pytest.raises(ClientException) as err:
        await routes.read_receipt(content, UPLOAD_PARSERS)
    assert err.value.status_code == 413
    assert err.value.detail == "receipt_too_large"

    with pytest.raises(ClientException) as err2:
        await routes.read_pdf_receipt(content, uuid4(), None, kind="pdf")
    assert err2.value.status_code == 413
    assert err2.value.detail == "receipt_too_large"


def test_pdf_content_caps_xml_attachments_and_skips_non_xml() -> None:
    attachments = [
        ("readme.txt", b"not xml"),
        *[(f"extra-{i}.xml", b"<x/>") for i in range(pdf.MAX_XML_ATTACHMENTS + 2)],
    ]
    content = _pdf_with_attachments(receipt_pdf("MILCH  1,19 B"), *attachments)

    extracted = pdf.pdf_content(content)

    assert "MILCH" in extracted.text
    assert len(extracted.xml_attachments) == pdf.MAX_XML_ATTACHMENTS
    assert all(name.endswith(".xml") for name, _ in extracted.xml_attachments)


@pytest.mark.parametrize("type_code", ["261", "262", "381", "384"])
def test_credit_notes_and_cancellations_are_rejected_even_with_positive_amounts(
    type_code: str,
) -> None:
    xml = _zugferd_2x(
        _line_2x("Bio Milch", qty="2", line_total="2.00", vat="7"), type_code=type_code
    )

    assert parse_zugferd(xml) is None
