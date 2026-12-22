"""Shopware 6 PDF invoice parsing rules."""

from pathlib import Path

import pytest

from speis.receipts.lines import NotAReceipt, NotGrocery, ReceiptLine
from speis.receipts.shopware import parse_shopware
from speis.receipts.stores import OTHER, PHOTO_PARSERS, UPLOAD_PARSERS, parse_receipt

RECEIPTS_ROOT = Path(__file__).parent / "receipts" / "generic"
NOT_RECEIPTS = RECEIPTS_ROOT / "not"
POSITIVE_RECEIPTS = RECEIPTS_ROOT / "receipts"

LAYOUT_A_NET = """\
Rechnungs-Nr. 1046
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis 
Exkl. MwSt.
Gesamt 
Exkl. MwSt.
SW10005 Awesome Linen Dutch Oven Gretel 2 7 % 80,92 € 161,84 €
SW10007 Heavy Duty Linen Hog Leather 1 0 % 27,74 € 27,74 €
Versandkosten - Standard 1 7 %
0 %
0,00 € 0,00 €
Gewählte Zahlungsart: Nachnahme
Gesamtsumme (Netto): 189,58 €
zzgl. 0% MwSt.: 0,00 €
zzgl. 7% MwSt.: 11,33 €
Gesamtsumme: 200,91 €
"""

LAYOUT_B_GROSS = """\
Rechnungs-Nr. 287143
Pos. Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis 
Inkl. MwSt.
Gesamt 
Inkl. MwSt.
1 PGDR-6903-002/004-XL Logo Loose Sweatpants Black
Size: XL
1 19 % 69,95 € 69,95 €
2 Versandkosten - Kein Versand hinzugefügt 1 19 % 4,95 € 4,95 €
Gewählte Zahlungsart: Klarna via Shopify Payments
"""


def test_net_invoice_without_pos_applies_vat_and_skips_shipping() -> None:
    parsed = parse_shopware(LAYOUT_A_NET)

    assert parsed.lines == [
        ReceiptLine(
            text="AWESOME LINEN DUTCH OVEN GRETEL",
            name="Awesome Linen Dutch Oven Gretel",
            units=2,
            unit_price_cents=8658,
        ),
        ReceiptLine(
            text="HEAVY DUTY LINEN HOG LEATHER",
            name="Heavy Duty Linen Hog Leather",
            units=1,
            unit_price_cents=2774,
        ),
    ]


def test_gross_invoice_with_pos_and_multiline_variant_row() -> None:
    parsed = parse_shopware(LAYOUT_B_GROSS)

    assert parsed.lines == [
        ReceiptLine(
            text="LOGO LOOSE SWEATPANTS BLACK",
            name="Logo Loose Sweatpants Black",
            units=1,
            unit_price_cents=6995,
        ),
    ]


def test_english_shopware_header_variant() -> None:
    text = """\
Invoice no. 2048
Pos. Product no. Product / Service Quantity Tax Unit price
Incl. VAT
Total
Incl. VAT
1 SW-101 Organic Oat Milk 1L 3 7 % 1.99 € 5.97 €
2 Shipping - Standard 1 19 % 4.90 € 4.90 €
Selected payment method: PayPal
"""
    parsed = parse_shopware(text)

    assert parsed.lines == [
        ReceiptLine(
            text="ORGANIC OAT MILK 1L",
            name="Organic Oat Milk 1L",
            units=3,
            unit_price_cents=199,
        ),
    ]


def test_english_net_header_variant() -> None:
    text = """\
Invoice no. 2049
Product no. Product / Service Quantity Tax Unit price
Excl. VAT
Total
Excl. VAT
SW-202 Arabica Coffee Beans 1kg 1 7 % 20.00 € 20.00 €
Selected shipping method: DHL
"""
    parsed = parse_shopware(text)

    assert parsed.lines == [
        ReceiptLine(
            text="ARABICA COFFEE BEANS 1KG",
            name="Arabica Coffee Beans 1kg",
            units=1,
            unit_price_cents=2140,
        ),
    ]


@pytest.mark.parametrize(
    "header",
    [
        "Storno-Nr. 1012 für Rechnung Nr. 1046",
        "Storno 1012",
        "Gutschrift-Nr. 5001",
        "Gutschrift 5001",
        "Credit note 999",
        "Cancellation 42",
    ],
)
def test_cancellations_and_credit_notes_are_rejected(header: str) -> None:
    text = f"{header}\n{LAYOUT_A_NET}"

    with pytest.raises(NotAReceipt):
        parse_shopware(text)


