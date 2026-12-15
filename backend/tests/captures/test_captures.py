"""What the capture scripts share: the roots they refuse, the chain a receipt's header names,
the pull into a private folder, and promotion and forgetting without a database."""

import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from scripts import captures as captures_module
from scripts.captures import CHAINS, REPO, Refused, Roots, chain_of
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


@pytest.mark.parametrize(
    "where",
    [
        lambda captures, eval_set: (captures, captures),
        lambda captures, eval_set: (captures, captures / "eval"),
        lambda captures, eval_set: (captures, captures.parent),
        lambda captures, eval_set: (captures, REPO / "eval"),
        lambda captures, eval_set: (REPO / "captures", eval_set),
        lambda captures, eval_set: (captures, REPO.parent),
    ],
)
def test_the_roots_lie_apart_from_each_other_and_the_checkout(
    where: Callable[[Path, Path], tuple[Path, Path]], roots: Roots
) -> None:
    captures, eval_set = where(roots.captures, roots.eval_set)

    with pytest.raises(Refused, match=r"overlaps"):
        captures_module.roots(captures, eval_set)


def test_a_pull_into_the_checkout_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("SPEIS_EVAL", str(tmp_path / "eval"))
    monkeypatch.setenv("SPEIS_CAPTURES", str(REPO / "captures"))
    monkeypatch.setattr("sys.argv", ["captures", "captures"])
    with pytest.raises(SystemExit, match="overlaps the checkout"):
        captures_module.main()

    monkeypatch.setenv("SPEIS_CAPTURES", str(tmp_path / "captures"))
    captures_module.main()

    assert capsys.readouterr().out == f"{tmp_path / 'captures'}\n"
    assert (tmp_path / "captures").stat().st_mode & 0o777 == 0o700
    assert not (REPO / "captures").exists()


def test_promotion_and_forgetting_import_no_database() -> None:
    loaded = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys, scripts.promote_capture, scripts.approve_capture, scripts.forget_capture;"
            "print(*sorted({m.split('.')[0] for m in sys.modules} & {'alembic', 'tests'}))",
        ],
        cwd=REPO / "backend",
        capture_output=True,
        text=True,
        check=True,
    )

    assert loaded.stdout.strip() == ""
