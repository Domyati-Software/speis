import pytest

from speis.receipts.letters import printed


@pytest.mark.parametrize(
    ("read", "text"),
    [
        ("Mü11s.Zugb.60/120L", "Mülls.Zugb.60/120L"),
        ("Mul1s.Zugb.60/120L", "Mulls.Zugb.60/120L"),
        ("RedBul1Winter250ml", "RedBullWinter250ml"),
        ("Bruzz1kracher", "Bruzzlkracher"),
        ("Hygrein250m1", "Hygrein250ml"),
        ("Kirschbl 250 m1", "Kirschbl 250 ml"),
        ("TOPA 41g. 10×200", "TOPA 41g. 10x200"),  # noqa: RUF001
        ("Mineralwasser 6x1l", "Mineralwasser 6x1l"),
        ("Mineralwasser 6 x1l", "Mineralwasser 6 x1l"),
        ("Bacchus halbtrocken1l", "Bacchus halbtrocken1l"),
        ("Bio1kg", "Bio1kg"),
        ("ViktorhofBio1kgRoggenmehlglatt", "ViktorhofBio1kgRoggenmehlglatt"),
        ("REWEBioOrangen1kgimNetz", "REWEBioOrangen1kgimNetz"),
        ("BananenmilchMild1limKarton", "BananenmilchMild1limKarton"),
        ("RosenFestival1Bund", "RosenFestival1Bund"),
        # A number whose spaces OCR dropped, before a word that is no unit.
        ("BirneinApfelab1Jahr", "BirneinApfelab1Jahr"),
        ("BaguetteSalami1a", "BaguetteSalami1a"),
        ("Klasse1Deutschland", "Klasse1Deutschland"),
        ("FolienballonZahl1rosé", "FolienballonZahl1rosé"),
        ("2in1Shampoo", "2in1Shampoo"),
        ("5 COLA0KCAL", "5 COLA0KCAL"),
        # No `1` is a capital `L`, which has a foot.
        ("MÜ11S.", "MÜ11S."),
        ("250M1", "250M1"),
        ("2 Stk×1,50", "2 Stk×1,50"),  # noqa: RUF001
        ("Vitamin B12 Tabl.", "Vitamin B12 Tabl."),
        ("HARIBO 175G", "HARIBO 175G"),
    ],
)
def test_text_that_no_till_prints_is_put_right(read: str, text: str) -> None:
    assert printed(read) == text