def test_skips_deposits_discounts_zero_and_negative_amounts() -> None:
    text = """\
Rechnungs-Nr. 3001
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis
Inkl. MwSt.
Gesamt
Inkl. MwSt.
SW1001 Bio Apfelsaft 2 7 % 2,49 € 4,98 €
SW1002 Pfand Mehrweg 2 19 % 0,15 € 0,30 €
SW1003 Rabatt Aktion 1 7 % 1,00 € 1,00 €
SW1004 Gutschein Sommer 1 19 % -5,00 € -5,00 €
SW1005 Gratis Probe 1 7 % 0,00 € 0,00 €
Liefergebühr 1 19 % 2,90 € 2,90 €
Servicegebühr 1 19 % 0,99 € 0,99 €
Mindestbestellwertzuschlag 1 19 % 1,50 € 1,50 €
Gesamtsumme: 6,67 €
"""
    parsed = parse_shopware(text)

    assert parsed.lines == [
        ReceiptLine(
            text="BIO APFELSAFT",
            name="Bio Apfelsaft",
            units=2,
            unit_price_cents=249,
        ),
    ]


def test_thousands_separator_and_non_breaking_space_price() -> None:
    text = (
        "Rechnungs-Nr. 4001\n"
        "Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis\n"
        "Inkl. MwSt.\n"
        "Gesamt\n"
        "Inkl. MwSt.\n"
        "SW9001 Espressomaschine Pro 1 19 % 1.234,56\xa0€ 1.234,56\xa0€\n"
        "SW9002 Kaffeemühle 2 19 % 617,28\xa0€ 1.234,56\xa0€\n"
        "Gesamtsumme: 2.469,12\xa0€\n"
    )
    parsed = parse_shopware(text)

    assert parsed.lines == [
        ReceiptLine(
            text="ESPRESSOMASCHINE PRO",
            name="Espressomaschine Pro",
            units=1,
            unit_price_cents=None,
        ),
        ReceiptLine(
            text="KAFFEEMÜHLE",
            name="Kaffeemühle",
            units=2,
            unit_price_cents=61728,
        ),
    ]


@pytest.mark.parametrize(
    "path",
    [
        NOT_RECEIPTS / "online-invoice.txt",
        POSITIVE_RECEIPTS / "order-table" / "receipt.txt",
    ],
    ids=["online-invoice", "order-table"],
)
def test_non_shopware_invoices_raise_not_a_receipt(path: Path) -> None:
    with pytest.raises(NotAReceipt):
        parse_shopware(path.read_text())


def test_empty_product_table_raises_not_a_receipt() -> None:
    text = """\
Rechnungs-Nr. 5001
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis
Inkl. MwSt.
Gesamt
Inkl. MwSt.
Versandkosten - Standard 1 19 % 4,95 € 4,95 €
Gesamtsumme: 4,95 €
"""
    with pytest.raises(NotAReceipt):
        parse_shopware(text)


def test_upload_parsers_reads_grocery_shopware_and_gates_non_grocery() -> None:
    grocery_net = """\
Rechnungs-Nr. 2050
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis
Exkl. MwSt.
Gesamt
Exkl. MwSt.
SW1001 Bio Hafermilch 1L 2 7 % 2,00 € 4,00 €
SW1002 Arabica Kaffeebohnen 1kg 1 7 % 20,00 € 20,00 €
Gesamtsumme (Netto): 24,00 €
"""
    parsed = parse_receipt(grocery_net, UPLOAD_PARSERS)

    assert parsed.store == OTHER
    assert [line.name for line in parsed.lines] == [
        "Bio Hafermilch 1L",
        "Arabica Kaffeebohnen 1kg",
    ]
    assert [line.unit_price_cents for line in parsed.lines] == [214, 2140]

    with pytest.raises(NotAReceipt):
        parse_receipt(grocery_net, PHOTO_PARSERS)

    # Non-grocery Shopware parses at Layer 1 but is refused by Layer 2 via UPLOAD_PARSERS.
    assert len(parse_shopware(LAYOUT_A_NET).lines) == 2
    with pytest.raises(NotGrocery):
        parse_receipt(LAYOUT_A_NET, UPLOAD_PARSERS)


def test_multipage_shopware_invoice_reads_items_across_pages_without_stale_pending() -> None:
    text = """\
Rechnungs-Nr. 6001
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis
Inkl. MwSt.
Gesamt
Inkl. MwSt.
SW10001 Bio Hafermilch 2 7 % 1,99 € 3,98 €
Hinweis zur Lieferung ohne Preis
SW10002 Dinkelmehl Typ 630 1 7 % 2,49 € 2,49 €
Seite 1 / 2
Example Company Geschäftsführer
Rechnungs-Nr. 6001
Prod.-Nr. Produkt / Dienst Anzahl USt. Stückpreis
Inkl. MwSt.
Gesamt
Inkl. MwSt.
SW10003 Olivenöl Extra Vergine 1 7 % 8,99 € 8,99 €
Gewählte Zahlungsart: Rechnung
Gesamtsumme: 15,46 €
"""
    parsed = parse_shopware(text)

    assert parsed.lines == [
        ReceiptLine("BIO HAFERMILCH", "Bio Hafermilch", 2, 199),
        ReceiptLine("DINKELMEHL TYP 630", "Dinkelmehl Typ 630", 1, 249),
        ReceiptLine("OLIVENÖL EXTRA VERGINE", "Olivenöl Extra Vergine", 1, 899),
    ]
