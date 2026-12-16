"""The chain a receipt's header names, as OCR reads it."""

import pytest

from scripts.chains import CHAINS, chain_of
from speis.receipts.stores import STORE_NAMES
from tests.captures.build import LOCAL, PENNY

SHOP = "Hofladen Sonnenschein\nBauernbrot  3,20"


@pytest.mark.parametrize(
    ("ocr_text", "chain"),
    [
        (PENNY, "penny"),
        ("NETTO Marken-Discount AG & Co. KG", "netto"),
        ("Netto ApS & Co. KG\nStavenhagen", "nettodk"),
        ("dm-drogerie markt\nALNATURA HAFERDRINK  1,95", "dm"),
        ("Drogerie Müller GmbH", "mueller"),
        (LOCAL, None),
        ("MUELLER JOGHURT  0,79\nNetto  0,74", None),
        # Only the header, the lines before the first priced row, names the chain.
        (f"{SHOP}\nALNATURA HAFERDRINK  1,95", None),
        (f"{SHOP}\nSpar-Preis  1,99", None),
        (f"{SHOP}\nSpar Mix  2,49", None),
        ("Hofladen Sonnenschein\n1 m Preis\nBauernbrot  3,20", None),
        ("Hofladen Sonnenschein\nWochen-Spar-Aktion\nBauernbrot  3,20", None),
        # A name wins over a generic word, and OCR mangles names.
        ("RSSMANN\nMeinDrogeriemarkt", "rossmann"),
        ("Rossmann Drogeriemarkt GmbH", "rossmann"),
        ("Müller Drogeriemarkt", "mueller"),
        ("Budnikowsky Drogeriemarkt", "budni"),
        ("P E N N Y Markt GmbH\nBANANEN  1,29 A", "penny"),
        # A price with a decimal point, or alone on the next line, ends the header too.
        (f"{SHOP}\nALNATURA HAFER 1.99", None),
        ("Hofladen Sonnenschein\nALNATURA HAFER  1.99", None),
        ("Hofladen Sonnenschein\nSpar Mix\n2,49", None),
        ("Hofladen Sonnenschein\nSpar Mix\n2,49 A\nBauernbrot  3,20", None),
        ("Hofladen\nALNATURA HAFER\n\n1,99", None),
        ("Hofladen Sonnenschein\nDatum 15.12.2026\nALNATURA\nBauernbrot  3,20", "alnatura"),
    ],
)
def test_the_chain_is_the_first_one_named(ocr_text: str, chain: str | None) -> None:
    assert chain_of(ocr_text) == chain


def test_every_store_the_models_name_is_a_chain_triage_knows() -> None:
    assert set(STORE_NAMES) <= set(CHAINS)
