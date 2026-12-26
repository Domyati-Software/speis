import pytest

from speis.receipts.letters import printed, settled


@pytest.mark.parametrize(
    ("first", "second", "text"),
    [
        pytest.param("Bio Hahn.", "Bio Hähn.", "Bio Hähn.", id="dots only the second sees"),
        pytest.param("Räucherl.", "Raucherl.", "Räucherl.", id="dots only the first sees"),
        pytest.param("Apfel Bio", "Ápfel Bio", "Äpfel Bio", id="dots that ran together"),
        pytest.param("Ápfel Bio", "Apfel Bio", "Äpfel Bio", id="dots the first ran together"),
        pytest.param("Äpfel Bio", "Ápfel Bio", "Äpfel Bio", id="dots run together in the second"),
        pytest.param("Ápfel Bio", "Äpfel Bio", "Äpfel Bio", id="dots run together in the first"),
        pytest.param("MIRÁCOLI", "MIRÁCOLI", "MIRÁCOLI", id="an accent both see"),
        pytest.param("Schlennerf.", "Schlemmerf.", "Schlemmerf.", id="n is an m"),
        pytest.param("Salami", "Salani", "Salami", id="m stays an m"),
        pytest.param("ZITRONE HO", "ZITRONE MO", "ZITRONE MO", id="H is an M"),
        pytest.param("Fol Ep1", "Fol Epi", "Fol Epi", id="1 after a letter"),
        pytest.param("Bruzz1kracher", "Bruzzlkracher", "Bruzzlkracher", id="1 within a word"),
        pytest.param("BI0-KEFIR", "BIO-KEFIR", "BIO-KEFIR", id="0 that ends a word"),
        pytest.param("RedBul1Winter", "RedBulIWinter", "RedBul1Winter", id="a capital I"),
        pytest.param("10x200", "l0x20O", "10x200", id="digits of a number"),
        pytest.param("RAPPS SCHORLE 1L", "RAPPS SCHORLE IL", "RAPPS SCHORLE 1L", id="a size"),
        pytest.param("SCHORLE1L", "SCHORLEIL", "SCHORLE1L", id="a size without its gap"),
        pytest.param("PILS 0,5L", "PILS O,5L", "PILS 0,5L", id="a decimal"),
        pytest.param("PILS0,5L", "PILSO,5L", "PILS0,5L", id="a decimal without its gap"),
        pytest.param("2in1Shampoo", "2inlShampoo", "2in1Shampoo", id="a digit in a name"),
        pytest.param("BATTERIE No1", "BATTERIE Nol", "BATTERIE No1", id="a number after No"),
        pytest.param("FILTER K1", "FILTER Kl", "FILTER K1", id="a number after one letter"),
        pytest.param("VITAMIN B1", "VITAMIN BI", "VITAMIN B1", id="a number after a capital"),
        pytest.param("BATTERIE R1.", "BATTERIE Ri.", "BATTERIE R1.", id="a number and a period"),
        pytest.param("Räucher1.", "Räucherl.", "Räucherl.", id="1 that ends a word"),
        pytest.param("FFP2 1 Stück", "FFP2 l Stück", "FFP2 1 Stück", id="a count after a number"),
        pytest.param("Vitamin B12", "Vitamin Bl2", "Vitamin B12", id="a digit before another"),
        pytest.param("VOLLMILCH 3.8%", "VOLLMILCH 3,8%", "VOLLMILCH 3,8%", id="decimal comma"),
        pytest.param("ISLAN,LACHS", "ISLAN.LACHS", "ISLAN.LACHS", id="period after a word"),
        pytest.param("BORDEL", "BORDEL.", "BORDEL.", id="period that ends the box"),
        pytest.param("Kasse 1", "Kasse I.", "Kasse 1", id="no period after another letter"),
        pytest.param("60/120L", "60/120L.", "60/120L", id="no period after a size"),
        pytest.param("MINUS L", "MINUS L.", "MINUS L", id="no period after a lone letter"),
        pytest.param("Bio Butter", "BioButter", "Bio Butter", id="spaces of the first"),
        pytest.param("Milch", "", "Milch", id="nothing on the second"),
    ],
)
def test_two_readings_settle_on_the_printed_letters(first: str, second: str, text: str) -> None:
    assert settled(first, second) == text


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
        ("1 x Wasser Medium 0,751", "1 x Wasser Medium 0,75l"),
        ("Bananen 0,751 kg", "Bananen 0,751 kg"),
        ("0,751", "0,751"),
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
